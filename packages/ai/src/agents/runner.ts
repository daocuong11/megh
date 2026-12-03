import { randomUUID } from "node:crypto";
import { MeghQueue, requestContext, type ContainerApi, type Job } from "@meghjs/core";
import type { ToolSet, ToolResult } from "../toolset";
import { getAgentDefinition, type AgentClass, type AgentDefinition } from "./agent";
import { AnthropicModel } from "./anthropic";
import { AgentModel } from "./model";
import { OpenAIModel } from "./openai";
import { AgentRun } from "./run";
import { MemoryAgentRunStore, type AgentRunListOptions, type AgentRunPatch, type AgentRunStore } from "./store";
import type {
  AgentModelAdapter,
  AgentRunError,
  AgentRunRecord,
  AgentRunStatus,
  AgentStep,
  AgentToolCall,
} from "./types";

/** Settings from `app.useAgents(agents, options)`. */
export interface AgentsOptions {
  /** Where runs are saved: `'memory'` (the default) or your own store. */
  store?: "memory" | AgentRunStore;
  /**
   * Run steps in this process. Default `true`. Set `false` in a process that
   * only starts runs, while workers elsewhere run them.
   */
  worker?: boolean;
  /** Model adapters by provider name, used instead of (or besides) the built-in ones. */
  models?: Record<string, AgentModelAdapter>;
}

export interface AgentStartOptions {
  /**
   * The user the run acts for: every tool call runs as this user, through
   * the route's `@Authorized`. Defaults to the current request's user.
   */
  user?: unknown;
  /** A model for this run only, e.g. a fake in a test. */
  model?: AgentModelAdapter;
}

/** @internal What the runner needs from the app. */
export interface AgentRunnerDeps {
  tools: ToolSet;
  container: ContainerApi;
  logger: {
    info(obj: object, msg: string): void;
    warn(obj: object | string, msg?: string): void;
    error(obj: object, msg: string): void;
  };
}

type StepJob = { runId: string };
type ToolStep = Extract<AgentStep, { type: "tool" }>;

const FINISHED = new Set<AgentRunStatus>(["succeeded", "failed", "cancelled", "expired"]);
const BUILT_IN = new Set(["anthropic", "openai"]);
const DEFAULT_MAX_TOKENS = 16_000;

class AgentStepQueue extends MeghQueue<StepJob> {
  constructor(
    name: string,
    private readonly run: (job: Job<StepJob>) => Promise<void>,
  ) {
    super(name);
  }

  handler(job: Job<StepJob>): Promise<void> {
    return this.run(job);
  }
}

/**
 * Starts and follows agent runs. Inject it anywhere:
 * `constructor(private readonly agents: AgentRunner) {}`.
 *
 * Each step of a run is one queue job: one model call, then the tool calls
 * it asked for. The run is saved after every step, so a retried job picks up
 * where the last one stopped.
 */
export class AgentRunner {
  private store?: AgentRunStore;
  private readonly byClass = new Map<Function, AgentDefinition>();
  private readonly byName = new Map<string, AgentDefinition>();
  private readonly queues = new Map<string, AgentStepQueue>();
  private models: Record<string, AgentModelAdapter> = {};
  private readonly adapters = new Map<string, AgentModelAdapter>();
  private readonly overrides = new Map<string, AgentModelAdapter>();
  private readonly handles = new Map<string, Set<WeakRef<AgentRun>>>();

  /** @internal */
  constructor(private readonly deps: AgentRunnerDeps) {}

  /** @internal Called by `app.useAgents()`. */
  configure(agents: AgentClass[], options: AgentsOptions = {}): void {
    if (this.store) throw new Error("[Megh] app.useAgents() can only be called once. Pass every agent in one call.");
    this.models = { ...options.models };
    const defs: AgentDefinition[] = [];
    for (const target of agents) {
      const def = getAgentDefinition(target);
      if (!def) throw new Error(`[Megh] ${target?.name ?? String(target)} isn't an agent: decorate it with @Agent({ ... }).`);
      const other = this.byName.get(def.name);
      if (other && other.target !== target) {
        throw new Error(
          `[Megh] Two agents are named "${def.name}" (${other.target.name} and ${target.name}). Give one a name with @Agent({ name }).`,
        );
      }
      if (!BUILT_IN.has(def.model.provider) && !this.models[def.model.provider]) {
        throw new Error(
          `[Megh] ${target.name} uses model provider "${def.model.provider}". Use "anthropic" or "openai", or pass an adapter: app.useAgents([...], { models: { "${def.model.provider}": adapter } }).`,
        );
      }
      this.byClass.set(target, def);
      this.byName.set(def.name, def);
      defs.push(def);
    }

    const store = options.store ?? "memory";
    this.store = store === "memory" ? new MemoryAgentRunStore() : store;

    for (const name of new Set(defs.map((d) => d.queue))) {
      const queue = new AgentStepQueue(name, (job) => this.process(job));
      if (options.worker !== false) queue.startWorker();
      if (store === "memory" && queue.transport !== "memory") {
        this.deps.logger.warn(
          `Agent runs are kept in memory, but queue "${name}" runs on ${queue.transport}. ` +
            "Workers in other processes can't see these runs: pass your own store to app.useAgents().",
        );
      }
      this.queues.set(name, queue);
    }
  }

  /** @internal */
  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }

  /**
   * Start a run. It is saved before its first step is queued, and this
   * returns straight away; the steps run on the agent's queue.
   */
  async start<Input>(agent: AgentClass<Input>, input: Input, options: AgentStartOptions = {}): Promise<AgentRun> {
    const store = this.requireStore();
    const def = this.byClass.get(agent);
    if (!def) {
      throw new Error(`[Megh] ${agent?.name} isn't registered. Add it to app.useAgents([${agent?.name}]).`);
    }
    const instance = this.deps.container.get(def.target as any) as { prompt?(input: Input): string | Promise<string> };
    const prompt =
      typeof instance.prompt === "function"
        ? await instance.prompt(input)
        : typeof input === "string"
          ? input
          : JSON.stringify(input ?? null);

    const now = Date.now();
    const record: AgentRunRecord = {
      id: randomUUID(),
      agent: def.name,
      status: "queued",
      input,
      user: "user" in options ? options.user : requestContext.user,
      messages: [{ role: "user", content: String(prompt) }],
      steps: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      modelCalls: 0,
      toolCalls: 0,
      createdAt: now,
      updatedAt: now,
    };
    await store.create(record);
    if (options.model) this.overrides.set(record.id, options.model);
    const run = this.track(new AgentRun(copyRecord(record), (id) => store.get(id)));
    await this.enqueue(record.id, def);
    return run;
  }

  /** A run by ID, or `undefined`. */
  async get(runId: string): Promise<AgentRun | undefined> {
    const store = this.requireStore();
    const record = await store.get(runId);
    return record && this.track(new AgentRun(record, (id) => store.get(id)));
  }

  /** Recent runs, newest first. */
  async list(options?: AgentRunListOptions): Promise<AgentRun[]> {
    const store = this.requireStore();
    const records = await store.list(options);
    return records.map((r) => new AgentRun(r, (id) => store.get(id)));
  }

  /**
   * Cancel a run. The step that is running finishes its current call, and
   * nothing more runs. A finished run is returned as it is.
   */
  async cancel(runId: string, options: { user?: unknown } = {}): Promise<AgentRun | undefined> {
    const store = this.requireStore();
    const record = await store.get(runId);
    if (!record) return undefined;
    if (!FINISHED.has(record.status)) {
      const patch: AgentRunPatch = {
        status: "cancelled",
        finishedAt: Date.now(),
        cancelledBy: "user" in options ? options.user : requestContext.user,
      };
      await store.update(runId, patch);
      this.overrides.delete(runId);
      Object.assign(record, patch);
      this.publish(record);
      this.deps.logger.info({ agent: record.agent, runId }, `agent run ${runId} cancelled`);
    }
    return this.get(runId);
  }

  // ── Running ──────────────────────────────────────────────────────────────

  private async process(job: Job<StepJob>): Promise<void> {
    const store = this.requireStore();
    const run = await store.get(job.data.runId);
    if (!run || FINISHED.has(run.status)) return;
    const def = this.byName.get(run.agent);
    if (!def) {
      await this.finish(run, "failed", {
        reason: "agent",
        message: `No agent named "${run.agent}" is registered in this process (app.useAgents).`,
      });
      return;
    }
    try {
      await this.advance(run, def);
    } catch (err) {
      // The queue retries the job; the run continues from its saved state.
      if (job.attemptsMade < (Number(job.opts.attempts) || 1)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      this.deps.logger.error({ err, agent: run.agent, runId: run.id }, `agent run ${run.id} failed`);
      const latest = await store.get(run.id);
      if (latest && !FINISHED.has(latest.status)) await this.finish(latest, "failed", { reason: "error", message });
    }
  }

  /** One step: a model call (unless tool calls from the last one are pending), then its tool calls. */
  private async advance(run: AgentRunRecord, def: AgentDefinition): Promise<void> {
    const store = this.requireStore();
    if (run.status === "queued") {
      run.status = "running";
      run.startedAt = Date.now();
      await this.save(run, { status: "running", startedAt: run.startedAt });
    }
    const limits = def.limits;
    const deadline = (run.startedAt ?? run.createdAt) + limits.duration;
    const tools = this.deps.tools.filter(def.tools ?? { names: [] });

    let pending = pendingToolCalls(run);
    if (pending.length === 0) {
      if (Date.now() >= deadline) return this.limit(run, "duration", def);
      if (run.modelCalls >= limits.steps) return this.limit(run, "steps", def);
      if (totalTokens(run) >= limits.tokens) return this.limit(run, "tokens", def);

      const model = this.modelFor(run.id, def);
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(new Error("The run reached its duration limit.")), deadline - Date.now());
      const startedAt = Date.now();
      let res;
      try {
        res = await model.generate({
          model: def.model.id,
          system: def.system,
          messages: run.messages,
          tools: tools.list().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
          maxTokens: def.model.maxTokens ?? DEFAULT_MAX_TOKENS,
          signal: abort.signal,
        });
      } catch (err) {
        if (abort.signal.aborted || Date.now() >= deadline) return this.limit(run, "duration", def);
        throw err;
      } finally {
        clearTimeout(timer);
      }
      if (await this.stopped(run.id)) return;

      const finishedAt = Date.now();
      const step: AgentStep = {
        index: run.steps.length,
        type: "model",
        status: "succeeded",
        startedAt,
        finishedAt,
        durationMs: finishedAt - startedAt,
        usage: { ...res.usage },
        text: res.text,
        toolCalls: res.toolCalls.map((c) => ({ id: c.id, name: c.name })),
        ...(res.stopReason !== undefined && { stopReason: res.stopReason }),
      };
      run.steps.push(step);
      run.messages.push({
        role: "assistant",
        text: res.text,
        ...(res.toolCalls.length > 0 && { toolCalls: res.toolCalls }),
        ...(res.raw && { raw: res.raw }),
      });
      run.usage = {
        inputTokens: run.usage.inputTokens + res.usage.inputTokens,
        outputTokens: run.usage.outputTokens + res.usage.outputTokens,
      };
      run.modelCalls++;
      await store.saveStep(run.id, step);
      await this.save(run, { messages: run.messages, usage: run.usage, modelCalls: run.modelCalls });

      if (totalTokens(run) > limits.tokens) return this.limit(run, "tokens", def);
      if (res.toolCalls.length === 0) return this.finish(run, "succeeded", undefined, res.text);
      pending = res.toolCalls;
    }

    for (const call of pending) {
      if (await this.stopped(run.id)) return;
      if (Date.now() >= deadline) return this.limit(run, "duration", def);

      const earlier = run.steps.find((s): s is ToolStep => s.type === "tool" && s.toolCallId === call.id);
      if (earlier && earlier.status !== "started") {
        // It ran and was saved, but the worker died before its result was: reuse it.
        run.messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: earlier.content ?? "",
          isError: earlier.status === "failed",
        });
        await this.save(run, { messages: run.messages });
        continue;
      }
      const previous = earlier;
      const tool = tools.get(call.name);
      if (previous && tool && !tool.readOnly) {
        // A worker died while this call ran. It may have had its effect, so it isn't run again.
        return this.finish(run, "failed", {
          reason: "interrupted",
          message: `The run stopped while "${call.name}" was running, so it may already have run. It was not run again.`,
        });
      }
      if (tool?.confirm) {
        return this.finish(run, "failed", {
          reason: "approval",
          message: `approval needed: "${call.name}" has confirm: true, and agent runs can't ask a person for approval yet. It did not run.`,
        });
      }
      if (!previous && run.toolCalls >= limits.toolCalls) return this.limit(run, "toolCalls", def);

      const step: ToolStep = {
        index: previous?.index ?? run.steps.length,
        type: "tool",
        status: "started",
        startedAt: Date.now(),
        toolCallId: call.id,
        tool: call.name,
        args: call.args,
      };
      if (previous) run.steps[run.steps.indexOf(previous)] = step;
      else {
        run.steps.push(step);
        run.toolCalls++;
      }
      await store.saveStep(run.id, step);
      await this.save(run, { toolCalls: run.toolCalls });

      const result = await this.callTool(tools, call, run, step.index);
      const finishedAt = Date.now();
      Object.assign(step, {
        status: result.ok ? "succeeded" : "failed",
        finishedAt,
        durationMs: finishedAt - step.startedAt,
        httpStatus: result.status,
        content: result.content,
      });
      run.messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: result.content, isError: !result.ok });
      await store.saveStep(run.id, step);
      await this.save(run, { messages: run.messages });
    }

    if (await this.stopped(run.id)) return;
    await this.enqueue(run.id, def);
  }

  private callTool(tools: ToolSet, call: AgentToolCall, run: AgentRunRecord, index: number): Promise<ToolResult> {
    if (call.invalidArguments !== undefined) {
      return Promise.resolve({ ok: false, status: 0, content: "Error: the arguments are not valid JSON." });
    }
    return tools.call(call.name, call.args, {
      user: run.user,
      headers: { "idempotency-key": `${run.id}:${index}` },
    });
  }

  private modelFor(runId: string, def: AgentDefinition): AgentModelAdapter {
    const override = this.overrides.get(runId) ?? AgentModel.faked;
    if (override) return override;
    const { provider, baseURL, apiKey } = def.model;
    if (this.models[provider]) return this.models[provider];
    const key = JSON.stringify([provider, baseURL ?? null, apiKey ?? null]);
    let adapter = this.adapters.get(key);
    if (!adapter) {
      adapter = provider === "openai" ? new OpenAIModel({ baseURL, apiKey }) : new AnthropicModel({ baseURL, apiKey });
      this.adapters.set(key, adapter);
    }
    return adapter;
  }

  private async enqueue(runId: string, def: AgentDefinition): Promise<void> {
    const queue = this.queues.get(def.queue)!;
    await queue.add(
      "step",
      { runId },
      {
        attempts: def.attempts,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
  }

  /** The run was cancelled or finished elsewhere since this step began. */
  private async stopped(runId: string): Promise<boolean> {
    const latest = await this.requireStore().get(runId);
    if (!latest || FINISHED.has(latest.status)) {
      if (latest) this.publish(latest);
      this.overrides.delete(runId);
      return true;
    }
    return false;
  }

  private limit(run: AgentRunRecord, name: keyof AgentDefinition["limits"], def: AgentDefinition): Promise<void> {
    const value = name === "duration" ? `${def.limits.duration} ms` : String(def.limits[name]);
    return this.finish(run, "failed", { reason: name, message: `The run reached its ${name} limit (${value}).` });
  }

  private async finish(
    run: AgentRunRecord,
    status: "succeeded" | "failed",
    error?: AgentRunError,
    output?: string,
  ): Promise<void> {
    if (await this.stopped(run.id)) return;
    const patch: AgentRunPatch = { status, finishedAt: Date.now() };
    if (error) patch.error = error;
    if (output !== undefined) patch.output = output;
    Object.assign(run, patch);
    await this.save(run, patch);
    this.overrides.delete(run.id);
    this.deps.logger.info(
      {
        agent: run.agent,
        runId: run.id,
        status,
        ...(error && { reason: error.reason }),
        modelCalls: run.modelCalls,
        toolCalls: run.toolCalls,
        tokens: totalTokens(run),
      },
      `agent run ${run.id} ${status}`,
    );
  }

  private async save(run: AgentRunRecord, patch: AgentRunPatch): Promise<void> {
    await this.requireStore().update(run.id, patch);
    run.updatedAt = Date.now();
    this.publish(run);
  }

  // ── Handles ──────────────────────────────────────────────────────────────

  private track(run: AgentRun): AgentRun {
    if (FINISHED.has(run.status)) return run;
    let set = this.handles.get(run.id);
    if (!set) this.handles.set(run.id, (set = new Set()));
    set.add(new WeakRef(run));
    return run;
  }

  /** Show the newest state to the handles held in this process. */
  private publish(record: AgentRunRecord): void {
    const set = this.handles.get(record.id);
    if (!set) return;
    for (const ref of set) {
      const run = ref.deref();
      if (run) run._update(copyRecord(record));
      else set.delete(ref);
    }
    if (FINISHED.has(record.status) || set.size === 0) this.handles.delete(record.id);
  }

  private requireStore(): AgentRunStore {
    if (!this.store) throw new Error("[Megh] Register your agents first: app.useAgents([...]).");
    return this.store;
  }
}

/** Tool calls of the last model answer that have no result yet. */
function pendingToolCalls(run: AgentRunRecord): AgentToolCall[] {
  const last = [...run.messages].reverse().find((m) => m.role === "assistant");
  if (!last || last.role !== "assistant" || !last.toolCalls?.length) return [];
  const done = new Set(run.messages.filter((m) => m.role === "tool").map((m) => (m as { toolCallId: string }).toolCallId));
  return last.toolCalls.filter((c) => !done.has(c.id));
}

function totalTokens(run: AgentRunRecord): number {
  return run.usage.inputTokens + run.usage.outputTokens;
}

function copyRecord(run: AgentRunRecord): AgentRunRecord {
  return {
    ...run,
    messages: [...run.messages],
    steps: run.steps.map((s) => ({ ...s })),
    usage: { ...run.usage },
    ...(run.error && { error: { ...run.error } }),
  };
}
