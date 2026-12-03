import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { MeghApplication } from "../core/application";
import { AppConfig, MeghConfig } from "../config/config";
import { Container, Injectable } from "../di";
import { MultipartFile } from "../http/multipart";
import { SystemUseError } from "../common/exceptions/system-exception";
import { DiskRef, InjectDisk, Storage } from "./storage";
import { FakeDisk } from "./disks/fake-disk";
import { LocalDisk } from "./disks/local-disk";
import { S3Disk } from "./disks/s3-disk";
import { AzureDisk } from "./disks/azure-disk";
import { GcsDisk } from "./disks/gcs-disk";
import { FileStorage } from "./file-storage";
import { StorageError } from "./errors";
import type { Disk, StorageConfig } from "./types";
import { diskContract } from "../../tests/storage/disk-contract";

diskContract("fake", () => ({ disk: new FakeDisk("fake") }));

function makeFile(
  filename = "test.txt",
  content: string | Buffer = "hello",
  extra: Record<string, unknown> = {},
): MultipartFile {
  return {
    type: "file",
    filename,
    mimetype: "text/plain",
    file: Readable.from([Buffer.from(content)]),
    ...extra,
  } as unknown as MultipartFile;
}

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "megh-storage-"));
});

afterEach(async () => {
  await Storage.reset();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Storage", () => {
  it("has a local disk with root `storage` when not configured", () => {
    const disk = Storage.disk();
    expect(disk).toBeInstanceOf(LocalDisk);
    expect((disk as LocalDisk).root).toBe(path.resolve("storage"));
    expect(Storage.disk("local")).toBe(disk);
    expect(Storage.isConfigured).toBe(false);
  });

  it("builds each driver from its settings", () => {
    Storage.configure({
      default: "s3",
      disks: {
        s3: { driver: "s3", bucket: "b", region: "us-east-1" },
        azure: {
          driver: "azure",
          container: "c",
          connectionString: "UseDevelopmentStorage=true",
        },
        gcs: { driver: "gcs", bucket: "b" },
      },
    });
    expect(Storage.disk()).toBeInstanceOf(S3Disk);
    expect(Storage.disk("azure")).toBeInstanceOf(AzureDisk);
    expect(Storage.disk("gcs")).toBeInstanceOf(GcsDisk);
    expect(Storage.disk("local")).toBeInstanceOf(LocalDisk);
    expect(Storage.disk("s3").name).toBe("s3");
    expect(Storage.isConfigured).toBe(true);
    expect(Storage.defaultDisk).toBe("s3");
  });

  it("accepts a disk object of your own", () => {
    const mine = new FakeDisk("mine");
    Storage.configure({ disks: { mine } });
    expect(Storage.disk("mine")).toBe(mine);
  });

  it("fails at configure time on bad settings", () => {
    expect(() => Storage.configure({ default: "nope" })).toThrow(
      /The default disk "nope" is not configured\. Configured disks: local\./,
    );
    expect(() =>
      Storage.configure({
        disks: { x: { driver: "ftp" } as never },
      }),
    ).toThrow(/unknown driver "ftp"/);
    expect(() =>
      Storage.configure({ disks: { s3: { driver: "s3", bucket: "" } } }),
    ).toThrow(StorageError);
  });

  it("names the configured disks when one is missing", () => {
    Storage.configure({ disks: { s3: { driver: "s3", bucket: "b" } } });
    expect(() => Storage.disk("gcs")).toThrow(
      /There is no disk named "gcs"\. Configured disks: local, s3\./,
    );
  });

  it("injects as a service whose disk() is the static one", () => {
    Storage.configure({ disks: { s3: { driver: "s3", bucket: "b" } } });
    const storage = Container.get(Storage);
    expect(storage.disk("s3")).toBe(Storage.disk("s3"));
    expect(storage.disk()).toBe(Storage.disk("local"));
  });

  it("closes the disks it built", async () => {
    const close = vi.fn(async () => {});
    const mine = Object.assign(new FakeDisk("mine"), { close });
    Storage.configure({ disks: { mine } });
    await Storage.close();
    expect(close).toHaveBeenCalledOnce();
  });

  describe("fake()", () => {
    it("replaces the default disk, or a named one, until restore()", async () => {
      Storage.configure({ disks: { s3: { driver: "s3", bucket: "b" } } });
      const local = Storage.fake();
      const s3 = Storage.fake("s3");
      expect(Storage.disk()).toBe(local);
      expect(Storage.disk("s3")).toBe(s3);
      expect(s3.name).toBe("s3");

      Storage.restore("s3");
      expect(Storage.disk("s3")).toBeInstanceOf(S3Disk);
      expect(Storage.disk()).toBe(local);
      Storage.restore();
      expect(Storage.disk()).toBeInstanceOf(LocalDisk);
    });

    it("asserts on what was stored", async () => {
      const disk = Storage.fake("s3");
      await disk.put("avatars/1.png", "png");

      disk.assertExists("avatars/1.png");
      disk.assertExists("/avatars/1.png", "png");
      disk.assertMissing("avatars/2.png");
      disk.assertCount(1);
      disk.assertCount(1, "avatars");
      disk.assertDirectoryEmpty("docs");

      expect(() => disk.assertExists("avatars/2.png")).toThrow(
        /Expected "avatars\/2.png" to exist on the "s3" disk, but it does not.\nFiles on the disk:\n  - avatars\/1.png/,
      );
      expect(() => disk.assertExists("avatars/1.png", "jpg")).toThrow(
        /to contain "jpg", but it contains "png"/,
      );
      expect(() => disk.assertMissing("avatars/1.png")).toThrow(
        /to be missing from the "s3" disk, but it exists/,
      );
      expect(() => disk.assertCount(3)).toThrow(/Expected 3 file\(s\)/);
      expect(() => disk.assertDirectoryEmpty("avatars")).toThrow(
        /Expected 0 file\(s\) under "avatars\/"/,
      );
      disk.clear();
      disk.assertDirectoryEmpty();
    });

    it("keeps the content type and visibility", async () => {
      const disk = Storage.fake();
      await disk.put("a.png", "x", { visibility: "public" });
      expect(disk.files.get("a.png")).toMatchObject({
        contentType: "image/png",
        visibility: "public",
      });
    });
  });

  describe("@InjectDisk", () => {
    it("injects a disk that follows fakes made later", async () => {
      Storage.configure({
        disks: { uploads: { driver: "local", root: path.join(dir, "u") } },
      });

      @Injectable()
      class AvatarService {
        constructor(
          @InjectDisk("uploads") readonly uploads: Disk,
          @InjectDisk() readonly fallback: Disk,
        ) {}
        save(id: string) {
          return this.uploads.put(`avatars/${id}.txt`, "a");
        }
      }

      const service = Container.get(AvatarService);
      expect(service.uploads).toBeInstanceOf(DiskRef);
      expect(service.uploads.driver).toBe("local");
      expect(service.fallback.name).toBe("local");

      await service.save("1");
      expect(fs.existsSync(path.join(dir, "u", "avatars", "1.txt"))).toBe(true);

      const fake = Storage.fake("uploads");
      await service.save("2");
      fake.assertExists("avatars/2.txt", "a");
      expect(service.uploads.driver).toBe("fake");
      expect(fs.existsSync(path.join(dir, "u", "avatars", "2.txt"))).toBe(
        false,
      );
    });

    it("delegates every disk method", async () => {
      const fake = Storage.fake();
      const ref = new DiskRef();
      await ref.put("a.txt", "1");
      await ref.copy("a.txt", "b.txt");
      await ref.move("b.txt", "c.txt");
      expect((await ref.get("a.txt")).toString()).toBe("1");
      expect(await ref.exists("c.txt")).toBe(true);
      expect(await ref.size("c.txt")).toBe(1);
      expect(await ref.lastModified("c.txt")).toBeInstanceOf(Date);
      expect(await ref.list()).toEqual(["a.txt", "c.txt"]);
      expect(ref.url("a.txt")).toBe(fake.url("a.txt"));
      expect(await ref.temporaryUrl("a.txt", 5)).toContain("a.txt");
      const stream = await ref.getStream("a.txt");
      expect(stream.readable).toBe(true);
      await ref.delete("a.txt");
      fake.assertMissing("a.txt");
    });
  });
});

describe("app.useStorage", () => {
  it("configures the disks from options or an @AppConfig class", () => {
    const root = path.join(dir, "files");
    @AppConfig
    class StorageSettings extends MeghConfig<StorageConfig> {
      config(): StorageConfig {
        return {
          default: "files",
          disks: { files: { driver: "local", root } },
        };
      }
    }
    const app = MeghApplication.getInternalApp();
    app.useErrorLogger(false);
    app.useStorage(StorageSettings);
    expect((Storage.disk() as LocalDisk).root).toBe(root);
    expect(() => app.useStorage({ default: "missing" })).toThrow(
      /"missing" is not configured/,
    );
  });

  it("closes the disks when the app closes", async () => {
    const close = vi.spyOn(Storage, "close");
    const app = MeghApplication.getInternalApp();
    app.useErrorLogger(false);
    app.useStorage();
    await app.run(0);
    close.mockClear();
    await app.close();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("FileStorage on disks", () => {
  let storage: FileStorage;
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    storage = new FileStorage();
    consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  it("saves to <cwd>/public as before when useStorage() wasn't called", () => {
    const target = (
      storage as unknown as { onDisk(n?: string): unknown }
    ).onDisk(undefined);
    expect(target).toBe(storage);
  });

  it("saves to a named disk", async () => {
    const s3 = Storage.fake("s3");
    const result = await storage.save(makeFile("photo.png", "png"), {
      disk: "s3",
      to: "avatars",
    });
    expect(result.filename).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(result.disk).toBe("s3");
    expect(result.path).toBe(`avatars/${result.filename}`);
    expect(result.size).toBe(3);
    expect(result.uploadPath).toBe(`/uploads/avatars/${result.filename}`);
    s3.assertExists(result.path, "png");
    expect(s3.files.get(result.path)?.contentType).toBe("image/png");
  });

  it("saves to the default disk once useStorage() was called", async () => {
    Storage.configure({
      default: "s3",
      disks: { s3: { driver: "s3", bucket: "b" } },
    });
    const s3 = Storage.fake("s3");
    const results = await storage.saveAll(
      [makeFile("a.txt"), makeFile("b.txt")],
      {
        to: "batch",
      },
    );
    expect(results.map((r) => r.disk)).toEqual(["s3", "s3"]);
    s3.assertCount(2, "batch");
  });

  it("keeps baseDir when it was set, even with useStorage()", async () => {
    Storage.configure({
      default: "s3",
      disks: { s3: { driver: "s3", bucket: "b" } },
    });
    const s3 = Storage.fake("s3");
    storage.configure({ baseDir: path.join(dir, "public") });
    const result = await storage.save(makeFile("a.txt"));
    expect(result.disk).toBeUndefined();
    expect(fs.existsSync(path.join(dir, "public", result.filename))).toBe(true);
    s3.assertDirectoryEmpty();
  });

  it("uses configure({ disk }) as the default for saves", async () => {
    const media = Storage.fake("media");
    storage.configure({ disk: "media" });
    const result = await storage.save(makeFile("a.txt"), { saveAs: "x.txt" });
    expect(result.path).toBe("x.txt");
    media.assertExists("x.txt", "hello");
  });

  it("saves to a local disk through the same confined code path", async () => {
    const root = path.join(dir, "local-root");
    Storage.configure({ disks: { files: { driver: "local", root } } });
    const result = await storage.save(makeFile("a.txt"), {
      disk: "files",
      to: "docs",
      saveAs: "a.txt",
    });
    expect(result).toMatchObject({
      disk: "files",
      path: "docs/a.txt",
      uploadPath: "/uploads/docs/a.txt",
    });
    expect(fs.readFileSync(path.join(root, "docs", "a.txt"), "utf8")).toBe(
      "hello",
    );
    await expect(
      storage.save(makeFile("b.txt"), { disk: "files", to: "../escape" }),
    ).rejects.toThrow("Invalid upload directory");
    // The shared instance keeps its own root.
    expect((storage as unknown as { baseDir: string }).baseDir).toBe(
      path.join(process.cwd(), "public"),
    );
  });

  it("applies the upload policy on any disk", async () => {
    const s3 = Storage.fake("s3");
    await expect(
      storage.save(makeFile("index.html", "<script>"), { disk: "s3" }),
    ).rejects.toThrow(/not allowed/);
    await expect(
      storage.save(makeFile("a.txt", "x"), { disk: "s3", saveAs: "../a.txt" }),
    ).rejects.toThrow("Invalid filename");
    await expect(
      storage.save(makeFile("a.txt"), { disk: "s3", to: "../up" }),
    ).rejects.toThrow("Invalid upload directory");
    s3.assertDirectoryEmpty();
  });

  it("enforces maxFileSize while streaming to the disk", async () => {
    const s3 = Storage.fake("s3");
    await expect(
      storage.save(makeFile("big.txt", Buffer.alloc(1024)), {
        disk: "s3",
        maxFileSize: 100,
      }),
    ).rejects.toThrow(/exceeds the maximum size/);
    s3.assertDirectoryEmpty();
  });

  it("rejects a truncated stream and removes what was stored", async () => {
    const s3 = Storage.fake("s3");
    const f = makeFile("a.txt");
    (f.file as unknown as { truncated: boolean }).truncated = true;
    await expect(storage.save(f, { disk: "s3" })).rejects.toThrow(
      /exceeds the maximum size/,
    );
    s3.assertDirectoryEmpty();
  });

  it("does not overwrite on a disk unless asked", async () => {
    const s3 = Storage.fake("s3");
    await s3.put("a.txt", "original");
    await expect(
      storage.save(makeFile("a.txt", "new"), {
        disk: "s3",
        preserveFilename: true,
      }),
    ).rejects.toThrow("File a.txt already exists");
    s3.assertExists("a.txt", "original");
    await storage.save(makeFile("a.txt", "new"), {
      disk: "s3",
      saveAs: "a.txt",
      overwrite: true,
    });
    s3.assertExists("a.txt", "new");
  });

  it("reads from filepath and removes the temp file", async () => {
    const s3 = Storage.fake("s3");
    const tmp = path.join(dir, "upload.tmp");
    fs.writeFileSync(tmp, "from-disk");
    const f = {
      type: "file",
      filename: "saved.txt",
      mimetype: "text/plain",
      filepath: tmp,
      file: undefined,
    } as unknown as MultipartFile;
    const result = await storage.save(f, { disk: "s3" });
    s3.assertExists(result.path, "from-disk");
    expect(fs.existsSync(tmp)).toBe(false);
  });

  it("reports a disk failure as a failed upload", async () => {
    const s3 = Storage.fake("s3");
    vi.spyOn(s3, "put").mockRejectedValueOnce(new Error("socket hang up"));
    const err = await storage
      .save(makeFile("a.txt"), { disk: "s3" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SystemUseError);
    expect((err as Error).message).toBe("Failed to upload file a.txt");
  });

  it("transforms images on the way to the disk", async () => {
    const sharp = await import("sharp").then(
      (m) => m.default,
      () => null,
    );
    if (!sharp) return; // sharp isn't installed
    const png = await sharp({
      create: { width: 40, height: 20, channels: 3, background: "#f00" },
    })
      .png()
      .toBuffer();
    const s3 = Storage.fake("s3");
    const result = await storage.save(
      makeFile("pic.png", png, { mimetype: "image/png" }),
      {
        disk: "s3",
        transform: { resize: { width: 10, height: 10 }, format: "webp" },
      },
    );
    expect(result.filename.endsWith(".webp")).toBe(true);
    const meta = await sharp(await s3.get(result.path)).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(10);
    expect(s3.files.get(result.path)?.contentType).toBe("image/webp");
  });
});
