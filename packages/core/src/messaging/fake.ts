/**
 * `Messaging.fake()`: record events, messages and jobs instead of sending
 * them, then assert on what the code under test did. No broker, no
 * listeners, no workers. Works with any test runner: a failed expectation
 * throws a `MessagingAssertionError`.
 */
import type { MessageEnvelope } from "./types";

type AnyClass = abstract new (...args: any[]) => any;

export type FakeRecord =
  | { kind: "message"; envelope: MessageEnvelope; delay?: number }
  | { kind: "event"; event: any; delay?: number }
  | {
      kind: "job";
      queue: string;
      instance: object;
      name: string;
      data: unknown;
      options: Record<string, unknown>;
    };

export class MessagingAssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MessagingAssertionError";
  }
}

const EVENT_TYPE = Symbol.for("megh:event:type");

function describe(target: AnyClass | string): string {
  return typeof target === "string" ? `"${target}"` : target.name;
}

/** The recorder `Messaging.fake()` returns. */
export class MessagingFake {
  private readonly records: FakeRecord[] = [];

  /** @internal Called by the bus, the dispatcher and queues while faked. */
  record(entry: FakeRecord): void {
    this.records.push(entry);
  }

  /** Everything recorded, in order. */
  all(): ReadonlyArray<FakeRecord> {
    return this.records;
  }

  /** Forget what was recorded. */
  clear(): void {
    this.records.length = 0;
  }

  // ── Events ───────────────────────────────────────────────────────────────

  /**
   * Events dispatched with `dispatch()`, of a class (or, for distributed
   * events, a wire type), optionally filtered.
   */
  dispatched<E = any>(
    event: AnyClass | string,
    where?: (event: E) => boolean,
  ): E[] {
    const events = this.records
      .filter(
        (r): r is Extract<FakeRecord, { kind: "event" }> => r.kind === "event",
      )
      .map((r) => r.event)
      .filter((e) =>
        typeof event === "string"
          ? (e?.constructor as any)?.[EVENT_TYPE] === event || e?.name === event
          : e instanceof event,
      );
    return where ? events.filter(where) : events;
  }

  /** Assert `event` was dispatched (`times` times, when given). */
  expectDispatched<E = any>(
    event: AnyClass | string,
    where?: ((event: E) => boolean) | number,
    times?: number,
  ): void {
    const predicate = typeof where === "function" ? where : undefined;
    const count = typeof where === "number" ? where : times;
    const found = this.dispatched<E>(event, predicate);
    if (count === undefined ? found.length === 0 : found.length !== count) {
      throw new MessagingAssertionError(
        count === undefined
          ? `Expected ${describe(event)} to be dispatched${predicate ? " matching the predicate" : ""}, but it wasn't. ${this.summary()}`
          : `Expected ${describe(event)} to be dispatched ${count} time(s), but it was dispatched ${found.length} time(s).`,
      );
    }
  }

  /** Assert `event` was not dispatched (matching `where`, when given). */
  expectNotDispatched<E = any>(
    event: AnyClass | string,
    where?: (event: E) => boolean,
  ): void {
    const found = this.dispatched<E>(event, where);
    if (found.length > 0) {
      throw new MessagingAssertionError(
        `Expected ${describe(event)} not to be dispatched, but it was dispatched ${found.length} time(s).`,
      );
    }
  }

  /** Assert no event was dispatched at all. */
  expectNothingDispatched(): void {
    const events = this.records.filter((r) => r.kind === "event");
    if (events.length > 0) {
      throw new MessagingAssertionError(
        `Expected no events, but ${events.length} were dispatched. ${this.summary()}`,
      );
    }
  }

  // ── Raw messages ─────────────────────────────────────────────────────────

  /** Messages sent with `Messaging.publish()` directly, of `type`. */
  published<T = any>(
    type: string,
    where?: (data: T, envelope: MessageEnvelope<T>) => boolean,
  ): MessageEnvelope<T>[] {
    return this.records
      .filter(
        (r): r is Extract<FakeRecord, { kind: "message" }> =>
          r.kind === "message" && r.envelope.type === type,
      )
      .map((r) => r.envelope as MessageEnvelope<T>)
      .filter((e) => !where || where(e.data, e));
  }

  /** Assert a message of `type` was published with `Messaging.publish()`. */
  expectPublished<T = any>(
    type: string,
    where?: (data: T, envelope: MessageEnvelope<T>) => boolean,
  ): void {
    if (this.published(type, where).length === 0) {
      throw new MessagingAssertionError(
        `Expected a "${type}" message to be published, but none was. ${this.summary()}`,
      );
    }
  }

  // ── Jobs ─────────────────────────────────────────────────────────────────

  /** Jobs added to a queue (by class or name), optionally of one job name. */
  queued<T = any>(
    queue: AnyClass | string,
    jobName?: string,
    where?: (data: T) => boolean,
  ): Array<{ name: string; data: T; options: Record<string, unknown> }> {
    return this.records
      .filter(
        (r): r is Extract<FakeRecord, { kind: "job" }> =>
          r.kind === "job" &&
          (typeof queue === "string"
            ? r.queue === queue
            : r.instance instanceof queue) &&
          (jobName === undefined || r.name === jobName),
      )
      .map((r) => ({ name: r.name, data: r.data as T, options: r.options }))
      .filter((j) => !where || where(j.data));
  }

  /** Assert a job was added to `queue` (named `jobName`, when given). */
  expectQueued<T = any>(
    queue: AnyClass | string,
    jobName?: string,
    where?: (data: T) => boolean,
  ): void {
    if (this.queued(queue, jobName, where).length === 0) {
      throw new MessagingAssertionError(
        `Expected a${jobName ? ` "${jobName}"` : ""} job on ${describe(queue)}, but none was queued. ${this.summary()}`,
      );
    }
  }

  /** Assert no job was added to any queue. */
  expectNothingQueued(): void {
    const jobs = this.records.filter((r) => r.kind === "job");
    if (jobs.length > 0) {
      throw new MessagingAssertionError(
        `Expected no jobs, but ${jobs.length} were queued. ${this.summary()}`,
      );
    }
  }

  private summary(): string {
    if (this.records.length === 0) return "Nothing was recorded.";
    const parts = this.records.map((r) =>
      r.kind === "event"
        ? `event ${r.event?.constructor?.name ?? "?"}`
        : r.kind === "job"
          ? `job ${r.queue}/${r.name}`
          : `message ${r.envelope.type}`,
    );
    return `Recorded: ${parts.join(", ")}.`;
  }
}
