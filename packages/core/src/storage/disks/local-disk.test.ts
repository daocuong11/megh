import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { LocalDisk } from "./local-disk";
import { StorageError } from "../errors";
import { diskContract } from "../../../tests/storage/disk-contract";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "megh-disk-"));
}

diskContract("local", () => {
  const dir = tempRoot();
  return {
    disk: new LocalDisk("local", {
      root: path.join(dir, "files"),
      url: "/storage",
      signer: (p, expiresAt) => `/signed/${p}?expires=${expiresAt.getTime()}`,
    }),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
});

describe("LocalDisk", () => {
  let dir: string;
  let root: string;
  let disk: LocalDisk;

  beforeEach(() => {
    dir = tempRoot();
    root = path.join(dir, "files");
    disk = new LocalDisk("local", { root });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes under the root, creating folders", async () => {
    await disk.put("a/b/c.txt", "x");
    expect(fs.readFileSync(path.join(root, "a", "b", "c.txt"), "utf8")).toBe(
      "x",
    );
  });

  it("defaults the root to <cwd>/storage", () => {
    expect(new LocalDisk("local").root).toBe(path.resolve("storage"));
  });

  it("lists nothing when the root doesn't exist yet", async () => {
    expect(await disk.list()).toEqual([]);
  });

  it("refuses to write over a folder", async () => {
    await disk.put("folder/x.txt", "x");
    await expect(disk.put("folder", "y")).rejects.toThrow(/is a folder/);
  });

  it("does not report a folder as a file", async () => {
    await disk.put("folder/x.txt", "x");
    expect(await disk.exists("folder")).toBe(false);
  });

  it("refuses an absolute path outside the root on Windows drive letters", async () => {
    if (process.platform !== "win32") return;
    await expect(disk.put("C:\\Windows\\evil.txt", "x")).rejects.toThrow(
      StorageError,
    );
  });

  it("throws on url() without a url setting", () => {
    expect(() => disk.url("a.txt")).toThrow(/has no url/);
  });

  it("throws on temporaryUrl() without a signer", async () => {
    await expect(disk.temporaryUrl("a.txt", 60)).rejects.toThrow(
      /not supported on the local disk "local" unless it has a signer/,
    );
  });

  it("passes the normalized path and expiry to the signer", async () => {
    const calls: [string, Date][] = [];
    const signed = new LocalDisk("local", {
      root,
      signer: (p, at) => {
        calls.push([p, at]);
        return "signed";
      },
    });
    const before = Date.now();
    expect(await signed.temporaryUrl("/a//b.txt", 120)).toBe("signed");
    expect(calls[0][0]).toBe("a/b.txt");
    expect(calls[0][1].getTime()).toBeGreaterThanOrEqual(before + 120_000);
  });

  describe("symlinks", () => {
    let outside: string;

    beforeEach(() => {
      outside = path.join(dir, "outside");
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
      fs.mkdirSync(root, { recursive: true });
    });

    function link(target: string, at: string, type: "file" | "dir"): boolean {
      try {
        fs.symlinkSync(target, at, type === "dir" ? "junction" : "file");
        return true;
      } catch {
        return false; // symlinks need extra privileges on some Windows setups
      }
    }

    it("refuses to read through a symlinked file that leaves the root", async () => {
      if (
        !link(
          path.join(outside, "secret.txt"),
          path.join(root, "l.txt"),
          "file",
        )
      )
        return;
      await expect(disk.get("l.txt")).rejects.toThrow("Invalid file path");
      await expect(disk.put("l.txt", "overwrite")).rejects.toThrow(
        "Invalid file path",
      );
      expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe(
        "secret",
      );
    });

    it("refuses to write or list through a symlinked folder that leaves the root", async () => {
      if (!link(outside, path.join(root, "out"), "dir")) return;
      await expect(disk.put("out/new.txt", "x")).rejects.toThrow(
        "Invalid file path",
      );
      await expect(disk.put("out/sub/new.txt", "x")).rejects.toThrow(
        "Invalid file path",
      );
      await expect(disk.get("out/secret.txt")).rejects.toThrow(
        "Invalid file path",
      );
      await expect(disk.list("out")).rejects.toThrow("Invalid file path");
      // The whole-disk listing doesn't follow the link either.
      expect(await disk.list()).toEqual([]);
      expect(fs.existsSync(path.join(outside, "new.txt"))).toBe(false);
    });

    it("follows a symlink that stays inside the root", async () => {
      await disk.put("real/a.txt", "inside");
      if (!link(path.join(root, "real"), path.join(root, "alias"), "dir"))
        return;
      expect((await disk.get("alias/a.txt")).toString()).toBe("inside");
    });
  });
});
