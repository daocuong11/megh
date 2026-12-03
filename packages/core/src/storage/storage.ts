import type { Readable } from "stream";
import { createInjectDecorator, Injectable } from "../di";
import { AzureDisk } from "./disks/azure-disk";
import { FakeDisk } from "./disks/fake-disk";
import { GcsDisk } from "./disks/gcs-disk";
import { LocalDisk } from "./disks/local-disk";
import { S3Disk } from "./disks/s3-disk";
import { StorageError } from "./errors";
import type {
  Disk,
  DiskConfig,
  DiskContent,
  PutOptions,
  StorageConfig,
} from "./types";

const DEFAULT_DISKS: Record<string, DiskConfig> = {
  local: { driver: "local", root: "storage" },
};

interface ResolvedStorageConfig {
  default: string;
  disks: Record<string, DiskConfig>;
}

/**
 * Named storage disks. Inject it like any service, or call the static
 * methods; every instance shares the configuration set by
 * `app.useStorage()`. Without it, there is one `local` disk with root
 * `storage`.
 *
 * @example
 * constructor(private readonly storage: Storage) {}
 *
 * await this.storage.disk('s3').put(`avatars/${id}.png`, buffer);
 * const url = await this.storage.disk('s3').temporaryUrl(`avatars/${id}.png`, 300);
 */
@Injectable()
export class Storage {
  private static config: ResolvedStorageConfig | undefined;
  private static readonly disks = new Map<string, Disk>();
  private static readonly fakes = new Map<string, FakeDisk>();

  /**
   * Set the disks. Called by `app.useStorage()`; call it yourself outside a
   * Megh app.
   *
   * @throws StorageError when a disk's settings are invalid or the default
   *   disk isn't configured.
   */
  static configure(options: StorageConfig = {}): void {
    const disks = { ...DEFAULT_DISKS, ...options.disks };
    const name = options.default ?? "local";
    if (!disks[name]) {
      throw new StorageError(
        `The default disk "${name}" is not configured. Configured disks: ${Object.keys(disks).join(", ")}.`,
      );
    }
    // Build every disk now, so bad settings fail at startup.
    const built = new Map<string, Disk>();
    for (const [diskName, config] of Object.entries(disks)) {
      built.set(diskName, createDisk(diskName, config));
    }
    void Storage.close();
    Storage.config = { default: name, disks };
    for (const [diskName, disk] of built) Storage.disks.set(diskName, disk);
  }

  /** Whether `configure()` (or `app.useStorage()`) was called. */
  static get isConfigured(): boolean {
    return Storage.config !== undefined;
  }

  /** The name of the default disk. */
  static get defaultDisk(): string {
    return Storage.config?.default ?? "local";
  }

  /**
   * A disk by name, or the default disk. A disk replaced by
   * {@link Storage.fake} is returned as the fake.
   *
   * @throws StorageError when no disk has that name.
   */
  static disk(name?: string): Disk {
    const diskName = name ?? Storage.defaultDisk;
    const fake = Storage.fakes.get(diskName);
    if (fake) return fake;
    let disk = Storage.disks.get(diskName);
    if (!disk) {
      const config = (Storage.config?.disks ?? DEFAULT_DISKS)[diskName];
      if (!config) {
        const names = Object.keys(Storage.config?.disks ?? DEFAULT_DISKS);
        throw new StorageError(
          `There is no disk named "${diskName}". Configured disks: ${names.join(", ")}.`,
        );
      }
      disk = createDisk(diskName, config);
      Storage.disks.set(diskName, disk);
    }
    return disk;
  }

  /**
   * Replace a disk (the default one when no name is given) with an
   * in-memory {@link FakeDisk} and return it. Undo it with
   * {@link Storage.restore}.
   *
   * @example
   * const disk = Storage.fake('s3');
   * await service.uploadAvatar(user, file);
   * disk.assertExists(`avatars/${user.id}.png`);
   */
  static fake(name?: string): FakeDisk {
    const diskName = name ?? Storage.defaultDisk;
    const fake = new FakeDisk(diskName);
    Storage.fakes.set(diskName, fake);
    return fake;
  }

  /** Stop faking one disk, or every disk when no name is given. */
  static restore(name?: string): void {
    if (name === undefined) Storage.fakes.clear();
    else Storage.fakes.delete(name);
  }

  /** Close the disks' connections. Called when the app closes. */
  static async close(): Promise<void> {
    const disks = [...Storage.disks.values()];
    Storage.disks.clear();
    await Promise.all(
      disks.map((d) => (d as { close?: () => Promise<void> }).close?.()),
    );
  }

  /** Forget the configuration, the disks and the fakes. */
  static async reset(): Promise<void> {
    await Storage.close();
    Storage.config = undefined;
    Storage.fakes.clear();
  }

  /** A disk by name, or the default disk. Same as {@link Storage.disk}. */
  disk(name?: string): Disk {
    return Storage.disk(name);
  }
}

/** Build a disk from its settings. */
export function createDisk(name: string, config: DiskConfig): Disk {
  if (isDisk(config)) return config;
  switch (config.driver) {
    case "local":
      return new LocalDisk(name, config);
    case "s3":
      return new S3Disk(name, config);
    case "azure":
      return new AzureDisk(name, config);
    case "gcs":
      return new GcsDisk(name, config);
    default:
      throw new StorageError(
        `The "${name}" disk has an unknown driver "${(config as { driver?: string }).driver}". Use local, s3, azure or gcs, or pass a disk object.`,
      );
  }
}

function isDisk(config: DiskConfig): config is Disk {
  return typeof (config as Disk).put === "function";
}

/**
 * A disk that looks its target up on every call, so a `Storage.fake()` made
 * after a service was built still applies. What {@link InjectDisk} injects.
 */
export class DiskRef implements Disk {
  constructor(private readonly diskName?: string) {}

  private get target(): Disk {
    return Storage.disk(this.diskName);
  }

  get name(): string {
    return this.target.name;
  }

  get driver(): string {
    return this.target.driver;
  }

  put(path: string, data: DiskContent, options?: PutOptions): Promise<void> {
    return this.target.put(path, data, options);
  }
  get(path: string): Promise<Buffer> {
    return this.target.get(path);
  }
  getStream(path: string): Promise<Readable> {
    return this.target.getStream(path);
  }
  exists(path: string): Promise<boolean> {
    return this.target.exists(path);
  }
  delete(path: string): Promise<void> {
    return this.target.delete(path);
  }
  copy(from: string, to: string): Promise<void> {
    return this.target.copy(from, to);
  }
  move(from: string, to: string): Promise<void> {
    return this.target.move(from, to);
  }
  size(path: string): Promise<number> {
    return this.target.size(path);
  }
  lastModified(path: string): Promise<Date> {
    return this.target.lastModified(path);
  }
  list(dir?: string): Promise<string[]> {
    return this.target.list(dir);
  }
  url(path: string): string {
    return this.target.url(path);
  }
  temporaryUrl(path: string, expiresIn: number): Promise<string> {
    return this.target.temporaryUrl(path, expiresIn);
  }
}

/**
 * Inject a disk into a constructor parameter or property: the named one, or
 * the default disk.
 *
 * @example
 * @AppService
 * class AvatarService {
 *   constructor(@InjectDisk('s3') private readonly disk: Disk) {}
 * }
 */
export function InjectDisk(name?: string) {
  return createInjectDecorator(() => new DiskRef(name));
}
