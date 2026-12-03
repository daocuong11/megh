import type { Readable } from "stream";

/** `public` files can be read by anyone with the URL; `private` ones can't. */
export type Visibility = "public" | "private";

/** What `put()` accepts. */
export type DiskContent = Buffer | Uint8Array | string | Readable;

export interface PutOptions {
  /** The file's MIME type. Defaults to one guessed from the extension. */
  contentType?: string;
  /**
   * `public` or `private`. Sent as an ACL on S3 and GCS, so leave it out on
   * buckets that have ACLs turned off. Azure and local disks ignore it.
   * Defaults to the disk's `visibility`.
   */
  visibility?: Visibility;
}

/**
 * One storage disk. Every driver has the same methods, so code written
 * against the local disk works on S3, Azure and GCS.
 *
 * Paths are relative to the disk's root and use `/`. A leading `/` is
 * ignored; `..` segments are refused.
 */
export interface Disk {
  /** The disk's name in the configuration. */
  readonly name: string;
  /** `local`, `s3`, `azure`, `gcs`, `fake`, or a custom driver's name. */
  readonly driver: string;

  /** Write a file, replacing any file at `path`. */
  put(path: string, data: DiskContent, options?: PutOptions): Promise<void>;
  /** Read a whole file. Throws `FileNotFoundException` when it isn't there. */
  get(path: string): Promise<Buffer>;
  /** Read a file as a stream. Throws `FileNotFoundException` when it isn't there. */
  getStream(path: string): Promise<Readable>;
  /** Whether a file is at `path`. */
  exists(path: string): Promise<boolean>;
  /** Delete a file. Deleting a missing file is not an error. */
  delete(path: string): Promise<void>;
  /** Copy a file, replacing any file at `to`. */
  copy(from: string, to: string): Promise<void>;
  /** Move a file, replacing any file at `to`. */
  move(from: string, to: string): Promise<void>;
  /** The file's size in bytes. */
  size(path: string): Promise<number>;
  /** When the file was last written. */
  lastModified(path: string): Promise<Date>;
  /**
   * Every file under `dir` (the whole disk when left out), recursively,
   * as paths relative to the disk's root, sorted.
   */
  list(dir?: string): Promise<string[]>;
  /** The file's public URL, from the disk's `url` setting or the provider's address. */
  url(path: string): string;
  /**
   * A URL that reads the file for `expiresIn` seconds: presigned on S3, a SAS
   * on Azure, a signed URL on GCS. The local disk needs a `signer`.
   */
  temporaryUrl(path: string, expiresIn: number): Promise<string>;
}

interface BaseDiskConfig {
  /** Base URL that `url()` puts in front of a path, e.g. a CDN. */
  url?: string;
  /** Default visibility for `put()`. Left out, no ACL is sent. */
  visibility?: Visibility;
}

/** Files on the server's disk. */
export interface LocalDiskConfig extends BaseDiskConfig {
  driver: "local";
  /** The folder files live in, relative to the working directory. Defaults to `storage`. */
  root?: string;
  /**
   * Builds the URL `temporaryUrl()` returns, e.g. a signed route of your app.
   * Without it, `temporaryUrl()` throws.
   */
  signer?: (path: string, expiresAt: Date) => string | Promise<string>;
}

/** Amazon S3 and S3-compatible services (R2, MinIO, Spaces, B2, Wasabi). */
export interface S3DiskConfig extends BaseDiskConfig {
  driver: "s3";
  bucket: string;
  /** e.g. `us-east-1`. Cloudflare R2 uses `auto`. Defaults to `AWS_REGION`. */
  region?: string;
  /** The service's endpoint, for S3-compatible services. */
  endpoint?: string;
  /** Put the bucket in the path instead of the host name. MinIO needs it. */
  forcePathStyle?: boolean;
  /** Left out, the AWS SDK finds credentials itself (env, profile, IAM role). */
  credentials?: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
  };
  /** A folder inside the bucket every path is relative to. */
  root?: string;
  /** Extra `S3Client` options, applied last. */
  options?: Record<string, unknown>;
  /** An `S3Client` you built yourself. The connection settings above are then ignored. */
  client?: unknown;
}

/** Azure Blob Storage. */
export interface AzureDiskConfig extends BaseDiskConfig {
  driver: "azure";
  container: string;
  /** A connection string, e.g. `UseDevelopmentStorage=true` for Azurite. */
  connectionString?: string;
  /** With `accountKey` or `credential`, when there is no connection string. */
  accountName?: string;
  accountKey?: string;
  /**
   * A token credential from `@azure/identity`, e.g. `new DefaultAzureCredential()`.
   * `temporaryUrl()` then signs with a user delegation key.
   */
  credential?: unknown;
  /** The blob service URL. Defaults to `https://<accountName>.blob.core.windows.net`. */
  endpoint?: string;
  /** A folder inside the container every path is relative to. */
  root?: string;
  /** A `ContainerClient` you built yourself. The connection settings above are then ignored. */
  client?: unknown;
}

/** Google Cloud Storage. */
export interface GcsDiskConfig extends BaseDiskConfig {
  driver: "gcs";
  bucket: string;
  projectId?: string;
  /** Path to a service account key file. Left out, Application Default Credentials are used. */
  keyFilename?: string;
  /** Service account credentials, in place of `keyFilename`. */
  credentials?: { client_email: string; private_key: string };
  /** The API endpoint, e.g. for an emulator. */
  apiEndpoint?: string;
  /** A folder inside the bucket every path is relative to. */
  root?: string;
  /** Extra `Storage` options, applied last. */
  options?: Record<string, unknown>;
  /** A `Bucket` you built yourself. The connection settings above are then ignored. */
  client?: unknown;
}

/** A disk's settings, or a disk of your own. */
export type DiskConfig =
  LocalDiskConfig | S3DiskConfig | AzureDiskConfig | GcsDiskConfig | Disk;

/** Options for `app.useStorage()`. */
export interface StorageConfig {
  /** The disk `Storage.disk()` returns when no name is given. Defaults to `local`. */
  default?: string;
  /**
   * Named disks. A `local` disk with root `storage` is always there unless
   * you replace it.
   */
  disks?: Record<string, DiskConfig>;
}
