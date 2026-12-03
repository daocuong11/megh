import fs, { PathLike } from "fs";
import path from "path";
import { PassThrough, Transform, Writable } from "stream";
import { pipeline } from "stream/promises";
import { MultipartFile } from "../http/multipart";
import { AppService } from "../common/decorators";
import { SystemUseError } from "../common/exceptions/system-exception";
import { SavedMultipartFile } from "@fastify/multipart";
import { internalLogger } from "../observability/internal-logger";
import {
  InternalErrorException,
  NotFoundException,
} from "../common/exceptions/http-exceptions";
import {
  DEFAULT_ALLOWED_UPLOAD_EXTENSIONS,
  fileExtension,
  isSafeFilename,
  randomFilename,
  resolveWithin,
} from "../common/utils/path-utils";
import { LocalDisk } from "./disks/local-disk";
import { guessContentType, joinKey, normalizePrefix } from "./keys";
import { Storage } from "./storage";
import type { Disk } from "./types";

const log = internalLogger("storage");

export interface TransformOptions {
  resize?: { width: number; height: number };
  format?: "jpeg" | "png" | "webp" | "avif";
  quality?: number;
}

export interface FileStorageInterface {
  transform(options: TransformOptions): FileStorage;
  save(
    file: MultipartFile,
    options?: SaveOptionsSingle,
  ): Promise<SavedFileInfo>;
  saveAll(
    files: MultipartFile[],
    options?: SaveOptions,
  ): Promise<SavedFileInfo[]>;
  remove(filepath: string): Promise<void>;
}

export interface UploadPolicy {
  /**
   * Allowed file extensions (with the dot, case-insensitive). Defaults to
   * {@link DEFAULT_ALLOWED_UPLOAD_EXTENSIONS}. `null` disables the check.
   */
  allowedExtensions?: string[] | null;
  /**
   * Allowed MIME types as reported by the client. Not checked unless set.
   * Entries ending in `/*` match a whole family, e.g. `"image/*"`.
   */
  allowedMimeTypes?: string[] | null;
  /** Maximum size of a single file in bytes. Defaults to 50MB. */
  maxFileSize?: number;
}

export interface SaveOptions extends UploadPolicy {
  /**
   * The storage disk to save to, e.g. `"s3"`. See {@link FileStorageOptions.disk}
   * for the default.
   */
  disk?: string;
  /** Overwrite an existing file with the same name. Defaults to `false`. */
  overwrite?: boolean;
  /** Sub-directory of the storage root to save into. */
  to?: string;
  /**
   * Keep the client's filename instead of generating a random one.
   * Defaults to `false`.
   */
  preserveFilename?: boolean;
  /** Image transformation for this call. */
  transform?: TransformOptions;
}

export interface SaveOptionsSingle extends SaveOptions {
  /** Explicit filename to save as. Must be a plain filename. */
  saveAs?: string;
}

export interface FileStorageOptions extends UploadPolicy {
  /** Storage root. Defaults to `<cwd>/public`. */
  baseDir?: string;
  /**
   * The storage disk saves go to unless they name one. Left out, saves go to
   * the default disk when `app.useStorage()` was called and `baseDir` wasn't
   * set, and to `baseDir` otherwise.
   */
  disk?: string;
}

export interface SavedFileInfo {
  filename: string;
  originalFilename: string;
  size: number;
  uploadPath: string;
  staticPath: string;
  /** The file's path on its disk (or under `baseDir`), e.g. `avatars/x.png`. */
  path: string;
  /** The disk it was saved to; left out when it was saved under `baseDir`. */
  disk?: string;
}

const DEFAULT_MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB

@AppService
export class FileStorage implements FileStorageInterface {
  private transformOptions: TransformOptions | null = null;
  private baseDir: string;
  private baseDirSet = false;
  private diskName: string | undefined;
  private policy: Required<UploadPolicy> = {
    allowedExtensions: [...DEFAULT_ALLOWED_UPLOAD_EXTENSIONS],
    allowedMimeTypes: null,
    maxFileSize: DEFAULT_MAX_FILE_SIZE,
  };

  constructor() {
    this.baseDir = path.join(process.cwd(), "public");
  }

  /**
   * Change the storage root and the default upload policy.
   */
  configure(options: FileStorageOptions): this {
    const { baseDir, disk, ...policy } = options;
    if (baseDir) {
      this.baseDir = path.resolve(baseDir);
      this.baseDirSet = true;
    }
    if (disk !== undefined) this.diskName = disk;
    for (const [key, value] of Object.entries(policy)) {
      if (value !== undefined) (this.policy as any)[key] = value;
    }
    return this;
  }

  /**
   * Return a storage handle that applies `options` to its next saves.
   *
   * The returned object is scoped to the caller, so concurrent requests on
   * the shared `FileStorage` instance never see each other's transforms.
   */
  transform(options: TransformOptions): FileStorage {
    const scoped = Object.create(this) as FileStorage;
    scoped.transformOptions = options;
    return scoped;
  }

  /**
   * Read a file under the storage root.
   */
  async getUploadFile(filePath: string) {
    const fullPath = await this.resolveExistingFile(filePath);
    return fs.promises.readFile(fullPath);
  }

  /**
   * Stream a file under the storage root as a download.
   */
  async download(filepath: PathLike) {
    const fullPath = await this.resolveExistingFile(filepath.toString());
    return {
      download: true,
      stream: fs.createReadStream(fullPath),
      filename: path.basename(fullPath),
    };
  }

  /**
   * Stream a file under the storage root as a download named `filename`.
   */
  async downloadAs(filepath: PathLike, filename: string) {
    const fullPath = await this.resolveExistingFile(filepath.toString());
    return {
      download: true,
      stream: fs.createReadStream(fullPath),
      filename,
    };
  }

  /**
   * Save a single file with optional transformations
   */
  async save(
    f: MultipartFile,
    options?: SaveOptionsSingle,
  ): Promise<SavedFileInfo> {
    if (!f || f.type !== "file") {
      throw new SystemUseError("Invalid file type");
    }
    const target = this.onDisk(options?.disk);
    if (target instanceof FileStorage) {
      const uploadDir = target.resolveUploadDir(options?.to);
      return target.saveOne(f, uploadDir, options ?? {}, options?.saveAs);
    }
    return this.saveToDisk(target, f, options ?? {}, options?.saveAs);
  }

  /**
   * Save multiple files
   */
  async saveAll(
    files: MultipartFile[],
    options?: SaveOptions,
  ): Promise<SavedFileInfo[]> {
    if (!files || files.length === 0) {
      return [];
    }

    const target = this.onDisk(options?.disk);
    const results: SavedFileInfo[] = [];
    if (target instanceof FileStorage) {
      const uploadDir = target.resolveUploadDir(options?.to);
      for (const f of files) {
        results.push(await target.saveOne(f, uploadDir, options ?? {}));
      }
    } else {
      for (const f of files) {
        results.push(await this.saveToDisk(target, f, options ?? {}));
      }
    }
    return results;
  }

  /**
   * Remove a file from storage
   */
  async remove(filepath: string): Promise<void> {
    const fullPath = resolveWithin(this.baseDir, filepath);
    if (!fullPath) {
      throw new SystemUseError("Invalid file path");
    }

    if (!this.isFileExists(fullPath)) {
      throw new SystemUseError("File doesn't exist");
    }

    try {
      fs.unlinkSync(fullPath);
    } catch (error) {
      log.error({ err: error }, "File removal error");
      throw new SystemUseError("Failed to remove file");
    }
  }

  private async saveOne(
    f: MultipartFile,
    uploadDir: string,
    options: SaveOptions,
    saveAs?: string,
  ): Promise<SavedFileInfo> {
    const policy = this.effectivePolicy(options);
    const transform = options.transform ?? this.transformOptions;
    const originalFilename = f.filename;

    this.validateFilename(originalFilename);
    if (saveAs !== undefined) this.validateFilename(saveAs);
    this.checkPolicy(originalFilename, f.mimetype, policy);
    if (saveAs !== undefined) this.checkPolicy(saveAs, undefined, policy);

    const isImage = !!transform && this.isImageFile(originalFilename);
    let filename: string;
    if (saveAs !== undefined) {
      filename = saveAs;
    } else if (options.preserveFilename) {
      filename = originalFilename;
    } else {
      const ext =
        isImage && transform?.format
          ? transform.format === "jpeg"
            ? ".jpg"
            : "." + transform.format
          : fileExtension(originalFilename);
      filename = randomFilename(ext);
    }

    const fullPath = resolveWithin(uploadDir, filename);
    if (!fullPath) {
      throw new SystemUseError("Invalid file path");
    }

    const overwrite = options.overwrite ?? false;
    if (!overwrite && this.isFileExists(fullPath)) {
      throw new SystemUseError(`File ${filename} already exists`);
    }

    const savedFile = f as SavedMultipartFile;
    let source: NodeJS.ReadableStream;
    if (f.file) {
      source = f.file;
    } else if (savedFile.filepath) {
      const { size } = await fs.promises.stat(savedFile.filepath);
      if (size > policy.maxFileSize) {
        this.removeFileSync(savedFile.filepath);
        throw new SystemUseError(
          `File ${originalFilename} exceeds the maximum size`,
        );
      }
      source = fs.createReadStream(savedFile.filepath);
    } else {
      throw new SystemUseError("No file stream or filepath available");
    }

    // Follows symlinks: the real target must still be inside baseDir.
    const target = await this.confineSaveTarget(uploadDir, fullPath);

    let size = 0;
    const limiter = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        if (size > policy.maxFileSize) {
          cb(
            new SystemUseError(
              `File ${originalFilename} exceeds the maximum size`,
            ),
          );
        } else {
          cb(null, chunk);
        }
      },
    });
    // "wx" fails if the file appeared after the existence check above.
    const out = fs.createWriteStream(target, {
      flags: overwrite ? "w" : "wx",
    });

    try {
      if (isImage) {
        await this.processImage(source, limiter, out, transform!);
      } else {
        await pipeline(source, limiter, out);
      }
      if ((f.file as any)?.truncated) {
        throw new SystemUseError(
          `File ${originalFilename} exceeds the maximum size`,
        );
      }
    } catch (err: any) {
      if (err?.code !== "EEXIST") this.removeFileSync(target);
      if (
        err instanceof SystemUseError ||
        err instanceof InternalErrorException
      ) {
        throw err;
      }
      if (err?.code === "EEXIST") {
        throw new SystemUseError(`File ${filename} already exists`);
      }
      log.error({ err, file: originalFilename }, "Failed to save file");
      throw new SystemUseError(`Failed to upload file ${originalFilename}`);
    } finally {
      if (savedFile.filepath && !f.file) {
        this.removeFileSync(savedFile.filepath);
      }
    }

    const rel = path.relative(this.baseDir, fullPath).split(path.sep).join("/");
    return {
      filename,
      originalFilename,
      size,
      uploadPath: "/uploads/" + rel,
      staticPath: "/static/" + rel,
      path: rel,
      ...(this.localDiskName ? { disk: this.localDiskName } : {}),
    };
  }

  /** Set on the scoped copy that saves to a local disk's root. */
  private localDiskName: string | undefined;

  /**
   * Where a save goes: a copy of this storage rooted at a local disk's
   * folder (or this storage itself, for `baseDir`), or another disk.
   */
  private onDisk(name: string | undefined): FileStorage | Disk {
    const diskName = name ?? this.diskName;
    let disk: Disk;
    if (diskName !== undefined) {
      disk = Storage.disk(diskName);
    } else if (this.baseDirSet || !Storage.isConfigured) {
      return this;
    } else {
      disk = Storage.disk();
    }
    if (!(disk instanceof LocalDisk)) return disk;
    // Same code path as baseDir, so the symlink checks are the same.
    const scoped = Object.create(this) as FileStorage;
    scoped.baseDir = disk.root;
    scoped.localDiskName = disk.name;
    return scoped;
  }

  /** Save one file to a disk other than a local one, e.g. S3. */
  private async saveToDisk(
    disk: Disk,
    f: MultipartFile,
    options: SaveOptions,
    saveAs?: string,
  ): Promise<SavedFileInfo> {
    if (!f || f.type !== "file") {
      throw new SystemUseError("Invalid file type");
    }
    const policy = this.effectivePolicy(options);
    const transform = options.transform ?? this.transformOptions;
    const originalFilename = f.filename;

    this.validateFilename(originalFilename);
    if (saveAs !== undefined) this.validateFilename(saveAs);
    this.checkPolicy(originalFilename, f.mimetype, policy);
    if (saveAs !== undefined) this.checkPolicy(saveAs, undefined, policy);

    let dir: string;
    try {
      dir = normalizePrefix(options.to);
    } catch {
      throw new SystemUseError("Invalid upload directory");
    }

    const isImage = !!transform && this.isImageFile(originalFilename);
    const filename = this.targetFilename(
      originalFilename,
      options,
      saveAs,
      isImage ? transform : null,
    );
    const key = joinKey(dir, filename);

    if (!(options.overwrite ?? false) && (await disk.exists(key))) {
      throw new SystemUseError(`File ${filename} already exists`);
    }

    const savedFile = f as SavedMultipartFile;
    let source: NodeJS.ReadableStream;
    if (f.file) {
      source = f.file;
    } else if (savedFile.filepath) {
      const { size } = await fs.promises.stat(savedFile.filepath);
      if (size > policy.maxFileSize) {
        this.removeFileSync(savedFile.filepath);
        throw new SystemUseError(
          `File ${originalFilename} exceeds the maximum size`,
        );
      }
      source = fs.createReadStream(savedFile.filepath);
    } else {
      throw new SystemUseError("No file stream or filepath available");
    }

    let size = 0;
    const limiter = this.sizeLimiter(
      originalFilename,
      policy.maxFileSize,
      (n) => {
        size = n;
      },
    );
    const body = new PassThrough();
    try {
      const put = disk
        .put(key, body, { contentType: guessContentType(filename) })
        .catch((err) => {
          // Stop the upstream pipeline when the disk gives up reading.
          body.destroy(err);
          throw err;
        });
      const write = isImage
        ? this.processImage(source, limiter, body, transform!)
        : pipeline(source, limiter, body);
      const [written, stored] = await Promise.allSettled([write, put]);
      // The limit and image errors say more than the disk's "stream closed".
      if (written.status === "rejected" && isOwnError(written.reason)) {
        throw written.reason;
      }
      if (stored.status === "rejected") throw stored.reason;
      if (written.status === "rejected") throw written.reason;
      if ((f.file as { truncated?: boolean } | undefined)?.truncated) {
        await disk.delete(key).catch(() => {});
        throw new SystemUseError(
          `File ${originalFilename} exceeds the maximum size`,
        );
      }
    } catch (err) {
      body.destroy();
      if (isOwnError(err)) throw err;
      log.error(
        { err, file: originalFilename, disk: disk.name },
        "Failed to save file",
      );
      throw new SystemUseError(`Failed to upload file ${originalFilename}`);
    } finally {
      if (savedFile.filepath && !f.file) {
        this.removeFileSync(savedFile.filepath);
      }
    }

    return {
      filename,
      originalFilename,
      size,
      uploadPath: "/uploads/" + key,
      staticPath: "/static/" + key,
      path: key,
      disk: disk.name,
    };
  }

  /** The name a file is saved under. */
  private targetFilename(
    originalFilename: string,
    options: SaveOptions,
    saveAs: string | undefined,
    imageTransform: TransformOptions | null,
  ): string {
    if (saveAs !== undefined) return saveAs;
    if (options.preserveFilename) return originalFilename;
    const ext = imageTransform?.format
      ? imageTransform.format === "jpeg"
        ? ".jpg"
        : "." + imageTransform.format
      : fileExtension(originalFilename);
    return randomFilename(ext);
  }

  /** A pass-through that fails once more than `max` bytes went through. */
  private sizeLimiter(
    originalFilename: string,
    max: number,
    onSize: (size: number) => void,
  ): Transform {
    let size = 0;
    return new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        onSize(size);
        if (size > max) {
          cb(
            new SystemUseError(
              `File ${originalFilename} exceeds the maximum size`,
            ),
          );
        } else {
          cb(null, chunk);
        }
      },
    });
  }

  /**
   * Process image with transformations using sharp
   */
  private async processImage(
    fileStream: NodeJS.ReadableStream,
    limiter: Transform,
    out: Writable,
    options: TransformOptions,
  ): Promise<void> {
    let sharp: any;
    try {
      sharp = await import("sharp");
    } catch {
      out.destroy();
      throw new InternalErrorException(
        "sharp module not found. Please install sharp to use image transformations.",
      );
    }

    let sharpPipeline = sharp.default();
    if (options.resize) {
      sharpPipeline = sharpPipeline.resize(
        options.resize.width,
        options.resize.height,
        { fit: "inside", withoutEnlargement: true },
      );
    }

    if (options.format) {
      const quality = options.quality || 80;
      switch (options.format) {
        case "jpeg":
          sharpPipeline = sharpPipeline.jpeg({ quality });
          break;
        case "png":
          sharpPipeline = sharpPipeline.png({ quality });
          break;
        case "webp":
          sharpPipeline = sharpPipeline.webp({ quality });
          break;
        case "avif":
          sharpPipeline = sharpPipeline.avif({ quality });
          break;
      }
    }

    try {
      await pipeline(fileStream, limiter, sharpPipeline, out);
    } catch (error: any) {
      if (error instanceof SystemUseError) throw error;
      log.error({ err: error }, "Image processing failed");
      throw new InternalErrorException("Image processing failed");
    }
  }

  /**
   * Helper methods
   */
  private effectivePolicy(options: UploadPolicy): Required<UploadPolicy> {
    return {
      allowedExtensions:
        options.allowedExtensions !== undefined
          ? options.allowedExtensions
          : this.policy.allowedExtensions,
      allowedMimeTypes:
        options.allowedMimeTypes !== undefined
          ? options.allowedMimeTypes
          : this.policy.allowedMimeTypes,
      maxFileSize: options.maxFileSize ?? this.policy.maxFileSize,
    };
  }

  private checkPolicy(
    filename: string,
    mimetype: string | undefined,
    policy: Required<UploadPolicy>,
  ): void {
    if (policy.allowedExtensions) {
      const ext = fileExtension(filename);
      const allowed = policy.allowedExtensions.map((e) => e.toLowerCase());
      if (!ext || !allowed.includes(ext)) {
        throw new SystemUseError(
          `File type "${ext || filename}" is not allowed`,
        );
      }
    }
    if (policy.allowedMimeTypes) {
      const type = (mimetype || "").toLowerCase();
      const ok = policy.allowedMimeTypes.some((m) => {
        const want = m.toLowerCase();
        return want.endsWith("/*")
          ? type.startsWith(want.slice(0, -1))
          : type === want;
      });
      if (!ok) {
        throw new SystemUseError(`MIME type "${mimetype}" is not allowed`);
      }
    }
  }

  private resolveUploadDir(to?: string): string {
    if (to === undefined || to === "") return this.baseDir;
    const dir = resolveWithin(this.baseDir, to, true);
    if (!dir) {
      throw new SystemUseError("Invalid upload directory");
    }
    return dir;
  }

  /**
   * Resolve `filePath` inside the storage root, following symlinks, and make
   * sure it is an existing regular file.
   */
  private async resolveExistingFile(filePath: string): Promise<string> {
    const candidate = resolveWithin(this.baseDir, filePath);
    if (!candidate) {
      throw new SystemUseError("Invalid file path");
    }
    let real: string;
    let realBase: string;
    try {
      real = await fs.promises.realpath(candidate);
      realBase = await fs.promises.realpath(this.baseDir);
    } catch {
      throw new NotFoundException("File not found");
    }
    if (!resolveWithin(realBase, real)) {
      throw new SystemUseError("Invalid file path");
    }
    const stat = await fs.promises.stat(real);
    if (!stat.isFile()) {
      throw new NotFoundException("File not found");
    }
    return real;
  }

  /**
   * Create `uploadDir` and return the real path to write `fullPath` to,
   * rejecting anything a symlink would send outside the storage root: a
   * symlinked directory on the way, or an existing symlinked file.
   */
  private async confineSaveTarget(
    uploadDir: string,
    fullPath: string,
  ): Promise<string> {
    await this.ensureDirectoryExists(this.baseDir);
    const realBase = await fs.promises.realpath(this.baseDir);
    const isInside = async (p: string) =>
      !!resolveWithin(realBase, await fs.promises.realpath(p), true);

    // Check the deepest existing ancestor before mkdir, so mkdir can't create
    // directories through a symlink that points outside.
    let existing = uploadDir;
    while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
      existing = path.dirname(existing);
    }
    if (!(await isInside(existing))) {
      throw new SystemUseError("Invalid upload directory");
    }
    await this.ensureDirectoryExists(uploadDir);
    const realDir = await fs.promises.realpath(uploadDir);
    if (!resolveWithin(realBase, realDir, true)) {
      throw new SystemUseError("Invalid upload directory");
    }

    const target = path.join(realDir, path.basename(fullPath));
    let isLink = false;
    try {
      isLink = (await fs.promises.lstat(target)).isSymbolicLink();
    } catch {
      // Doesn't exist yet: nothing to follow.
    }
    if (isLink) {
      let inside = false;
      try {
        inside = await isInside(target);
      } catch {
        // Dangling link: its target is unknown, so refuse it.
      }
      if (!inside) throw new SystemUseError("Invalid file path");
    }
    return target;
  }

  private isFileExists(fpath: string): boolean {
    return fs.existsSync(fpath);
  }

  private async ensureDirectoryExists(dirPath: string): Promise<void> {
    await fs.promises.mkdir(dirPath, { recursive: true });
  }

  private removeFileSync(filepath: string): void {
    try {
      if (fs.existsSync(filepath)) {
        fs.unlinkSync(filepath);
      }
    } catch (error) {
      log.error({ err: error }, "Failed to remove temp file");
    }
  }

  private isImageFile(filename: string): boolean {
    const ext = fileExtension(filename);
    return [".jpg", ".jpeg", ".png", ".webp", ".avif", ".gif", ".bmp"].includes(
      ext,
    );
  }

  private validateFilename(filename: string): void {
    if (!isSafeFilename(filename)) {
      throw new SystemUseError("Invalid filename");
    }
  }
}

function isOwnError(err: unknown): boolean {
  return err instanceof SystemUseError || err instanceof InternalErrorException;
}
