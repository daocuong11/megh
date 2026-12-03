import type { JsonSchema } from "../registry";

/** A tool call the model asked for. */
export interface AgentToolCall {
  /** The provider's ID for the call, used to match its result. */
  id: string;
  name: string;
  /** The parsed arguments. */
  args: unknown;
  /** Set when the provider sent arguments that aren't valid JSON: the raw text. */
  invalidArguments?: string;
}

/** One message of a run's conversation, in a provider-neutral shape. */
export type AgentMessage =
  | { role: "user"; content: string }
  | {
      role: "assistant";
      text: string;
      toolCalls?: AgentToolCall[];
      /**
       * The provider's own content for this message, sent back unchanged on
       * the next call when the same provider runs it (Anthropic thinking
       * blocks must be replayed as they came).
       */
      raw?: { provider: string; content: unknown };
    }
  | { role: "tool"; toolCallId: string; name: string; content: string; isError: boolean };

/** A tool as a model sees it. */
export interface ModelTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

/** What a model adapter is asked to do: one call. */
export interface ModelRequest {
  /** The provider's model ID, e.g. `claude-sonnet-5-5`. */
  model: string;
  system?: string;
  messages: AgentMessage[];
  tools: ModelTool[];
  /** Largest response, in tokens. */
  maxTokens: number;
  /** Aborted when the run reaches its duration limit. */
  signal?: AbortSignal;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * A model an agent can call. Megh ships adapters for Anthropic and OpenAI
 * (and OpenAI-compatible servers); write your own by implementing `generate`.
 */
export interface AgentModelAdapter {
  /** Matches `raw.provider` on messages this adapter can replay. */
  readonly provider: string;
  generate(request: ModelRequest): Promise<ModelResponse>;
}

/** What a model adapter returns. */
export interface ModelResponse {
  /** The text of the answer (empty when the model only called tools). */
  text: string;
  toolCalls: AgentToolCall[];
  usage: TokenUsage;
  /** The provider's stop reason, for the audit trail. */
  stopReason?: string;
  /** See {@link AgentMessage} `raw`. */
  raw?: { provider: string; content: unknown };
}

export type AgentRunStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "expired";

/** Why a run failed: a limit's name, `approval`, `interrupted`, `agent` or `error`. */
export interface AgentRunError {
  reason: string;
  message: string;
}

/** One saved step of a run: a model call or a tool call. */
export type AgentStep =
  | {
      index: number;
      type: "model";
      status: "succeeded";
      startedAt: number;
      finishedAt: number;
      durationMs: number;
      usage: TokenUsage;
      text: string;
      toolCalls: { id: string; name: string }[];
      stopReason?: string;
    }
  | {
      index: number;
      type: "tool";
      /** `started` is saved before the tool runs, so a crash can't repeat it unseen. */
      status: "started" | "succeeded" | "failed";
      startedAt: number;
      finishedAt?: number;
      durationMs?: number;
      toolCallId: string;
      tool: string;
      args: unknown;
      /** HTTP status of the tool's route (0 when it never reached the route). */
      httpStatus?: number;
      /** What was sent back to the model. */
      content?: string;
    };

/** A run as the store keeps it. */
export interface AgentRunRecord {
  id: string;
  /** The agent's name. */
  agent: string;
  status: AgentRunStatus;
  input: unknown;
  /** The user who started the run. Tools run as this user. */
  user?: unknown;
  messages: AgentMessage[];
  steps: AgentStep[];
  usage: TokenUsage;
  /** Model calls made. */
  modelCalls: number;
  /** Tool calls made. */
  toolCalls: number;
  /** The final answer, once the run succeeded. */
  output?: string;
  error?: AgentRunError;
  /** The user who cancelled the run. */
  cancelledBy?: unknown;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  updatedAt: number;
}
