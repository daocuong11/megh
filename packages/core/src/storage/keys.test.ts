import { describe, expect, it } from "vitest";
import { StorageError } from "./errors";
import { dirPrefix, encodeKey, joinUrl, normalizeKey } from "./keys";

describe("normalizeKey", () => {
  it.each([
    ["a.txt", "a.txt"],
    ["/a.txt", "a.txt"],
    ["a//b/./c.txt", "a/b/c.txt"],
    ["a\\b\\c.txt", "a/b/c.txt"],
    ["./a/", "a"],
    ["a..b.txt", "a..b.txt"],
  ])("%j becomes %j", (input, want) => {
    expect(normalizeKey(input)).toBe(want);
  });

  it.each(["", "/", ".", "..", "../a", "a/../b", "a\\..\\b", "a\0b"])(
    "refuses %j",
    (input) => {
      expect(() => normalizeKey(input)).toThrow(StorageError);
    },
  );

  it("refuses a non-string", () => {
    expect(() => normalizeKey(42 as unknown as string)).toThrow(StorageError);
  });
});

describe("dirPrefix", () => {
  it("joins the root and a folder, ending in /", () => {
    expect(dirPrefix("", undefined)).toBe("");
    expect(dirPrefix("", "a/b/")).toBe("a/b/");
    expect(dirPrefix("root", undefined)).toBe("root/");
    expect(dirPrefix("root", "/a")).toBe("root/a/");
  });
});

describe("URLs", () => {
  it("encodes each segment and keeps the slashes", () => {
    expect(encodeKey("a b/c?d#e.png")).toBe("a%20b/c%3Fd%23e.png");
    expect(joinUrl("https://cdn.example.com/", "x/y z.png")).toBe(
      "https://cdn.example.com/x/y%20z.png",
    );
  });
});
