import { loadPeer } from "./load";
import type {
  AgentMessage,
  AgentModelAdapter,
  AgentToolCall,
  ModelRequest,
  ModelResponse,
} from "./types";

/** The part of the `@anthropic-ai/sdk` client the adapter uses. */
export interface AnthropicClientLike {
  messages: {
    create(body: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<any>;
  };
}

export interface AnthropicModelOptions {
  /** Defaults to the SDK's own lookup (`ANTHROPIC_API_KEY`, ...). */
  apiKey?: string;
  baseURL?: string;
  /** A client you built yourself. The SDK isn't loaded then. */
  client?: AnthropicClientLike;
}

const PROVIDER = "anthropic";

/** Runs agents on the Anthropic Messages API. Needs `@anthropic-ai/sdk`. */
export class AnthropicModel implements AgentModelAdapter {
  readonly provider = PROVIDER;
  private client?: AnthropicClientLike;

  constructor(private readonly options: AnthropicModelOptions = {}) {
    this.client = options.client;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const client = (this.client ??= createClient(this.options));
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: request.maxTokens,
      messages: toAnthropicMessages(request.messages),
    };
    if (request.system) body.system = request.system;
    if (request.tools.length) {
      body.tools = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      }));
    }
    const res = await client.messages.create(body, request.signal ? { signal: request.signal } : undefined);
    return fromAnthropicResponse(res);
  }
}

function createClient(options: AnthropicModelOptions): AnthropicClientLike {
  const sdk = loadPeer("@anthropic-ai/sdk", 'An agent with model provider "anthropic"');
  const Anthropic = sdk.default ?? sdk.Anthropic ?? sdk;
  return new Anthropic({
    ...(options.apiKey !== undefined && { apiKey: options.apiKey }),
    ...(options.baseURL !== undefined && { baseURL: options.baseURL }),
  });
}

/**
 * Messages API `messages`: assistant turns as text and `tool_use` blocks
 * (or the response's own blocks, so thinking blocks are replayed unchanged),
 * and tool results grouped into one user message.
 */
export function toAnthropicMessages(messages: AgentMessage[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let results: Record<string, unknown>[] | undefined;
  for (const m of messages) {
    if (m.role === "tool") {
      if (!results) {
        results = [];
        out.push({ role: "user", content: results });
      }
      results.push({ type: "tool_result", tool_use_id: m.toolCallId, content: m.content, is_error: m.isError });
      continue;
    }
    results = undefined;
    if (m.role === "user") {
      out.push({ role: "user", content: m.content });
    } else if (m.raw?.provider === PROVIDER) {
      out.push({ role: "assistant", content: m.raw.content });
    } else {
      const content: Record<string, unknown>[] = [];
      if (m.text) content.push({ type: "text", text: m.text });
      for (const c of m.toolCalls ?? []) {
        content.push({ type: "tool_use", id: c.id, name: c.name, input: c.args ?? {} });
      }
      out.push({ role: "assistant", content });
    }
  }
  return out;
}

export function fromAnthropicResponse(res: any): ModelResponse {
  const blocks: any[] = Array.isArray(res?.content) ? res.content : [];
  const text = blocks
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  const toolCalls: AgentToolCall[] = blocks
    .filter((b) => b.type === "tool_use")
    .map((b) => ({ id: b.id, name: b.name, args: b.input ?? {} }));
  const u = res?.usage ?? {};
  return {
    text,
    toolCalls,
    usage: {
      inputTokens:
        (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
      outputTokens: u.output_tokens ?? 0,
    },
    stopReason: res?.stop_reason ?? undefined,
    raw: { provider: PROVIDER, content: blocks },
  };
}
