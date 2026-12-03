import { Readable } from "stream";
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
import type { AzureDiskConfig, Disk, DiskContent, PutOptions } from "../types";

/** Buffer size and concurrency for streamed uploads. */
const STREAM_BUFFER_SIZE = 4 * 1024 * 1024;
const STREAM_CONCURRENCY = 4;

type UploadOptions = { blobHTTPHeaders: { blobContentType: string } };

/** The part of `BlockBlobClient` this disk uses. */
interface BlobClientLike {
  readonly url: string;
  uploadData(
    data: Buffer | Uint8Array,
    options: UploadOptions,
  ): Promise<unknown>;
  uploadStream(
    stream: Readable,
    bufferSize: number,
    maxConcurrency: number,
    options: UploadOptions,
  ): Promise<unknown>;
  downloadToBuffer(): Promise<Buffer>;
  download(): Promise<{ readableStreamBody?: NodeJS.ReadableStream }>;
  exists(): Promise<boolean>;
  deleteIfExists(): Promise<unknown>;
  getProperties(): Promise<{ contentLength?: number; lastModified?: Date }>;
  beginCopyFromURL(url: string): Promise<{ pollUntilDone(): Promise<unknown> }>;
  generateSasUrl(options: {
    permissions: unknown;
    expiresOn: Date;
  }): Promise<string>;
}

/** The part of `ContainerClient` this disk uses. */
export interface ContainerClientLike {
  getBlockBlobClient(name: string): BlobClientLike;
  listBlobsFlat(options?: { prefix?: string }): AsyncIterable<{ name: string }>;
}

interface ServiceClientLike {
  getContainerClient(name: string): ContainerClientLike;
  getUserDelegationKey(startsOn: Date, expiresOn: Date): Promise<unknown>;
}

/** @internal The parts of `@azure/storage-blob` this disk uses. */
export interface AzureSdk {
  BlobServiceClient: {
    new (url: string, credential?: unknown): ServiceClientLike;
    fromConnectionString(connectionString: string): ServiceClientLike;
  };
  StorageSharedKeyCredential: new (name: string, key: string) => unknown;
  BlobSASPermissions: { parse(permissions: string): unknown };
  generateBlobSASQueryParameters(
    values: Record<string, unknown>,
    key: unknown,
    accountName: string,
  ): { toString(): string };
}

/**
 * Azure Blob Storage. Needs `@azure/storage-blob`. Visibility is set on the
 * container in Azure, so `put()` ignores it.
 */
export class AzureDisk implements Disk {
  readonly driver = "azure";
  private readonly root: string;
  private containerClient: ContainerClientLike | undefined;
  private serviceClient: ServiceClientLike | undefined;

  constructor(
    readonly name: string,
    private readonly config: Omit<AzureDiskConfig, "driver">,
    private sdkModule?: AzureSdk,
  ) {
    if (!config.container && !config.client) {
      throw new StorageError(`The "${name}" disk (azure) needs a container.`);
    }
    if (
      !config.client &&
      !config.connectionString &&
      !(config.accountName && (config.accountKey || config.credential))
    ) {
      throw new StorageError(
        `The "${name}" disk (azure) needs a connectionString, or accountName with accountKey or credential.`,
      );
    }
    this.root = normalizePrefix(config.root);
    this.containerClient = config.client as ContainerClientLike | undefined;
  }

  /** The `ContainerClient` this disk uses. */
  get client(): ContainerClientLike {
    if (!this.containerClient) {
      this.containerClient = this.service().getContainerClient(
        this.config.container,
      );
    }
    return this.containerClient;
  }

  async put(
    path: string,
    data: DiskContent,
    options: PutOptions = {},
  ): Promise<void> {
    const key = this.key(path);
    const blob = this.client.getBlockBlobClient(key);
    const headers = {
      blobHTTPHeaders: {
        blobContentType: options.contentType ?? guessContentType(key),
      },
    };
    if (isStream(data)) {
      await blob.uploadStream(
        data,
        STREAM_BUFFER_SIZE,
        STREAM_CONCURRENCY,
        headers,
      );
    } else {
      const body = typeof data === "string" ? Buffer.from(data) : data;
      await blob.uploadData(body, headers);
    }
  }

  async get(path: string): Promise<Buffer> {
    try {
      return await this.blob(path).downloadToBuffer();
    } catch (err) {
      throw this.notFound(err, path);
    }
  }

  async getStream(path: string): Promise<Readable> {
    try {
      const response = await this.blob(path).download();
      return response.readableStreamBody as Readable;
    } catch (err) {
      throw this.notFound(err, path);
    }
  }

  async exists(path: string): Promise<boolean> {
    return this.blob(path).exists();
  }

  async delete(path: string): Promise<void> {
    await this.blob(path).deleteIfExists();
  }

  async copy(from: string, to: string): Promise<void> {
    const source = this.blob(from);
    try {
      const poller = await this.blob(to).beginCopyFromURL(source.url);
      await poller.pollUntilDone();
    } catch (err) {
      throw this.notFound(err, from);
    }
  }

  async move(from: string, to: string): Promise<void> {
    if (this.key(from) === this.key(to)) {
      await this.properties(from);
      return;
    }
    await this.copy(from, to);
    await this.delete(from);
  }

  async size(path: string): Promise<number> {
    return Number((await this.properties(path)).contentLength ?? 0);
  }

  async lastModified(path: string): Promise<Date> {
    return new Date((await this.properties(path)).lastModified ?? 0);
  }

  async list(dir?: string): Promise<string[]> {
    const prefix = dirPrefix(this.root, dir);
    const keys: string[] = [];
    for await (const item of this.client.listBlobsFlat(
      prefix ? { prefix } : {},
    )) {
      keys.push(stripRoot(this.root, item.name));
    }
    return keys.sort();
  }

  url(path: string): string {
    const key = this.key(path);
    if (this.config.url) return joinUrl(this.config.url, key);
    return this.client.getBlockBlobClient(key).url;
  }

  async temporaryUrl(path: string, expiresIn: number): Promise<string> {
    const expiresOn = expiryFrom(expiresIn);
    const sdk = this.sdk();
    const permissions = sdk.BlobSASPermissions.parse("r");
    const blob = this.blob(path);
    if (this.config.credential && !this.config.client) {
      // A token credential can't sign: ask Azure for a user delegation key.
      const startsOn = new Date(Date.now() - 5 * 60 * 1000);
      const key = await this.service().getUserDelegationKey(
        startsOn,
        expiresOn,
      );
      const sas = sdk.generateBlobSASQueryParameters(
        {
          containerName: this.config.container,
          blobName: this.key(path),
          permissions,
          startsOn,
          expiresOn,
        },
        key,
        this.config.accountName!,
      );
      return `${blob.url}?${sas.toString()}`;
    }
    return blob.generateSasUrl({ permissions, expiresOn });
  }

  private key(path: string): string {
    return joinKey(this.root, normalizeKey(path));
  }

  private blob(path: string): BlobClientLike {
    return this.client.getBlockBlobClient(this.key(path));
  }

  private sdk(): AzureSdk {
    return (this.sdkModule ??= requireOptional<AzureSdk>(
      "@azure/storage-blob",
      { error: (message) => new StorageError(message) },
    ));
  }

  private service(): ServiceClientLike {
    if (this.serviceClient) return this.serviceClient;
    const sdk = this.sdk();
    const { connectionString, accountName, accountKey, credential, endpoint } =
      this.config;
    if (connectionString) {
      this.serviceClient =
        sdk.BlobServiceClient.fromConnectionString(connectionString);
    } else {
      const url = endpoint ?? `https://${accountName}.blob.core.windows.net`;
      const auth = accountKey
        ? new sdk.StorageSharedKeyCredential(accountName!, accountKey)
        : credential;
      this.serviceClient = new sdk.BlobServiceClient(url, auth);
    }
    return this.serviceClient;
  }

  private async properties(path: string) {
    try {
      return await this.blob(path).getProperties();
    } catch (err) {
      throw this.notFound(err, path);
    }
  }

  /** `err` as a FileNotFoundException when Azure said 404, else `err` itself. */
  private notFound(err: unknown, path: string): unknown {
    const e = err as { statusCode?: number; code?: string } | null;
    if (e?.statusCode === 404 || e?.code === "BlobNotFound") {
      return new FileNotFoundException(this.name, normalizeKey(path));
    }
    return err;
  }
}
