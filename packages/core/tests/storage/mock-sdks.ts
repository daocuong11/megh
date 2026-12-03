/**
 * In-memory stand-ins for the S3, Azure Blob and GCS clients, so the storage
 * drivers can be tested without a network. They keep objects in a Map and
 * answer the way the real services do (404 errors, pagination, multipart).
 */
import { Readable, Writable } from "stream";

interface StoredObject {
  body: Buffer;
  contentType?: string;
  acl?: string;
  lastModified: Date;
}

async function readAll(data: unknown): Promise<Buffer> {
  if (typeof data === "string") return Buffer.from(data);
  if (data instanceof Uint8Array) return Buffer.from(data);
  const chunks: Buffer[] = [];
  for await (const chunk of data as AsyncIterable<Buffer | string>) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

function httpError(name: string, status: number, extra = {}): Error {
  return Object.assign(new Error(name), {
    name,
    $metadata: { httpStatusCode: status },
    ...extra,
  });
}

// ─── S3 ──────────────────────────────────────────────────────────────────────

type S3Input = Record<string, unknown> & { Key?: string; Bucket?: string };

/**
 * An `S3Client` whose `send()` runs the real SDK command objects against a
 * Map. `calls` records every command name and input.
 */
export class MemoryS3Client {
  readonly objects = new Map<string, StoredObject>();
  readonly calls: { name: string; input: S3Input }[] = [];
  private uploads = new Map<
    string,
    { key: string; parts: Map<number, Buffer>; params: S3Input }
  >();
  private nextUpload = 1;
  /** Keys per ListObjectsV2 page, small so pagination is exercised. */
  pageSize = 2;
  destroyed = false;

  constructor(readonly bucket = "test-bucket") {}

  destroy(): void {
    this.destroyed = true;
  }

  async send(command: { constructor: { name: string }; input: S3Input }) {
    const name = command.constructor.name;
    const input = command.input;
    this.calls.push({ name, input });
    if (input.Bucket !== undefined && input.Bucket !== this.bucket) {
      throw httpError("NoSuchBucket", 404);
    }
    const key = input.Key as string;
    switch (name) {
      case "PutObjectCommand":
        this.objects.set(key, {
          body: await readAll(input.Body),
          contentType: input.ContentType as string | undefined,
          acl: input.ACL as string | undefined,
          lastModified: new Date(),
        });
        return {};
      case "GetObjectCommand": {
        const obj = this.objects.get(key);
        if (!obj) throw httpError("NoSuchKey", 404);
        return { Body: Readable.from([Buffer.from(obj.body)]) };
      }
      case "HeadObjectCommand": {
        const obj = this.objects.get(key);
        if (!obj) throw httpError("NotFound", 404);
        return {
          ContentLength: obj.body.length,
          LastModified: obj.lastModified,
          ContentType: obj.contentType,
        };
      }
      case "DeleteObjectCommand":
        this.objects.delete(key);
        return {};
      case "CopyObjectCommand": {
        const source = String(input.CopySource);
        const slash = source.indexOf("/");
        const bucket = source.slice(0, slash);
        const sourceKey = source
          .slice(slash + 1)
          .split("/")
          .map(decodeURIComponent)
          .join("/");
        const obj = this.objects.get(sourceKey);
        if (bucket !== this.bucket || !obj) throw httpError("NoSuchKey", 404);
        this.objects.set(key, { ...obj, lastModified: new Date() });
        return {};
      }
      case "ListObjectsV2Command": {
        const prefix = (input.Prefix as string | undefined) ?? "";
        const all = [...this.objects.keys()]
          .filter((k) => k.startsWith(prefix))
          .sort();
        const start = input.ContinuationToken
          ? Number(input.ContinuationToken)
          : 0;
        const page = all.slice(start, start + this.pageSize);
        const more = start + this.pageSize < all.length;
        return {
          Contents: page.map((Key) => ({ Key })),
          IsTruncated: more,
          NextContinuationToken: more
            ? String(start + this.pageSize)
            : undefined,
        };
      }
      case "CreateMultipartUploadCommand": {
        const id = `upload-${this.nextUpload++}`;
        this.uploads.set(id, { key, parts: new Map(), params: input });
        return { UploadId: id };
      }
      case "UploadPartCommand": {
        const upload = this.uploads.get(input.UploadId as string);
        if (!upload) throw httpError("NoSuchUpload", 404);
        upload.parts.set(input.PartNumber as number, await readAll(input.Body));
        return { ETag: `"etag-${input.PartNumber}"` };
      }
      case "CompleteMultipartUploadCommand": {
        const upload = this.uploads.get(input.UploadId as string);
        if (!upload) throw httpError("NoSuchUpload", 404);
        const parts = (
          input.MultipartUpload as { Parts: { PartNumber: number }[] }
        ).Parts.map((p) => upload.parts.get(p.PartNumber)!);
        this.objects.set(upload.key, {
          body: Buffer.concat(parts),
          contentType: upload.params.ContentType as string | undefined,
          lastModified: new Date(),
        });
        this.uploads.delete(input.UploadId as string);
        return {};
      }
      case "AbortMultipartUploadCommand":
        this.uploads.delete(input.UploadId as string);
        return {};
      default:
        throw new Error(`MemoryS3Client: unexpected ${name}`);
    }
  }

  /** Multipart uploads started and not completed or aborted. */
  get openUploads(): number {
    return this.uploads.size;
  }
}

// ─── Azure Blob ──────────────────────────────────────────────────────────────

function blobNotFound(): Error {
  return Object.assign(new Error("The specified blob does not exist."), {
    statusCode: 404,
    code: "BlobNotFound",
  });
}

/** A `ContainerClient` over a Map. */
export class MemoryContainerClient {
  readonly blobs = new Map<string, StoredObject>();
  readonly base: string;

  constructor(readonly containerName = "test-container") {
    this.base = `https://acct.blob.core.windows.net/${containerName}`;
  }

  getBlockBlobClient(name: string) {
    const blobs = this.blobs;
    const url = `${this.base}/${name.split("/").map(encodeURIComponent).join("/")}`;
    const nameFromUrl = (u: string) =>
      u
        .slice(this.base.length + 1)
        .split("?")[0]
        .split("/")
        .map(decodeURIComponent)
        .join("/");
    const store = (
      body: Buffer,
      options?: { blobHTTPHeaders?: { blobContentType?: string } },
    ) => {
      blobs.set(name, {
        body,
        contentType: options?.blobHTTPHeaders?.blobContentType,
        lastModified: new Date(),
      });
    };
    const read = () => {
      const blob = blobs.get(name);
      if (!blob) throw blobNotFound();
      return blob;
    };
    return {
      url,
      async uploadData(
        data: Buffer,
        options?: { blobHTTPHeaders?: { blobContentType?: string } },
      ) {
        store(Buffer.from(data), options);
      },
      async uploadStream(
        stream: Readable,
        _size: number,
        _concurrency: number,
        options?: { blobHTTPHeaders?: { blobContentType?: string } },
      ) {
        store(await readAll(stream), options);
      },
      async downloadToBuffer() {
        return Buffer.from(read().body);
      },
      async download() {
        return {
          readableStreamBody: Readable.from([Buffer.from(read().body)]),
        };
      },
      async exists() {
        return blobs.has(name);
      },
      async deleteIfExists() {
        return { succeeded: blobs.delete(name) };
      },
      async getProperties() {
        const blob = read();
        return {
          contentLength: blob.body.length,
          lastModified: blob.lastModified,
          contentType: blob.contentType,
        };
      },
      async beginCopyFromURL(source: string) {
        const blob = blobs.get(nameFromUrl(source));
        if (!blob) throw blobNotFound();
        return {
          async pollUntilDone() {
            blobs.set(name, { ...blob, lastModified: new Date() });
          },
        };
      },
      async generateSasUrl(options: { permissions: unknown; expiresOn: Date }) {
        return `${url}?sp=${String(options.permissions)}&se=${encodeURIComponent(options.expiresOn.toISOString())}&sig=fake`;
      },
    };
  }

  async *listBlobsFlat(options: { prefix?: string } = {}) {
    for (const name of [...this.blobs.keys()].sort()) {
      if (!options.prefix || name.startsWith(options.prefix)) yield { name };
    }
  }
}

// ─── Google Cloud Storage ────────────────────────────────────────────────────

function gcsNotFound(): Error {
  return Object.assign(new Error("No such object"), { code: 404 });
}

/** A GCS `Bucket` over a Map. */
export class MemoryBucket {
  readonly objects = new Map<string, StoredObject>();
  readonly signed: { name: string; expires: Date }[] = [];

  constructor(readonly name = "test-bucket") {}

  file(fileName: string) {
    const objects = this.objects;
    const signed = this.signed;
    const bucket = this.name;
    const read = () => {
      const obj = objects.get(fileName);
      if (!obj) throw gcsNotFound();
      return obj;
    };
    const save = (
      body: Buffer,
      options?: { contentType?: string; predefinedAcl?: string },
    ) => {
      objects.set(fileName, {
        body,
        contentType: options?.contentType,
        acl: options?.predefinedAcl,
        lastModified: new Date(),
      });
    };
    return {
      name: fileName,
      async save(
        data: Buffer,
        options?: { contentType?: string; predefinedAcl?: string },
      ) {
        save(Buffer.from(data), options);
      },
      createWriteStream(options?: {
        contentType?: string;
        predefinedAcl?: string;
      }) {
        const chunks: Buffer[] = [];
        return new Writable({
          write(chunk, _enc, cb) {
            chunks.push(chunk);
            cb();
          },
          final(cb) {
            save(Buffer.concat(chunks), options);
            cb();
          },
        });
      },
      createReadStream() {
        return Readable.from([Buffer.from(read().body)]);
      },
      async download(): Promise<[Buffer]> {
        return [Buffer.from(read().body)];
      },
      async exists(): Promise<[boolean]> {
        return [objects.has(fileName)];
      },
      async delete(options?: { ignoreNotFound?: boolean }) {
        if (!objects.delete(fileName) && !options?.ignoreNotFound) {
          throw gcsNotFound();
        }
      },
      async copy(dest: { name: string }) {
        objects.set(dest.name, { ...read(), lastModified: new Date() });
      },
      async move(dest: { name: string }) {
        const obj = read();
        objects.delete(fileName);
        objects.set(dest.name, obj);
      },
      async getMetadata() {
        const obj = read();
        return [
          {
            size: String(obj.body.length),
            updated: obj.lastModified.toISOString(),
            contentType: obj.contentType,
          },
        ];
      },
      async getSignedUrl(options: { expires: Date }): Promise<[string]> {
        signed.push({ name: fileName, expires: options.expires });
        return [
          `https://storage.googleapis.com/${bucket}/${fileName}?X-Goog-Expires=${options.expires.getTime()}`,
        ];
      },
    };
  }

  async getFiles(options: { prefix?: string } = {}) {
    const files = [...this.objects.keys()]
      .filter((k) => !options.prefix || k.startsWith(options.prefix))
      .sort()
      .map((name) => ({ name }));
    return [files] as [{ name: string }[]];
  }
}
