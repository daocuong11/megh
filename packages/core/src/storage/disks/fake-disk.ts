import { Readable } from "stream";
import { FileNotFoundException } from "../errors";
import {
  dirPrefix,
  expiryFrom,
  guessContentType,
  joinUrl,
  normalizeKey,
  toBuffer,
} from "../keys";
import type { Disk, DiskContent, PutOptions, Visibility } from "../types";

/** A file kept by {@link FakeDisk}. */
export interface FakeFile {
  content: Buffer;
  contentType: string;
  visibility?: Visibility;
  lastModified: Date;
}

/**
 * An in-memory disk for tests, returned by `Storage.fake()`. It behaves like
 * a real disk and adds assertions that throw a descriptive error when they
 * fail (any test runner works).
 *
 * @example
 * const disk = Storage.fake('s3');
 * await service.uploadAvatar(user, file);
 * disk.assertExists(`avatars/${user.id}.png`);
 */
export class FakeDisk implements Disk {
  readonly driver = "fake";
  /** Every file on the disk, by path. */
  readonly files = new Map<string, FakeFile>();

  constructor(readonly name = "fake") {}

  async put(
    path: string,
    data: DiskContent,
    options: PutOptions = {},
  ): Promise<void> {
    const key = normalizeKey(path);
    this.files.set(key, {
      content: await toBuffer(data),
      contentType: options.contentType ?? guessContentType(key),
      visibility: options.visibility,
      lastModified: new Date(),
    });
  }

  async get(path: string): Promise<Buffer> {
    return Buffer.from(this.file(path).content);
  }

  async getStream(path: string): Promise<Readable> {
    return Readable.from([await this.get(path)]);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(normalizeKey(path));
  }

  async delete(path: string): Promise<void> {
    this.files.delete(normalizeKey(path));
  }

  async copy(from: string, to: string): Promise<void> {
    const file = this.file(from);
    this.files.set(normalizeKey(to), {
      ...file,
      content: Buffer.from(file.content),
      lastModified: new Date(),
    });
  }

  async move(from: string, to: string): Promise<void> {
    const file = this.file(from);
    this.files.delete(normalizeKey(from));
    this.files.set(normalizeKey(to), file);
  }

  async size(path: string): Promise<number> {
    return this.file(path).content.length;
  }

  async lastModified(path: string): Promise<Date> {
    return this.file(path).lastModified;
  }

  async list(dir?: string): Promise<string[]> {
    const prefix = dirPrefix("", dir);
    return [...this.files.keys()].filter((k) => k.startsWith(prefix)).sort();
  }

  url(path: string): string {
    return joinUrl(`/fake-storage/${this.name}`, normalizeKey(path));
  }

  async temporaryUrl(path: string, expiresIn: number): Promise<string> {
    const expires = expiryFrom(expiresIn).getTime();
    return `${this.url(path)}?expires=${expires}`;
  }

  /**
   * Assert that a file is at `path`, and, when given, that its content is
   * `content` (a string compares as UTF-8).
   */
  assertExists(path: string, content?: string | Buffer): void {
    const key = normalizeKey(path);
    const file = this.files.get(key);
    if (!file) {
      throw new Error(
        `Expected "${key}" to exist on the "${this.name}" disk, but it does not.${this.summary()}`,
      );
    }
    if (content === undefined) return;
    const want = typeof content === "string" ? Buffer.from(content) : content;
    if (!file.content.equals(want)) {
      throw new Error(
        `Expected "${key}" on the "${this.name}" disk to contain ${preview(want)}, but it contains ${preview(file.content)}.`,
      );
    }
  }

  /** Assert that no file is at `path`. */
  assertMissing(path: string): void {
    const key = normalizeKey(path);
    if (this.files.has(key)) {
      throw new Error(
        `Expected "${key}" to be missing from the "${this.name}" disk, but it exists.`,
      );
    }
  }

  /** Assert how many files are under `dir` (the whole disk when left out). */
  assertCount(count: number, dir?: string): void {
    const prefix = dirPrefix("", dir);
    const found = [...this.files.keys()].filter((k) => k.startsWith(prefix));
    if (found.length !== count) {
      const where = prefix ? ` under "${prefix}"` : "";
      throw new Error(
        `Expected ${count} file(s)${where} on the "${this.name}" disk, but found ${found.length}.${this.summary()}`,
      );
    }
  }

  /** Assert that there are no files under `dir` (the whole disk when left out). */
  assertDirectoryEmpty(dir?: string): void {
    this.assertCount(0, dir);
  }

  /** Remove every file. */
  clear(): void {
    this.files.clear();
  }

  private file(path: string): FakeFile {
    const key = normalizeKey(path);
    const file = this.files.get(key);
    if (!file) throw new FileNotFoundException(this.name, key);
    return file;
  }

  private summary(): string {
    const keys = [...this.files.keys()].sort();
    if (!keys.length) return " The disk is empty.";
    const shown = keys.slice(0, 20).map((k) => `\n  - ${k}`);
    const more = keys.length > 20 ? `\n  ... and ${keys.length - 20} more` : "";
    return `\nFiles on the disk:${shown.join("")}${more}`;
  }
}

function preview(content: Buffer): string {
  const text = content.subarray(0, 60).toString("utf8");
  return JSON.stringify(text) + (content.length > 60 ? "..." : "");
}
