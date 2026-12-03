import { Readable, Writable } from "stream";
import { pipeline } from "stream/promises";
import { requireOptional } from "../../common/utils/optional-peer";
import { FileNotFoundException, StorageError } from "../errors";
import {
  dirPrefix,
  expiryFrom,
  guessContentType,
  isStream,
  joinKey,
  joinUrl,
  normalizeKey,
  normalizePrefix,
  stripRoot,
} from "../keys";
import type { Disk, DiskContent, GcsDiskConfig, PutOptions } from "../types";

type SaveOptions = {
  contentType: string;
  resumable: boolean;
  predefinedAcl?: string;
};

/** The part of a GCS `File` this disk uses. */
interface GcsFileLike {
  save(data: Buffer | Uint8Array, options: SaveOptions): Promise<unknown>;
  createWriteStream(options: SaveOptions): Writable;
  createReadStream(): Readable;
  download(): Promise<[Buffer]>;
  exists(): Promise<[boolean]>;
  delete(options: { ignoreNotFound: boolean }): Promise<unknown>;
  copy(destination: GcsFileLike): Promise<unknown>;
  move(destination: GcsFileLike): Promise<unknown>;
  getMetadata(): Promise<[{ size?: string | number; updated?: string }]>;
  getSignedUrl(options: {
    version: "v4";
    action: "read";
    expires: Date;
  }): Promise<[string]>;
}

/** The part of a GCS `Bucket` this disk uses. */
export interface BucketLike {
  readonly name?: string;
  file(name: string): GcsFileLike;
  getFiles(options: {
    prefix?: string;
    autoPaginate?: boolean;
  }): Promise<[{ name: string }[], ...unknown[]]>;
}

/** @internal The part of `@google-cloud/storage` this disk uses. */
export interface GcsSdk {
  Storage: new (options: Record<string, unknown>) => {
    bucket(name: string): BucketLike;
  };
}

/** Google Cloud Storage. Needs `@google-cloud/storage`. */
export class GcsDisk implements Disk {
  readonly driver = "gcs";
  private readonly root: string;
  private bucketInstance: BucketLike | undefined;

  constructor(
    readonly name: string,
    private readonly config: Omit<GcsDiskConfig, "driver">,
    private sdkModule?: GcsSdk,
  ) {
    if (!config.bucket && !config.client) {
      throw new StorageError(`The "${name}" disk (gcs) needs a bucket.`);
    }
    this.root = normalizePrefix(config.root);
    this.bucketInstance = config.client as BucketLike | undefined;
  }

  /** The `Bucket` this disk uses. */
  get client(): BucketLike {
    if (!this.bucketInstance) {
      const sdk = (this.sdkModule ??= requireOptional<GcsSdk>(
        "@google-cloud/storage",
        { error: (message) => new StorageError(message) },
      ));
      const { projectId, keyFilename, credentials, apiEndpoint, options } =
        this.config;
      const storage = new sdk.Storage({
        ...(projectId ? { projectId } : {}),
        ...(keyFilename ? { keyFilename } : {}),
        ...(credentials ? { credentials } : {}),
        ...(apiEndpoint ? { apiEndpoint } : {}),
        ...options,
      });
      this.bucketInstance = storage.bucket(this.config.bucket);
    }
    return this.bucketInstance;
  }

  async put(
    path: string,
    data: DiskContent,
    options: PutOptions = {},
  ): Promise<void> {
    const key = this.key(path);
    const visibility = options.visibility ?? this.config.visibility;
    const saveOptions: SaveOptions = {
      contentType: options.contentType ?? guessContentType(key),
      resumable: false,
      ...(visibility
        ? {
            predefinedAcl: visibility === "public" ? "publicRead" : "private",
          }
        : {}),
    };
    const file = this.client.file(key);
    if (isStream(data)) {
      await pipeline(data, file.createWriteStream(saveOptions));
    } else {
      const body = typeof data === "string" ? Buffer.from(data) : data;
      await file.save(body, saveOptions);
    }
  }

  async get(path: string): Promise<Buffer> {
    try {
      const [content] = await this.file(path).download();
      return content;
    } catch (err) {
      throw this.notFound(err, path);
    }
  }

  async getStream(path: string): Promise<Readable> {
    // A read stream reports a missing file only once read: check first.
    await this.metadata(path);
    return this.file(path).createReadStream();
  }

  async exists(path: string): Promise<boolean> {
    const [exists] = await this.file(path).exists();
    return exists;
  }

  async delete(path: string): Promise<void> {
    await this.file(path).delete({ ignoreNotFound: true });
  }

  async copy(from: string, to: string): Promise<void> {
    try {
      await this.file(from).copy(this.file(to));
    } catch (err) {
      throw this.notFound(err, from);
    }
  }

  async move(from: string, to: string): Promise<void> {
    if (this.key(from) === this.key(to)) {
      await this.metadata(from);
      return;
    }
    try {
      await this.file(from).move(this.file(to));
    } catch (err) {
      throw this.notFound(err, from);
    }
  }

  async size(path: string): Promise<number> {
    return Number((await this.metadata(path)).size ?? 0);
  }

  async lastModified(path: string): Promise<Date> {
    return new Date((await this.metadata(path)).updated ?? 0);
  }

  async list(dir?: string): Promise<string[]> {
    const prefix = dirPrefix(this.root, dir);
    const [files] = await this.client.getFiles({
      autoPaginate: true,
      ...(prefix ? { prefix } : {}),
    });
    return files
      .map((f) => f.name)
      .filter((name) => !name.endsWith("/"))
      .map((name) => stripRoot(this.root, name))
      .sort();
  }

  url(path: string): string {
    const key = this.key(path);
    if (this.config.url) return joinUrl(this.config.url, key);
    const bucket = this.config.bucket ?? this.client.name;
    return joinUrl(`https://storage.googleapis.com/${bucket}`, key);
  }

  async temporaryUrl(path: string, expiresIn: number): Promise<string> {
    const expires = expiryFrom(expiresIn);
    const [url] = await this.file(path).getSignedUrl({
      version: "v4",
      action: "read",
      expires,
    });
    return url;
  }

  private key(path: string): string {
    return joinKey(this.root, normalizeKey(path));
  }

  private file(path: string): GcsFileLike {
    return this.client.file(this.key(path));
  }

  private async metadata(path: string) {
    try {
      const [metadata] = await this.file(path).getMetadata();
      return metadata;
    } catch (err) {
      throw this.notFound(err, path);
    }
  }

  /** `err` as a FileNotFoundException when GCS said 404, else `err` itself. */
  private notFound(err: unknown, path: string): unknown {
    const e = err as {
      code?: number;
      response?: { statusCode?: number };
    } | null;
    if (e?.code === 404 || e?.response?.statusCode === 404) {
      return new FileNotFoundException(this.name, normalizeKey(path));
    }
    return err;
  }
}
