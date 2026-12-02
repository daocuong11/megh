import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDeadLetters, messagingFailedAct } from "../src/commands/messaging";
import { makeMessaging } from "../src/generators/make";

const NOW = new Date(2026, 10, 28, 9, 30, 5);

describe("make:messaging", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "megh-msg-"));
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "x" }));
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("writes a migration that creates and drops the messaging tables", () => {
    const file = makeMessaging({ cwd: tmp, now: NOW });
    expect(path.relative(tmp, file).split(path.sep).join("/")).toBe(
      "src/database/migrations/20261128093005_create_messaging_tables.ts",
    );
    const content = fs.readFileSync(file, "utf8");
    expect(content).toContain(
      'import { createMessagingTables, defineMigration, dropMessagingTables } from "@meghjs/core";',
    );
    expect(content).toContain("up: (schema) => createMessagingTables(schema),");
    expect(content).toContain("down: (schema) => dropMessagingTables(schema),");
  });

  it("refuses a second one unless forced", () => {
    makeMessaging({ cwd: tmp, now: NOW });
    expect(() => makeMessaging({ cwd: tmp, now: new Date(2026, 10, 29) })).toThrow(
      /already have a migration: src\/database\/migrations\/20261128093005_create_messaging_tables\.ts/,
    );
    expect(() => makeMessaging({ cwd: tmp, now: new Date(2026, 10, 29), force: true })).not.toThrow();
  });
});

describe("messaging:failed", () => {
  const row = {
    id: "1764320000000-0",
    group: "billing",
    envelope: {
      id: "e1",
      type: "order.placed",
      time: "2026-11-28T09:00:00.000Z",
      data: { orderId: 7, note: "a".repeat(200) },
    },
    error: { message: "card declined\n  at charge()" },
    attempts: 4,
    failedAt: "2026-11-28T09:00:05.000Z",
  };

  it("lists dead letters with their group, error and data", () => {
    const text = formatDeadLetters([row], "redis");
    expect(text).toContain("1 failed message(s) on redis:");
    expect(text).toContain("1764320000000-0");
    expect(text).toContain("order.placed");
    expect(text).toContain("group billing, 4 attempt(s)");
    expect(text).toContain("error: card declined at charge()");
    expect(text).toContain('data:  {"orderId":7,"note":"aaaa');
    expect(text).toContain("…"); // long data is cut
    expect(text).toContain("megh messaging:failed retry <id>");
  });

  it("says so when nothing failed", () => {
    expect(formatDeadLetters([], "rabbitmq")).toBe("No failed messages on rabbitmq.");
  });

  it("needs an ID or --all to retry or discard", () => {
    expect(() => messagingFailedAct("retry", undefined)).toThrow(/Give a dead letter ID, or --all/);
  });
});
