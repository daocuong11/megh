import { loadPeer } from "./load";
import type {
  AgentMessage,
  AgentModelAdapter,
  AgentToolCall,
  ModelRequest,
  ModelResponse,
} from "./types";

/** The part of the `openai` client the adapter uses. */
export interface OpenAIClientLike {
  chat: {
    completions: {
      create(body: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<any>;
    };
  };
}

export interface OpenAIModelOptions {
  /** Defaults to the SDK's own lookup (`OPENAI_API_KEY`). */
  apiKey?: string;
  /**
   * An OpenAI-compatible server, such as Ollama (`http://localhost:11434/v1`)
   * or vLLM. With a `baseURL`, the token limit is sent as `max_tokens`, which
   * those servers understand.
   */
  baseURL?: string;
  /** A client you built yourself. The SDK isn't loaded then. */
  client?: OpenAIClientLike;
}

/** Runs agents on the OpenAI Chat Completions API, or a compatible server. Needs `openai`. */
export class OpenAIModel implements AgentModelAdapter {
  readonly provider = "openai";
  private client?: OpenAIClientLike;

  constructor(private readonly options: OpenAIModelOptions = {}) {
    this.client = options.client;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const client = (this.client ??= createClient(this.options));
    const body: Record<string, unknown> = {
      model: request.model,
      messages: toOpenAIMessages(request.system, request.messages),
      [this.options.baseURL ? "max_tokens" : "max_completion_tokens"]: request.maxTokens,
    };
    if (request.tools.length) {
      body.tools = request.tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      }));
    }
    const res = await client.chat.completions.create(body, request.signal ? { signal: request.signal } : undefined);
    return fromOpenAIResponse(res);
  }
}

function createClient(options: OpenAIModelOptions): OpenAIClientLike {
  const sdk = loadPeer("openai", 'An agent with model provider "openai"');
  const OpenAI = sdk.default ?? sdk.OpenAI ?? sdk;
  return new OpenAI({
    ...(options.apiKey !== undefined && { apiKey: options.apiKey }),
    ...(options.baseURL !== undefined && { baseURL: options.baseURL }),
  });
}

/** Chat Completions `messages`: the system prompt first, then one message per turn and tool result. */
export function toOpenAIMessages(system: string | undefined, messages: AgentMessage[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "tool") out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
    else {
      const msg: Record<string, unknown> = { role: "assistant", content: m.text || null };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: {
            name: c.name,
            arguments: c.invalidArguments ?? JSON.stringify(c.args ?? {}),
          },
        }));
      }
      out.push(msg);
    }
  }
  return out;
}

export function fromOpenAIResponse(res: any): ModelResponse {
  const choice = res?.choices?.[0];
  const message = choice?.message ?? {};
  const toolCalls: AgentToolCall[] = (message.tool_calls ?? [])
    .filter((c: any) => c.type === undefined || c.type === "function")
    .map((c: any) => {
      const raw: string = c.function?.arguments ?? "";
      try {
        return { id: c.id, name: c.function?.name, args: raw ? JSON.parse(raw) : {} };
      } catch {
        return { id: c.id, name: c.function?.name, args: {}, invalidArguments: raw };
      }
    });
  return {
    text: typeof message.content === "string" ? message.content : "",
    toolCalls,
    usage: {
      inputTokens: res?.usage?.prompt_tokens ?? 0,
      outputTokens: res?.usage?.completion_tokens ?? 0,
    },
    stopReason: choice?.finish_reason ?? undefined,
  };
}
