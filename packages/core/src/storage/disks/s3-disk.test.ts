import { describe, expect, it, vi } from "vitest";
import { Readable } from "stream";
import * as sdk from "@aws-sdk/client-s3";
import { S3Disk } from "./s3-disk";
import { diskContract } from "../../../tests/storage/disk-contract";
import { MemoryS3Client } from "../../../tests/storage/mock-sdks";

const presigner = {
  getSignedUrl: vi.fn(
    async (
      _client: unknown,
      command: { input: { Key: string } },
      options: { expiresIn: number },
    ) =>
      `https://signed.example/${command.input.Key}?X-Amz-Expires=${options.expiresIn}`,
  ),
};

function s3Disk(config: Partial<ConstructorParameters<typeof S3Disk>[1]> = {}) {
  const client = new MemoryS3Client();
  const disk = new S3Disk(
    "s3",
    { bucket: "test-bucket", region: "eu-west-1", client, ...config },
    { sdk: sdk as never, presigner },
  );
  return { disk, client };
}

diskContract("s3 (mocked client)", () => ({ disk: s3Disk().disk }));
diskContract("s3 with a root folder (mocked client)", () => ({
  disk: s3Disk({ root: "/tenants/42/" }).disk,
}));

describe("S3Disk", () => {
  it("needs a bucket", () => {
    expect(() => new S3Disk("s3", { bucket: "" })).toThrow(
      /"s3" disk \(s3\) needs a bucket/,
    );
  });

  it("stores keys under the root folder", async () => {
    const { disk, client } = s3Disk({ root: "tenants/42" });
    await disk.put("a.txt", "x");
    expect([...client.objects.keys()]).toEqual(["tenants/42/a.txt"]);
    expect(await disk.list()).toEqual(["a.txt"]);
  });

  it("sends the content type, guessed or given", async () => {
    const { disk, client } = s3Disk();
    await disk.put("photo.png", "x");
    await disk.put("data", "x", { contentType: "application/json" });
    await disk.put("unknown.zzz", "x");
    expect(client.objects.get("photo.png")?.contentType).toBe("image/png");
    expect(client.objects.get("data")?.contentType).toBe("application/json");
    expect(client.objects.get("unknown.zzz")?.contentType).toBe(
      "application/octet-stream",
    );
  });

  it("sends an ACL only when a visibility is set", async () => {
    const { disk, client } = s3Disk();
    await disk.put("none.txt", "x");
    await disk.put("pub.txt", "x", { visibility: "public" });
    await disk.put("priv.txt", "x", { visibility: "private" });
    expect(client.objects.get("none.txt")?.acl).toBeUndefined();
    expect(client.objects.get("pub.txt")?.acl).toBe("public-read");
    expect(client.objects.get("priv.txt")?.acl).toBe("private");

    const byDefault = s3Disk({ visibility: "public" });
    await byDefault.disk.put("a.txt", "x");
    expect(byDefault.client.objects.get("a.txt")?.acl).toBe("public-read");
  });

  it("uploads a small stream with one PutObject", async () => {
    const { disk, client } = s3Disk();
    await disk.put("s.txt", Readable.from([Buffer.from("small")]));
    expect(client.calls.map((c) => c.name)).toEqual(["PutObjectCommand"]);
  });

  it("uploads a large stream in parts", async () => {
    const { disk, client } = s3Disk();
    const mib = Buffer.alloc(1024 * 1024, 1);
    const chunks = Array.from({ length: 17 }, () => mib); // 17 MiB: 8 + 8 + 1
    await disk.put("big.bin", Readable.from(chunks));
    const names = client.calls.map((c) => c.name);
    expect(names).toEqual([
      "CreateMultipartUploadCommand",
      "UploadPartCommand",
      "UploadPartCommand",
      "UploadPartCommand",
      "CompleteMultipartUploadCommand",
    ]);
    expect(client.objects.get("big.bin")?.body.length).toBe(17 * 1024 * 1024);
    expect(client.objects.get("big.bin")?.contentType).toBe(
      "application/octet-stream",
    );
  });

  it("aborts a multipart upload when the stream fails", async () => {
    const { disk, client } = s3Disk();
    async function* failing() {
      yield Buffer.alloc(9 * 1024 * 1024);
      throw new Error("client went away");
    }
    await expect(disk.put("big.bin", Readable.from(failing()))).rejects.toThrow(
      "client went away",
    );
    expect(client.calls.map((c) => c.name)).toContain(
      "AbortMultipartUploadCommand",
    );
    expect(client.openUploads).toBe(0);
    expect(client.objects.has("big.bin")).toBe(false);
  });

  it("pages through ListObjectsV2 and skips folder markers", async () => {
    const { disk, client } = s3Disk();
    for (const k of ["a/1", "a/2", "a/3", "a/4", "a/5"]) await disk.put(k, "x");
    client.objects.set("a/folder/", {
      body: Buffer.alloc(0),
      lastModified: new Date(),
    });
    expect(await disk.list("a")).toEqual(["a/1", "a/2", "a/3", "a/4", "a/5"]);
    const lists = client.calls.filter((c) => c.name === "ListObjectsV2Command");
    expect(lists.length).toBeGreaterThan(1);
    expect(lists[0].input.Prefix).toBe("a/");
  });

  it("encodes the copy source", async () => {
    const { disk, client } = s3Disk();
    await disk.put("my file+1.txt", "x");
    await disk.copy("my file+1.txt", "b.txt");
    const copy = client.calls.find((c) => c.name === "CopyObjectCommand");
    expect(copy?.input.CopySource).toBe("test-bucket/my%20file%2B1.txt");
  });

  it("passes other errors through", async () => {
    const { disk, client } = s3Disk();
    vi.spyOn(client, "send").mockRejectedValueOnce(
      Object.assign(new Error("Access Denied"), {
        name: "AccessDenied",
        $metadata: { httpStatusCode: 403 },
      }),
    );
    await expect(disk.get("a.txt")).rejects.toThrow("Access Denied");
  });

  describe("url()", () => {
    it("uses the AWS virtual-hosted address", () => {
      expect(s3Disk().disk.url("a b.png")).toBe(
        "https://test-bucket.s3.eu-west-1.amazonaws.com/a%20b.png",
      );
      expect(s3Disk({ region: undefined }).disk.url("a.png")).toBe(
        "https://test-bucket.s3.amazonaws.com/a.png",
      );
    });

    it("uses the endpoint, path-style or not", () => {
      expect(
        s3Disk({
          endpoint: "http://localhost:9000",
          forcePathStyle: true,
        }).disk.url("a.png"),
      ).toBe("http://localhost:9000/test-bucket/a.png");
      expect(
        s3Disk({ endpoint: "https://nyc3.digitaloceanspaces.com" }).disk.url(
          "a.png",
        ),
      ).toBe("https://test-bucket.nyc3.digitaloceanspaces.com/a.png");
    });

    it("prefers the url setting, with the root folder", () => {
      expect(
        s3Disk({ url: "https://cdn.example.com/", root: "r" }).disk.url(
          "a.png",
        ),
      ).toBe("https://cdn.example.com/r/a.png");
    });
  });

  describe("temporaryUrl()", () => {
    it("presigns a GetObject for the key", async () => {
      const { disk } = s3Disk({ root: "r" });
      expect(await disk.temporaryUrl("a.png", 300)).toBe(
        "https://signed.example/r/a.png?X-Amz-Expires=300",
      );
      const command = presigner.getSignedUrl.mock.calls.at(-1)![1];
      expect(command).toBeInstanceOf(sdk.GetObjectCommand);
    });

    it("produces a real SigV4 URL with the real presigner", async () => {
      const disk = new S3Disk("minio", {
        bucket: "uploads",
        region: "us-east-1",
        endpoint: "http://localhost:9000",
        forcePathStyle: true,
        credentials: { accessKeyId: "key", secretAccessKey: "secret" },
      });
      const url = new URL(await disk.temporaryUrl("dir/a b.png", 600));
      expect(url.origin + url.pathname).toBe(
        "http://localhost:9000/uploads/dir/a%20b.png",
      );
      expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
      expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
      await disk.close();
    });
  });

  it("builds an S3Client from the settings and destroys it on close", async () => {
    const created: Record<string, unknown>[] = [];
    const destroy = vi.fn();
    class FakeS3Client {
      constructor(config: Record<string, unknown>) {
        created.push(config);
      }
      send = vi.fn(async () => ({}));
      destroy = destroy;
    }
    const disk = new S3Disk(
      "r2",
      {
        bucket: "b",
        region: "auto",
        endpoint: "https://acct.r2.cloudflarestorage.com",
        credentials: { accessKeyId: "k", secretAccessKey: "s" },
        options: { maxAttempts: 5 },
      },
      { sdk: { ...sdk, S3Client: FakeS3Client } as never },
    );
    await disk.put("a.txt", "x");
    expect(created).toEqual([
      {
        region: "auto",
        endpoint: "https://acct.r2.cloudflarestorage.com",
        credentials: { accessKeyId: "k", secretAccessKey: "s" },
        maxAttempts: 5,
      },
    ]);
    await disk.close();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("leaves a client it was given open", async () => {
    const { disk, client } = s3Disk();
    await disk.close();
    expect(client.destroyed).toBe(false);
  });
});
