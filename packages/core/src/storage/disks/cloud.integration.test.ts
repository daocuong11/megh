/**
 * The disk contract against real services. Skipped unless their variables
 * are set:
 *
 *   docker run -d --name megh-minio -p 9000:9000 minio/minio server /data
 *   docker run -d --name megh-azurite -p 10000:10000 \
 *     mcr.microsoft.com/azure-storage/azurite azurite-blob --blobHost 0.0.0.0
 *
 *   MEGH_TEST_S3_ENDPOINT=http://localhost:9000
 *   MEGH_TEST_S3_KEY=minioadmin MEGH_TEST_S3_SECRET=minioadmin (the defaults)
 *   MEGH_TEST_AZURE_CONNECTION_STRING=UseDevelopmentStorage=true
 */
import { describe, expect, it } from "vitest";
import { randomUUID } from "crypto";
import { S3Disk } from "./s3-disk";
import { AzureDisk } from "./azure-disk";
import { diskContract } from "../../../tests/storage/disk-contract";

const s3Endpoint = process.env.MEGH_TEST_S3_ENDPOINT;
const azureConnection = process.env.MEGH_TEST_AZURE_CONNECTION_STRING;
const BUCKET = process.env.MEGH_TEST_S3_BUCKET ?? "megh-test";
const CONTAINER = process.env.MEGH_TEST_AZURE_CONTAINER ?? "megh-test";

function minioDisk(root: string): S3Disk {
  return new S3Disk("minio", {
    bucket: BUCKET,
    region: process.env.MEGH_TEST_S3_REGION ?? "us-east-1",
    endpoint: s3Endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.MEGH_TEST_S3_KEY ?? "minioadmin",
      secretAccessKey: process.env.MEGH_TEST_S3_SECRET ?? "minioadmin",
    },
    root,
  });
}

let bucketReady: Promise<void> | undefined;
function ensureBucket(disk: S3Disk): Promise<void> {
  return (bucketReady ??= (async () => {
    const { CreateBucketCommand } = await import("@aws-sdk/client-s3");
    try {
      await disk.client.send(new CreateBucketCommand({ Bucket: BUCKET }));
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (
        name !== "BucketAlreadyOwnedByYou" &&
        name !== "BucketAlreadyExists"
      ) {
        throw err;
      }
    }
  })());
}

async function clear(disk: S3Disk | AzureDisk): Promise<void> {
  for (const key of await disk.list()) await disk.delete(key);
}

describe.skipIf(!s3Endpoint)("S3 against MinIO", () => {
  diskContract("s3 (MinIO)", async () => {
    const disk = minioDisk(`run-${randomUUID()}`);
    await ensureBucket(disk);
    return {
      disk,
      cleanup: async () => {
        await clear(disk);
        await disk.close();
      },
    };
  });

  it("serves a presigned URL, and uploads a stream in parts", async () => {
    const disk = minioDisk(`run-${randomUUID()}`);
    await ensureBucket(disk);
    try {
      await disk.put("hello.txt", "hello from megh");
      const res = await fetch(await disk.temporaryUrl("hello.txt", 60));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("hello from megh");

      const { Readable } = await import("stream");
      const mib = Buffer.alloc(1024 * 1024, 7);
      await disk.put(
        "big.bin",
        Readable.from(Array.from({ length: 9 }, () => mib)),
      );
      expect(await disk.size("big.bin")).toBe(9 * 1024 * 1024);
    } finally {
      await clear(disk);
      await disk.close();
    }
  });
});

describe.skipIf(!azureConnection)("Azure against Azurite", () => {
  let containerReady: Promise<unknown> | undefined;
  const make = (root: string) => {
    const disk = new AzureDisk("azurite", {
      container: CONTAINER,
      connectionString: azureConnection,
      root,
    });
    containerReady ??= (
      disk.client as unknown as { createIfNotExists(): Promise<unknown> }
    ).createIfNotExists();
    return disk;
  };

  diskContract("azure (Azurite)", async () => {
    const disk = make(`run-${randomUUID()}`);
    await containerReady;
    return { disk, cleanup: () => clear(disk) };
  });

  it("serves a SAS URL", async () => {
    const disk = make(`run-${randomUUID()}`);
    await containerReady;
    try {
      await disk.put("hello.txt", "hello from megh");
      const res = await fetch(await disk.temporaryUrl("hello.txt", 60));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("hello from megh");
    } finally {
      await clear(disk);
    }
  });
});
