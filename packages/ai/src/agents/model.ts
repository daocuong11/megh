import { AnthropicModel, type AnthropicModelOptions } from "./anthropic";
import { OpenAIModel, type OpenAIModelOptions } from "./openai";
import type { AgentModelAdapter, ModelRequest, ModelResponse, TokenUsage } from "./types";

/** One scripted answer of {@link AgentModel.fake}. */
export interface FakeModelResponse {
  text?: string;
  /** Tool calls to make. IDs are generated when left out. */
  toolCalls?: { name: string; args?: unknown; id?: string }[];
  usage?: Partial<TokenUsage>;
  /** Wait this long before answering (the run's duration limit still aborts it). */
  delay?: number;
  /** Throw this instead of answering, like a provider error or a crash. */
  error?: Error | string;
}

export type FakeModelStep = FakeModelResponse | ((request: ModelRequest) => FakeModelResponse);

let current: FakeAgentModel | undefined;

/**
 * Model adapters for agents, and a fake for tests.
 *
 *   AgentModel.anthropic({ apiKey })             // @anthropic-ai/sdk
 *   AgentModel.openai({ baseURL: 'http://localhost:11434/v1' })  // openai
 *   const model = AgentModel.fake([{ text: 'Done.' }]);
 */
export abstract class AgentModel implements AgentModelAdapter {
  abstract readonly provider: string;
  abstract generate(request: ModelRequest): Promise<ModelResponse>;

  /** The Anthropic Messages API. Needs `@anthropic-ai/sdk`. */
  static anthropic(options?: AnthropicModelOptions): AgentModelAdapter {
    return new AnthropicModel(options);
  }

  /** OpenAI Chat Completions, or an OpenAI-compatible server with `baseURL`. Needs `openai`. */
  static openai(options?: OpenAIModelOptions): AgentModelAdapter {
    return new OpenAIModel(options);
  }

  /**
   * Answer every agent's model calls from a script instead of a provider,
   * like `Mailer.fake()`: no network calls, and assertions on what was asked.
   * Undo it with `restore()`.
   *
   *   const model = AgentModel.fake([
   *     { toolCalls: [{ name: 'order_find', args: { id: '42' } }] },
   *     { text: 'Order 42 shipped yesterday.' },
   *   ]);
   */
  static fake(script: FakeModelStep[] = []): FakeAgentModel {
    current = new FakeAgentModel(script);
    return current;
  }

  /** Stop faking. */
  static restore(): void {
    current = undefined;
  }

  /** @internal The fake in use, if any. */
  static get faked(): FakeAgentModel | undefined {
    return current;
  }
}

/** Returned by {@link AgentModel.fake}. */
export class FakeAgentModel extends AgentModel {
  readonly provider = "fake";
  /** Every request made, in order. */
  readonly requests: ModelRequest[] = [];
  private readonly script: FakeModelStep[];
  private nextId = 1;

  constructor(script: FakeModelStep[] = []) {
    super();
    this.script = [...script];
  }

  /** Add more scripted answers. */
  push(...steps: FakeModelStep[]): this {
    this.script.push(...steps);
    return this;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push({ ...request, messages: [...request.messages] });
    const step = this.script.shift();
    if (!step) {
      throw new Error(
        `[Megh] AgentModel.fake() has no answer left for model call ${this.requests.length}. Add one to the script.`,
      );
    }
    const r = typeof step === "function" ? step(request) : step;
    if (r.delay) await wait(r.delay, request.signal);
    if (r.error) throw typeof r.error === "string" ? new Error(r.error) : r.error;
    return {
      text: r.text ?? "",
      toolCalls: (r.toolCalls ?? []).map((c) => ({
        id: c.id ?? `fake_call_${this.nextId++}`,
        name: c.name,
        args: c.args ?? {},
      })),
      usage: { inputTokens: r.usage?.inputTokens ?? 0, outputTokens: r.usage?.outputTokens ?? 0 },
      stopReason: r.toolCalls?.length ? "tool_use" : "end_turn",
    };
  }

  /** Throw unless the model was called `count` times. */
  assertCalledTimes(count: number): void {
    if (this.requests.length !== count) {
      throw new Error(`Expected ${count} model call(s), but there were ${this.requests.length}.`);
    }
  }

  /** Stop faking; same as {@link AgentModel.restore}. */
  restore(): void {
    if (current === this) AgentModel.restore();
  }
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("Aborted"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
