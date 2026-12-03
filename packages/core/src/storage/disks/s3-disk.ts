import { Readable } from "stream";
import { requireOptional } from "../../common/utils/optional-peer";
import { FileNotFoundException, StorageError } from "../errors";
import {
  dirPrefix,
  encodeKey,
  expiryFrom,
  guessContentType,
  isStream,
  joinKey,
  joinUrl,
  normalizeKey,
  normalizePrefix,
  streamToBuffer,
  stripRoot,
} from "../keys";
import type { Disk, DiskContent, PutOptions, S3DiskConfig } from "../types";

/** Parts of a streamed upload. S3 needs at least 5 MiB for all but the last. */
const PART_SIZE = 8 * 1024 * 1024;

const INSTALL = ["@aws-sdk/client-s3", "@aws-sdk/s3-request-presigner"];
const storageError = (message: string) => new StorageError(message);

/** The fields of S3 command outputs this disk reads. */
interface S3Output {
  Body?: unknown;
  ContentLength?: number;
  LastModified?: Date | string;
  Contents?: { Key?: string }[];
  IsTruncated?: boolean;
  NextContinuationToken?: string;
  UploadId?: string;
  ETag?: string;
}

/** The part of `S3Client` this disk uses. */
export interface S3ClientLike {
  send(command: unknown): Promise<S3Output>;
  destroy?(): void;
}

type S3Command = new (input: Record<string, unknown>) => unknown;

/** @internal The SDK modules, replaceable in tests. */
export interface S3Modules {
  sdk?: {
    S3Client?: new (config: Record<string, unknown>) => S3ClientLike;
    [command: string]: unknown;
  };
  presigner?: {
    getSignedUrl(
      client: unknown,
      command: unknown,
      options: { expiresIn: number },
    ): Promise<string>;
  };
}

/**
 * Amazon S3 and S3-compatible services: Cloudflare R2, MinIO, DigitalOcean
 * Spaces, Backblaze B2, Wasabi. Needs `@aws-sdk/client-s3` (and
 * `@aws-sdk/s3-request-presigner` for `temporaryUrl()`).
 */
export class S3Disk implements Disk {
  readonly driver = "s3";
  private readonly root: string;
  private clientInstance: S3ClientLike | undefined;
  private readonly ownsClient: boolean;

  constructor(
    readonly name: string,
    private readonly config: Omit<S3DiskConfig, "driver">,
    private readonly modules: S3Modules = {},
  ) {
    if (!config.bucket) {
      throw new StorageError(`The "${name}" disk (s3) needs a bucket.`);
    }
    this.root = normalizePrefix(config.root);
    this.clientInstance = config.client as S3ClientLike | undefined;
    this.ownsClient = !config.client;
  }

  /** The `S3Client` this disk uses. */
  get client(): S3ClientLike {
    if (!this.clientInstance) {
      const { region, endpoint, forcePathStyle, credentials, options } =
        this.config;
      const S3Client = this.sdk().S3Client!;
      this.clientInstance = new S3Client({
        ...(region ? { region } : {}),
        ...(endpoint ? { endpoint } : {}),
        ...(forcePathStyle !== undefined ? { forcePathStyle } : {}),
        ...(credentials ? { credentials } : {}),
        ...options,
      });
    }
    return this.clientInstance;
  }

  async put(
    path: string,
    data: DiskContent,
    options: PutOptions = {},
  ): Promise<void> {
    const key = this.key(path);
    const visibility = options.visibility ?? this.config.visibility;
    const params = {
      Bucket: this.config.bucket,
      Key: key,
      ContentType: options.contentType ?? guessContentType(key),
      ...(visibility
        ? { ACL: visibility === "public" ? "public-read" : "private" }
        : {}),
    };
    if (isStream(data)) return this.putStream(params, data);
    await this.send("PutObjectCommand", {
      ...params,
      Body: typeof data === "string" ? Buffer.from(data) : data,
    });
  }

  async get(path: string): Promise<Buffer> {
    const body = await this.body(path);
    if (isReadable(body)) return streamToBuffer(body);
    return Buffer.from(await body.transformToByteArray());
  }

  async getStream(path: string): Promise<Readable> {
    const body = await this.body(path);
    if (isReadable(body)) return body;
    return Readable.from([Buffer.from(await body.transformToByteArray())]);
  }

  async exists(path: string): Promise<boolean> {
    try {
      await this.head(path);
      return true;
    } catch (err) {
      if (err instanceof FileNotFoundException) return false;
      throw err;
    }
  }

  async delete(path: string): Promise<void> {
    await this.send("DeleteObjectCommand", {
      Bucket: this.config.bucket,
      Key: this.key(path),
    });
  }

  async copy(from: string, to: string): Promise<void> {
    const source = this.key(from);
    try {
      await this.send("CopyObjectCommand", {
        Bucket: this.config.bucket,
        Key: this.key(to),
        CopySource: `${this.config.bucket}/${encodeKey(source)}`,
      });
    } catch (err) {
      throw this.notFound(err, from);
    }
  }

  async move(from: string, to: string): Promise<void> {
    if (this.key(from) === this.key(to)) {
      await this.head(from);
      return;
    }
    await this.copy(from, to);
    await this.delete(from);
  }

  async size(path: string): Promise<number> {
    return Number((await this.head(path)).ContentLength ?? 0);
  }

  async lastModified(path: string): Promise<Date> {
    return new Date((await this.head(path)).LastModified ?? 0);
  }

  async list(dir?: string): Promise<string[]> {
    const prefix = dirPrefix(this.root, dir);
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.send("ListObjectsV2Command", {
        Bucket: this.config.bucket,
        ...(prefix ? { Prefix: prefix } : {}),
        ...(token ? { ContinuationToken: token } : {}),
      });
      for (const item of page.Contents ?? []) {
        // Folder markers made by consoles end in "/".
        if (item.Key && !item.Key.endsWith("/")) {
          keys.push(stripRoot(this.root, item.Key));
        }
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return keys.sort();
  }

  url(path: string): string {
    const key = this.key(path);
    const { url, endpoint, forcePathStyle, region, bucket } = this.config;
    if (url) return joinUrl(url, key);
    if (endpoint) {
      const base = new URL(endpoint);
      const origin = base.origin + base.pathname.replace(/\/+$/, "");
      if (forcePathStyle) return joinUrl(`${origin}/${bucket}`, key);
      return joinUrl(`${base.protocol}//${bucket}.${base.host}`, key);
    }
    const host = region ? `s3.${region}.amazonaws.com` : "s3.amazonaws.com";
    return joinUrl(`https://${bucket}.${host}`, key);
  }

  async temporaryUrl(path: string, expiresIn: number): Promise<string> {
    expiryFrom(expiresIn);
    const presigner = (this.modules.presigner ??= requireOptional(
      "@aws-sdk/s3-request-presigner",
      { install: INSTALL, error: storageError },
    ));
    const command = new (this.command("GetObjectCommand"))({
      Bucket: this.config.bucket,
      Key: this.key(path),
    });
    return presigner!.getSignedUrl(this.client, command, {
      expiresIn: Math.ceil(expiresIn),
    });
  }

  /** Close the client's connections, unless it was passed in. */
  async close(): Promise<void> {
    if (!this.ownsClient) return;
    this.clientInstance?.destroy?.();
    this.clientInstance = undefined;
  }

  private key(path: string): string {
    return joinKey(this.root, normalizeKey(path));
  }

  private sdk(): NonNullable<S3Modules["sdk"]> {
    return (this.modules.sdk ??= requireOptional("@aws-sdk/client-s3", {
      install: INSTALL,
      error: storageError,
    }))!;
  }

  private command(name: string): S3Command {
    return this.sdk()[name] as S3Command;
  }

  private send(name: string, input: Record<string, unknown>) {
    return this.client.send(new (this.command(name))(input));
  }

  private async head(path: string): Promise<S3Output> {
    try {
      return await this.send("HeadObjectCommand", {
        Bucket: this.config.bucket,
        Key: this.key(path),
      });
    } catch (err) {
      throw this.notFound(err, path);
    }
  }

  private async body(
    path: string,
  ): Promise<Readable | { transformToByteArray(): Promise<Uint8Array> }> {
    try {
      const result = await this.send("GetObjectCommand", {
        Bucket: this.config.bucket,
        Key: this.key(path),
      });
      return result.Body as
        Readable | { transformToByteArray(): Promise<Uint8Array> };
    } catch (err) {
      throw this.notFound(err, path);
    }
  }

  /** `err` as a FileNotFoundException when S3 said 404, else `err` itself. */
  private notFound(err: unknown, path: string): unknown {
    const e = err as {
      name?: string;
      $metadata?: { httpStatusCode?: number };
    } | null;
    if (
      e?.name === "NoSuchKey" ||
      e?.name === "NotFound" ||
      e?.$metadata?.httpStatusCode === 404
    ) {
      return new FileNotFoundException(this.name, normalizeKey(path));
    }
    return err;
  }

  /**
   * Upload a stream without knowing its length: one PutObject when it fits
   * in a part, a multipart upload otherwise. Memory use stays near one part.
   */
  private async putStream(
    params: Record<string, unknown>,
    stream: Readable,
  ): Promise<void> {
    let pending: Buffer[] = [];
    let pendingSize = 0;
    let uploadId: string | undefined;
    const parts: { ETag?: string; PartNumber: number }[] = [];
    const target = { Bucket: params.Bucket, Key: params.Key };

    const uploadPart = async (body: Buffer) => {
      if (!uploadId) {
        const created = await this.send("CreateMultipartUploadCommand", params);
        uploadId = created.UploadId;
      }
      const PartNumber = parts.length + 1;
      const result = await this.send("UploadPartCommand", {
        ...target,
        UploadId: uploadId,
        PartNumber,
        Body: body,
      });
      parts.push({ ETag: result.ETag, PartNumber });
    };

    try {
      for await (const chunk of stream) {
        const buf: Buffer =
          typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        pending.push(buf);
        pendingSize += buf.length;
        while (pendingSize >= PART_SIZE) {
          const all = Buffer.concat(pending);
          await uploadPart(all.subarray(0, PART_SIZE));
          const rest = all.subarray(PART_SIZE);
          pending = rest.length ? [rest] : [];
          pendingSize = rest.length;
        }
      }
      if (!uploadId) {
        await this.send("PutObjectCommand", {
          ...params,
          Body: Buffer.concat(pending),
        });
        return;
      }
      if (pendingSize > 0) await uploadPart(Buffer.concat(pending));
      await this.send("CompleteMultipartUploadCommand", {
        ...target,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts },
      });
    } catch (err) {
      if (uploadId) {
        await this.send("AbortMultipartUploadCommand", {
          ...target,
          UploadId: uploadId,
        }).catch(() => {});
      }
      throw err;
    }
  }
}

function isReadable(value: unknown): value is Readable {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Readable).pipe === "function"
  );
}
