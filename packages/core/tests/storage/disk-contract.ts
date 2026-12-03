/**
 * The behaviour every storage disk shares. Each driver's test file runs it
 * against its own disk, so local, fake, S3, Azure and GCS stay consistent.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Readable } from "stream";
import type { Disk } from "../../src/storage/types";
import { FileNotFoundException, StorageError } from "../../src/storage/errors";
import { NotFoundException } from "../../src/errors/http-exceptions";

export interface ContractTarget {
  disk: Disk;
  cleanup?: () => Promise<void> | void;
}

export interface ContractOptions {
  /** Whether `temporaryUrl()` works on this disk. Defaults to true. */
  temporaryUrl?: boolean;
  /** Whether `url()` works on this disk. Defaults to true. */
  url?: boolean;
}

async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of stream as AsyncIterable<Buffer>) {
    chunks.push(Buffer.from(c));
  }
  return Buffer.concat(chunks).toString();
}

export function diskContract(
  label: string,
  make: () => Promise<ContractTarget> | ContractTarget,
  options: ContractOptions = {},
): void {
  describe(`${label}: disk contract`, () => {
    let disk: Disk;
    let target: ContractTarget;

    beforeEach(async () => {
      target = await make();
      disk = target.disk;
    });

    afterEach(async () => {
      await target.cleanup?.();
    });

    it("puts and gets strings, Buffers, Uint8Arrays and streams", async () => {
      await disk.put("a.txt", "string");
      await disk.put("b.txt", Buffer.from("buffer"));
      await disk.put("c.txt", new Uint8Array([104, 105]));
      await disk.put(
        "d.txt",
        Readable.from([Buffer.from("str"), Buffer.from("eam")]),
      );
      expect((await disk.get("a.txt")).toString()).toBe("string");
      expect((await disk.get("b.txt")).toString()).toBe("buffer");
      expect((await disk.get("c.txt")).toString()).toBe("hi");
      expect((await disk.get("d.txt")).toString()).toBe("stream");
    });

    it("replaces an existing file", async () => {
      await disk.put("a.txt", "old");
      await disk.put("a.txt", "new");
      expect((await disk.get("a.txt")).toString()).toBe("new");
    });

    it("reads a file as a stream", async () => {
      await disk.put("dir/s.txt", "streamed");
      expect(await readStream(await disk.getStream("dir/s.txt"))).toBe(
        "streamed",
      );
    });

    it("reports whether a file exists", async () => {
      await disk.put("here.txt", "x");
      expect(await disk.exists("here.txt")).toBe(true);
      expect(await disk.exists("missing.txt")).toBe(false);
    });

    it("throws FileNotFoundException (a 404) for a missing file", async () => {
      for (const call of [
        () => disk.get("missing.txt"),
        () => disk.getStream("missing.txt"),
        () => disk.size("missing.txt"),
        () => disk.lastModified("missing.txt"),
        () => disk.copy("missing.txt", "b.txt"),
        () => disk.move("missing.txt", "b.txt"),
      ]) {
        const err = await call().then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(FileNotFoundException);
        expect(err).toBeInstanceOf(NotFoundException);
        expect((err as FileNotFoundException).path).toBe("missing.txt");
      }
    });

    it("deletes a file, and deleting a missing file is fine", async () => {
      await disk.put("gone.txt", "x");
      await disk.delete("gone.txt");
      expect(await disk.exists("gone.txt")).toBe(false);
      await expect(disk.delete("gone.txt")).resolves.toBeUndefined();
    });

    it("copies and moves files", async () => {
      await disk.put("src.txt", "content");
      await disk.copy("src.txt", "copies/one.txt");
      expect((await disk.get("copies/one.txt")).toString()).toBe("content");
      expect(await disk.exists("src.txt")).toBe(true);

      await disk.move("src.txt", "moved/two.txt");
      expect((await disk.get("moved/two.txt")).toString()).toBe("content");
      expect(await disk.exists("src.txt")).toBe(false);
    });

    it("moving a file onto itself keeps it", async () => {
      await disk.put("same.txt", "x");
      await disk.move("same.txt", "/same.txt");
      expect((await disk.get("same.txt")).toString()).toBe("x");
    });

    it("gives the size and last modified time", async () => {
      const before = Date.now() - 60_000;
      await disk.put("sized.txt", "12345");
      expect(await disk.size("sized.txt")).toBe(5);
      const modified = await disk.lastModified("sized.txt");
      expect(modified).toBeInstanceOf(Date);
      expect(modified.getTime()).toBeGreaterThan(before);
    });

    it("lists files recursively, sorted, relative to the root", async () => {
      await disk.put("b.txt", "x");
      await disk.put("a/2.txt", "x");
      await disk.put("a/1.txt", "x");
      await disk.put("a/deep/3.txt", "x");
      await disk.put("ab/4.txt", "x");
      expect(await disk.list()).toEqual([
        "a/1.txt",
        "a/2.txt",
        "a/deep/3.txt",
        "ab/4.txt",
        "b.txt",
      ]);
      // A folder, not a string prefix: "ab/" isn't under "a".
      expect(await disk.list("a")).toEqual([
        "a/1.txt",
        "a/2.txt",
        "a/deep/3.txt",
      ]);
      expect(await disk.list("/a/deep/")).toEqual(["a/deep/3.txt"]);
      expect(await disk.list("nothing")).toEqual([]);
    });

    it("normalizes paths: leading /, //, ./ and backslashes", async () => {
      await disk.put("/n//./x.txt", "1");
      await disk.put("n\\y.txt", "2");
      expect((await disk.get("n/x.txt")).toString()).toBe("1");
      expect((await disk.get("n/y.txt")).toString()).toBe("2");
      expect(await disk.list("n")).toEqual(["n/x.txt", "n/y.txt"]);
    });

    it.each(["../x.txt", "a/../../x.txt", "..", "", "/", "a\0b.txt"])(
      "refuses the path %j",
      async (bad) => {
        await expect(disk.put(bad, "x")).rejects.toThrow(StorageError);
        await expect(disk.get(bad)).rejects.toThrow(StorageError);
        await expect(disk.exists(bad)).rejects.toThrow(StorageError);
        await expect(disk.delete(bad)).rejects.toThrow(StorageError);
      },
    );

    it("refuses to list outside the root", async () => {
      await expect(disk.list("../")).rejects.toThrow(StorageError);
    });

    if (options.url !== false) {
      it("builds a public URL with the path encoded", () => {
        const url = disk.url("photos/my cat.png");
        expect(url).toContain("photos/my%20cat.png");
      });
    }

    if (options.temporaryUrl !== false) {
      it("builds a temporary URL", async () => {
        await disk.put("t.txt", "x");
        const url = await disk.temporaryUrl("t.txt", 60);
        expect(typeof url).toBe("string");
        expect(url).toContain("t.txt");
        await expect(disk.temporaryUrl("t.txt", 0)).rejects.toThrow(
          StorageError,
        );
      });
    }
  });
}
