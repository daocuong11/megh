import type {
  AgentMessage,
  AgentRunError,
  AgentRunRecord,
  AgentRunStatus,
  AgentStep,
  TokenUsage,
} from "./types";

type ToolStep = Extract<AgentStep, { type: "tool" }>;

/** A tool call a run made, as {@link AgentRun.toolCalls} lists it. */
export interface AgentRunToolCall {
  tool: string;
  args: unknown;
  status: ToolStep["status"];
  /** HTTP status of the tool's route. */
  httpStatus?: number;
  /** What was sent back to the model. */
  content?: string;
}

/**
 * A run, as `agents.start()` and `agents.get()` return it. In the process
 * that runs it, it follows the run as it advances; elsewhere call
 * `refresh()` or `agents.get(id)` for the latest state.
 */
export class AgentRun {
  /** @internal */
  constructor(
    private record: AgentRunRecord,
    private readonly load: (id: string) => Promise<AgentRunRecord | undefined>,
  ) {}

  get id(): string {
    return this.record.id;
  }
  /** The agent's name. */
  get agent(): string {
    return this.record.agent;
  }
  get status(): AgentRunStatus {
    return this.record.status;
  }
  get input(): unknown {
    return this.record.input;
  }
  /** The final answer, once the run succeeded. */
  get output(): string | undefined {
    return this.record.output;
  }
  /** Why the run failed: `reason` is a limit's name, `approval`, `interrupted`, `agent` or `error`. */
  get error(): AgentRunError | undefined {
    return this.record.error;
  }
  get usage(): TokenUsage {
    return { ...this.record.usage };
  }
  get steps(): readonly AgentStep[] {
    return this.record.steps;
  }
  get messages(): readonly AgentMessage[] {
    return this.record.messages;
  }
  /** The tool calls made so far, in order. */
  get toolCalls(): AgentRunToolCall[] {
    return this.record.steps
      .filter((s): s is ToolStep => s.type === "tool")
      .map((s) => ({ tool: s.tool, args: s.args, status: s.status, httpStatus: s.httpStatus, content: s.content }));
  }
  get createdAt(): Date {
    return new Date(this.record.createdAt);
  }
  get finishedAt(): Date | undefined {
    return this.record.finishedAt === undefined ? undefined : new Date(this.record.finishedAt);
  }

  /** Reload the run from the store. */
  async refresh(): Promise<this> {
    const latest = await this.load(this.id);
    if (latest) this.record = latest;
    return this;
  }

  /** @internal The runner saved a newer state in this process. */
  _update(record: AgentRunRecord): void {
    this.record = record;
  }

  /** Throw unless the run has this status. */
  assertStatus(status: AgentRunStatus): void {
    if (this.status === status) return;
    const why = this.error ? ` (${this.error.reason}: ${this.error.message})` : "";
    throw new Error(`Expected agent run ${this.id} to be ${status}, but it is ${this.status}${why}.`);
  }

  /** Throw unless the run called `tool`, with arguments that pass `check` when given. */
  assertToolCalled(tool: string, check?: (args: any) => boolean): void {
    const calls = this.toolCalls.filter((c) => c.tool === tool);
    if (calls.length === 0) {
      const made = this.toolCalls.map((c) => c.tool);
      throw new Error(
        `Expected agent run ${this.id} to call "${tool}", but it ${made.length ? `called ${made.join(", ")}` : "called no tools"}.`,
      );
    }
    if (check && !calls.some((c) => check(c.args))) {
      throw new Error(
        `Agent run ${this.id} called "${tool}", but never with matching arguments. It was called with: ${calls
          .map((c) => JSON.stringify(c.args))
          .join("; ")}.`,
      );
    }
  }

  /** Throw if the run called `tool`. */
  assertToolNotCalled(tool: string): void {
    if (this.toolCalls.some((c) => c.tool === tool)) {
      throw new Error(`Expected agent run ${this.id} not to call "${tool}", but it did.`);
    }
  }

  /** The run without its user, safe to send in a response. */
  toJSON(): Omit<AgentRunRecord, "user" | "cancelledBy"> {
    const out: Partial<AgentRunRecord> = { ...this.record };
    delete out.user;
    delete out.cancelledBy;
    return out as Omit<AgentRunRecord, "user" | "cancelledBy">;
  }
}
