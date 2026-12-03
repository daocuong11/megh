import { describe, expect, it, vi } from "vitest";
import * as sdk from "@azure/storage-blob";
import { AzureDisk, type AzureSdk } from "./azure-disk";
import { diskContract } from "../../../tests/storage/disk-contract";
import { MemoryContainerClient } from "../../../tests/storage/mock-sdks";

function azureDisk(
  config: Partial<ConstructorParameters<typeof AzureDisk>[1]> = {},
  sdkModule: AzureSdk = sdk as unknown as AzureSdk,
) {
  const client = new MemoryContainerClient();
  const disk = new AzureDisk(
    "azure",
    { container: "test-container", client, ...config },
    sdkModule,
  );
  return { disk, client };
}

diskContract("azure (mocked client)", () => ({ disk: azureDisk().disk }));
diskContract("azure with a root folder (mocked client)", () => ({
  disk: azureDisk({ root: "tenants/42" }).disk,
}));

describe("AzureDisk", () => {
  it("needs a container and credentials", () => {
    expect(() => new AzureDisk("azure", { container: "" })).toThrow(
      /needs a container/,
    );
    expect(() => new AzureDisk("azure", { container: "c" })).toThrow(
      /needs a connectionString, or accountName with accountKey or credential/,
    );
    expect(
      () => new AzureDisk("azure", { container: "c", accountName: "a" }),
    ).toThrow(/needs a connectionString/);
  });

  it("sets the content type and stores keys under the root", async () => {
    const { disk, client } = azureDisk({ root: "r" });
    await disk.put("photo.jpg", "x");
    expect(client.blobs.get("r/photo.jpg")?.contentType).toBe("image/jpeg");
    expect(await disk.list()).toEqual(["photo.jpg"]);
  });

  it("uses the blob URL, or the url setting", () => {
    expect(azureDisk().disk.url("a b.png")).toBe(
      "https://acct.blob.core.windows.net/test-container/a%20b.png",
    );
    expect(
      azureDisk({ url: "https://cdn.example.com" }).disk.url("a.png"),
    ).toBe("https://cdn.example.com/a.png");
  });

  it("signs a read-only SAS URL that expires", async () => {
    const { disk } = azureDisk();
    const before = Date.now();
    const url = new URL(await disk.temporaryUrl("a.png", 900));
    expect(url.searchParams.get("sp")).toBe("r");
    const expires = Date.parse(url.searchParams.get("se")!);
    expect(expires).toBeGreaterThanOrEqual(before + 899_000);
  });

  it("builds the client from a connection string", () => {
    const getContainerClient = vi.fn(() => new MemoryContainerClient("media"));
    const fromConnectionString = vi.fn(() => ({
      getContainerClient,
      getUserDelegationKey: vi.fn(),
    }));
    const fake = {
      ...sdk,
      BlobServiceClient: { fromConnectionString },
    } as unknown as AzureSdk;
    const disk = new AzureDisk(
      "azure",
      { container: "media", connectionString: "UseDevelopmentStorage=true" },
      fake,
    );
    expect(disk.client).toBeInstanceOf(MemoryContainerClient);
    expect(fromConnectionString).toHaveBeenCalledWith(
      "UseDevelopmentStorage=true",
    );
    expect(getContainerClient).toHaveBeenCalledWith("media");
  });

  it("builds the client from an account name and key", () => {
    const made: { url: string; credential: unknown }[] = [];
    class BlobServiceClient {
      constructor(url: string, credential: unknown) {
        made.push({ url, credential });
      }
      getContainerClient() {
        return new MemoryContainerClient();
      }
    }
    const fake = { ...sdk, BlobServiceClient } as unknown as AzureSdk;
    void new AzureDisk(
      "azure",
      {
        container: "c",
        accountName: "acct",
        accountKey: Buffer.from("k").toString("base64"),
      },
      fake,
    ).client;
    expect(made[0].url).toBe("https://acct.blob.core.windows.net");
    expect(made[0].credential).toBeInstanceOf(sdk.StorageSharedKeyCredential);
  });

  it("signs with a user delegation key when given a token credential", async () => {
    const container = new MemoryContainerClient("c");
    const getUserDelegationKey = vi.fn(async () => ({ value: "key" }));
    const generateBlobSASQueryParameters = vi.fn(() => ({
      toString: () => "sv=x&sig=delegated",
    }));
    class BlobServiceClient {
      getContainerClient() {
        return container;
      }
      getUserDelegationKey = getUserDelegationKey;
    }
    const fake = {
      ...sdk,
      BlobServiceClient,
      generateBlobSASQueryParameters,
    } as unknown as AzureSdk;
    const disk = new AzureDisk(
      "azure",
      {
        container: "c",
        accountName: "acct",
        credential: { getToken: vi.fn() },
      },
      fake,
    );
    const url = await disk.temporaryUrl("dir/a.png", 60);
    expect(url).toBe(
      "https://acct.blob.core.windows.net/c/dir/a.png?sv=x&sig=delegated",
    );
    const [values, key, account] = generateBlobSASQueryParameters.mock
      .calls[0] as unknown as [Record<string, unknown>, unknown, string];
    expect(values.blobName).toBe("dir/a.png");
    expect(values.containerName).toBe("c");
    expect(String(values.permissions)).toBe("r");
    expect(key).toEqual({ value: "key" });
    expect(account).toBe("acct");
  });

  it("passes other errors through", async () => {
    const { disk, client } = azureDisk();
    const blob = client.getBlockBlobClient("a.txt");
    blob.downloadToBuffer = async () => {
      throw Object.assign(new Error("AuthorizationFailure"), {
        statusCode: 403,
      });
    };
    vi.spyOn(client, "getBlockBlobClient").mockReturnValue(blob);
    await expect(disk.get("a.txt")).rejects.toThrow("AuthorizationFailure");
  });
});
