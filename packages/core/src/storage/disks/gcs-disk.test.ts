import { describe, expect, it, vi } from "vitest";
import { Readable } from "stream";
import { GcsDisk, type GcsSdk } from "./gcs-disk";
import { diskContract } from "../../../tests/storage/disk-contract";
import { MemoryBucket } from "../../../tests/storage/mock-sdks";

function gcsDisk(
  config: Partial<ConstructorParameters<typeof GcsDisk>[1]> = {},
) {
  const bucket = new MemoryBucket();
  const disk = new GcsDisk("gcs", {
    bucket: "test-bucket",
    client: bucket,
    ...config,
  });
  return { disk, bucket };
}

diskContract("gcs (mocked bucket)", () => ({ disk: gcsDisk().disk }));
diskContract("gcs with a root folder (mocked bucket)", () => ({
  disk: gcsDisk({ root: "tenants/42" }).disk,
}));

describe("GcsDisk", () => {
  it("needs a bucket", () => {
    expect(() => new GcsDisk("gcs", { bucket: "" })).toThrow(
      /"gcs" disk \(gcs\) needs a bucket/,
    );
  });

  it("sends the content type and the ACL only when a visibility is set", async () => {
    const { disk, bucket } = gcsDisk();
    await disk.put("a.png", "x");
    await disk.put("b.png", "x", { visibility: "public" });
    await disk.put("c.png", Readable.from(["x"]), { visibility: "private" });
    expect(bucket.objects.get("a.png")?.contentType).toBe("image/png");
    expect(bucket.objects.get("a.png")?.acl).toBeUndefined();
    expect(bucket.objects.get("b.png")?.acl).toBe("publicRead");
    expect(bucket.objects.get("c.png")?.acl).toBe("private");
  });

  it("uses the public GCS address, or the url setting", () => {
    expect(gcsDisk().disk.url("a b.png")).toBe(
      "https://storage.googleapis.com/test-bucket/a%20b.png",
    );
    expect(
      gcsDisk({ url: "https://cdn.example.com", root: "r" }).disk.url("a.png"),
    ).toBe("https://cdn.example.com/r/a.png");
  });

  it("signs a v4 read URL with the expiry", async () => {
    const { disk, bucket } = gcsDisk({ root: "r" });
    const before = Date.now();
    await disk.temporaryUrl("a.png", 120);
    expect(bucket.signed[0].name).toBe("r/a.png");
    expect(bucket.signed[0].expires.getTime()).toBeGreaterThanOrEqual(
      before + 120_000,
    );
  });

  it("builds the client from the settings", () => {
    const made: Record<string, unknown>[] = [];
    const bucket = new MemoryBucket("media");
    class Storage {
      constructor(options: Record<string, unknown>) {
        made.push(options);
      }
      bucket = vi.fn(() => bucket);
    }
    const disk = new GcsDisk(
      "gcs",
      {
        bucket: "media",
        projectId: "p",
        keyFilename: "key.json",
        apiEndpoint: "http://localhost:4443",
      },
      { Storage } as unknown as GcsSdk,
    );
    expect(disk.client).toBe(bucket);
    expect(made).toEqual([
      {
        projectId: "p",
        keyFilename: "key.json",
        apiEndpoint: "http://localhost:4443",
      },
    ]);
  });

  it("passes other errors through", async () => {
    const { disk, bucket } = gcsDisk();
    const file = bucket.file("a.txt");
    file.download = async () => {
      throw Object.assign(new Error("Forbidden"), { code: 403 });
    };
    vi.spyOn(bucket, "file").mockReturnValue(file);
    await expect(disk.get("a.txt")).rejects.toThrow("Forbidden");
  });
});
