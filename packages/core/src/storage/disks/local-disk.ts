import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { resolveWithin } from "../../common/utils/path-utils";
import { FileNotFoundException, StorageError } from "../errors";
import {
  expiryFrom,
  isStream,
  joinUrl,
  normalizeKey,
  normalizePrefix,
} from "../keys";
import type { Disk, DiskContent, LocalDiskConfig } from "../types";

/**
 * Files in a folder on the server. Every path is confined to the root, and
 * symlinks are followed only when their target is inside it too.
 */
export class LocalDisk implements Disk {
  readonly driver = "local";
  /** The absolute root folder. */
  readonly root: string;

  constructor(
    readonly name: string,
    private readonly config: Omit<LocalDiskConfig, "driver"> = {},
  ) {
    this.root = path.resolve(config.root ?? "storage");
  }

  /** Write a file. Local files have no content type or visibility. */
  async put(filePath: string, data: DiskContent): Promise<void> {
    const target = await this.writeTarget(filePath);
    if (isStream(data)) {
      await pipeline(data, fs.createWriteStream(target));
    } else {
      await fs.promises.writeFile(target, data);
    }
  }

  async get(filePath: string): Promise<Buffer> {
    return fs.promises.readFile(await this.existingFile(filePath));
  }

  async getStream(filePath: string): Promise<Readable> {
    return fs.createReadStream(await this.existingFile(filePath));
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await this.existingFile(filePath);
      return true;
    } catch (err) {
      if (err instanceof FileNotFoundException) return false;
      throw err;
    }
  }

  async delete(filePath: string): Promise<void> {
    let real: string;
    try {
      real = await this.existingFile(filePath);
    } catch (err) {
      if (err instanceof FileNotFoundException) return;
      throw err;
    }
    await fs.promises.rm(real, { force: true });
  }

  async copy(from: string, to: string): Promise<void> {
    const source = await this.existingFile(from);
    const target = await this.writeTarget(to);
    await fs.promises.copyFile(source, target);
  }

  async move(from: string, to: string): Promise<void> {
    const source = await this.existingFile(from);
    const target = await this.writeTarget(to);
    try {
      await fs.promises.rename(source, target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EXDEV") throw err;
      await fs.promises.copyFile(source, target);
      await fs.promises.rm(source, { force: true });
    }
  }

  async size(filePath: string): Promise<number> {
    return (await fs.promises.stat(await this.existingFile(filePath))).size;
  }

  async lastModified(filePath: string): Promise<Date> {
    return (await fs.promises.stat(await this.existingFile(filePath))).mtime;
  }

  async list(dir?: string): Promise<string[]> {
    const prefix = normalizePrefix(dir);
    const start = await this.realInside(prefix, true);
    if (!start) return [];
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(start);
    } catch {
      return [];
    }
    if (!stat.isDirectory()) return [];
    const files: string[] = [];
    const walk = async (abs: string, rel: string) => {
      const entries = await fs.promises.readdir(abs, { withFileTypes: true });
      for (const entry of entries) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        // Dirents don't follow symlinks, so a link never leads outside.
        if (entry.isDirectory()) {
          await walk(path.join(abs, entry.name), childRel);
        } else if (entry.isFile()) {
          files.push(childRel);
        }
      }
    };
    await walk(start, prefix);
    return files.sort();
  }

  url(filePath: string): string {
    if (!this.config.url) {
      throw new StorageError(
        `The "${this.name}" disk has no url. Set url in its configuration, e.g. url: "/storage", and serve the folder with app.useStaticFiles().`,
      );
    }
    return joinUrl(this.config.url, normalizeKey(filePath));
  }

  async temporaryUrl(filePath: string, expiresIn: number): Promise<string> {
    const expiresAt = expiryFrom(expiresIn);
    const key = normalizeKey(filePath);
    if (!this.config.signer) {
      throw new StorageError(
        `temporaryUrl() is not supported on the local disk "${this.name}" unless it has a signer. Set signer: (path, expiresAt) => url in its configuration.`,
      );
    }
    return this.config.signer(key, expiresAt);
  }

  /** The absolute path for `filePath`, refusing anything outside the root. */
  resolve(filePath: string): string {
    const full = resolveWithin(this.root, normalizeKey(filePath));
    if (!full) throw new StorageError("Invalid file path");
    return full;
  }

  /**
   * The real path of `key` (following symlinks), or `null` when it doesn't
   * exist. Throws when it, or a symlink on the way, leads outside the root.
   */
  private async realInside(
    key: string,
    allowRoot = false,
  ): Promise<string | null> {
    const candidate = key
      ? resolveWithin(this.root, key)
      : allowRoot
        ? this.root
        : null;
    if (!candidate) throw new StorageError("Invalid file path");
    let real: string;
    let realRoot: string;
    try {
      [real, realRoot] = await Promise.all([
        fs.promises.realpath(candidate),
        fs.promises.realpath(this.root),
      ]);
    } catch {
      return null;
    }
    if (!resolveWithin(realRoot, real, true)) {
      throw new StorageError("Invalid file path");
    }
    return real;
  }

  /** The real path of an existing regular file inside the root. */
  private async existingFile(filePath: string): Promise<string> {
    const key = normalizeKey(filePath);
    const real = await this.realInside(key);
    if (!real) throw new FileNotFoundException(this.name, key);
    const stat = await fs.promises.stat(real);
    if (!stat.isFile()) throw new FileNotFoundException(this.name, key);
    return real;
  }

  /**
   * Create the file's folder and return the real path to write to, refusing
   * anything a symlink would send outside the root: a symlinked folder on
   * the way, or an existing symlinked file.
   */
  private async writeTarget(filePath: string): Promise<string> {
    const fullPath = this.resolve(filePath);
    const dir = path.dirname(fullPath);
    await fs.promises.mkdir(this.root, { recursive: true });
    const realRoot = await fs.promises.realpath(this.root);
    const isInside = async (p: string) =>
      !!resolveWithin(realRoot, await fs.promises.realpath(p), true);

    // Check the deepest existing ancestor before mkdir, so mkdir can't create
    // folders through a symlink that points outside.
    let existing = dir;
    while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
      existing = path.dirname(existing);
    }
    if (!(await isInside(existing))) {
      throw new StorageError("Invalid file path");
    }
    await fs.promises.mkdir(dir, { recursive: true });
    const realDir = await fs.promises.realpath(dir);
    if (!resolveWithin(realRoot, realDir, true)) {
      throw new StorageError("Invalid file path");
    }

    const target = path.join(realDir, path.basename(fullPath));
    let stat: fs.Stats | undefined;
    try {
      stat = await fs.promises.lstat(target);
    } catch {
      // Doesn't exist yet: nothing to follow.
    }
    if (stat?.isSymbolicLink()) {
      let inside = false;
      try {
        inside = await isInside(target);
      } catch {
        // Dangling link: its target is unknown, so refuse it.
      }
      if (!inside) throw new StorageError("Invalid file path");
    } else if (stat?.isDirectory()) {
      throw new StorageError(`"${normalizeKey(filePath)}" is a folder`);
    }
    return target;
  }
}
