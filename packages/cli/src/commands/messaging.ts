import { spawnSync } from "child_process";
import { CliError } from "../errors";
import { c } from "../utils/log";
import { requireProjectRoot } from "../utils/project";

const MARKER = "__MEGH_MESSAGING__";

/**
 * Runs in a child process: loads `.env` and @meghjs/core from the project,
 * connects messaging from MEGH_MESSAGING_TRANSPORT / MEGH_MESSAGING_URL, runs
 * the action, prints the result as JSON after MARKER and closes.
 */
const WORKER = `
const fs = require("fs");
const path = require("path");
const [root, action, args] = JSON.parse(process.argv[process.argv.length - 1]);
const send = (value) => console.log(${JSON.stringify(MARKER)} + JSON.stringify(value));
(async () => {
  let core;
  try {
    const env = path.join(root, ".env");
    if (fs.existsSync(env) && typeof process.loadEnvFile === "function") process.loadEnvFile(env);
    try { core = require(require.resolve("@meghjs/core", { paths: [root] })); }
    catch { throw new Error("@meghjs/core is not installed in this project."); }
    if (!core.Messaging || typeof core.Messaging.deadLetters !== "function") {
      throw new Error("This @meghjs/core version has no messaging; upgrade it.");
    }
    const bus = core.Messaging;
    bus.configure({});
    const transport = bus.transport.name;
    if (transport === "memory") {
      throw new Error("MEGH_MESSAGING_TRANSPORT is memory (or unset): dead letters live inside the app process, so there is nothing to inspect from here. Set MEGH_MESSAGING_TRANSPORT and MEGH_MESSAGING_URL.");
    }
    let result;
    if (action === "list") {
      result = await bus.deadLetters(args[0]);
    } else if (action === "retry" || action === "discard") {
      const [id, all] = args;
      const ids = all ? (await bus.deadLetters(100000)).map((d) => d.id) : [id];
      const done = [];
      const missing = [];
      for (const one of ids) {
        const ok = action === "retry" ? await bus.retryDeadLetter(one) : await bus.discardDeadLetter(one);
        (ok ? done : missing).push(one);
      }
      result = { done, missing };
    }
    send({ ok: true, transport, result });
  } catch (e) {
    send({ ok: false, error: (e && e.message) || String(e) });
  } finally {
    if (core && core.Messaging) await core.Messaging.close().catch(() => {});
    process.exit(0);
  }
})();
`;

type Action = "list" | "retry" | "discard";

export interface DeadLetterRow {
  id: string;
  group: string;
  envelope: { id: string; type: string; time: string; data: unknown };
  error: { message: string; stack?: string };
  attempts: number;
  failedAt: string;
}

function run(action: Action, args: unknown[], cwd?: string): { transport: string; result: any } {
  const root = requireProjectRoot(cwd ?? process.cwd());
  const result = spawnSync(process.execPath, ["-e", WORKER, JSON.stringify([root, action, args])], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NODE_ENV: process.env.NODE_ENV ?? "development" },
    maxBuffer: 64 * 1024 * 1024,
  });
  const lines = (result.stdout ?? "").split(/\r?\n/);
  const line = lines.find((l) => l.startsWith(MARKER));
  if (!line) {
    throw new CliError(`Could not reach messaging:\n${result.stderr || result.stdout || result.error?.message}`);
  }
  const out = JSON.parse(line.slice(MARKER.length));
  if (!out.ok) throw new CliError(out.error);
  return out;
}

function oneLine(value: unknown, max = 60): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const flat = (text ?? "").replace(/\s+/g, " ");
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A table of dead letters, newest last. */
export function formatDeadLetters(rows: DeadLetterRow[], transport: string): string {
  if (rows.length === 0) return `No failed messages on ${transport}.`;
  const out = [`${rows.length} failed message(s) on ${transport}:`, ""];
  for (const row of rows) {
    out.push(
      `${c.bold(row.id)}  ${row.envelope.type}  ${c.dim(`group ${row.group}, ${row.attempts} attempt(s), ${row.failedAt}`)}`,
      `  error: ${oneLine(row.error?.message, 100)}`,
      `  data:  ${oneLine(row.envelope.data, 100)}`,
      "",
    );
  }
  out.push(c.dim("Retry with `megh messaging:failed retry <id>` (or --all); drop with `discard`."));
  return out.join("\n");
}

export interface MessagingFailedOptions {
  cwd?: string;
  json?: boolean;
  limit?: number;
}

/** `megh messaging:failed`: list dead letters. */
export function messagingFailedList(opts: MessagingFailedOptions = {}): DeadLetterRow[] {
  const { transport, result } = run("list", [opts.limit ?? 100], opts.cwd);
  console.log(opts.json ? JSON.stringify(result, null, 2) : formatDeadLetters(result, transport));
  return result;
}

/** `megh messaging:failed retry|discard <id> | --all`. */
export function messagingFailedAct(
  action: "retry" | "discard",
  id: string | undefined,
  opts: { cwd?: string; all?: boolean } = {},
): { done: string[]; missing: string[] } {
  if (!id && !opts.all) {
    throw new CliError(`Give a dead letter ID, or --all. List them with: megh messaging:failed`);
  }
  const { result } = run(action, [id ?? null, opts.all === true], opts.cwd);
  const verb = action === "retry" ? "Retried" : "Discarded";
  if (result.done.length) console.log(c.green(`${verb} ${result.done.length} message(s).`));
  if (result.missing.length) console.log(c.yellow(`Not found: ${result.missing.join(", ")}`));
  if (!result.done.length && !result.missing.length) console.log("No failed messages.");
  return result;
}
