import { Injectable } from "@meghjs/core";
import type { ToolFilter } from "../registry";

/** Which model an agent runs on. */
export interface AgentModelConfig {
  /**
   * `anthropic` (needs `@anthropic-ai/sdk`), `openai` (needs `openai`; with
   * `baseURL` for an OpenAI-compatible server), or a name given to
   * `useAgents({ models })`.
   */
  provider: "anthropic" | "openai" | (string & {});
  /** The provider's model ID, e.g. `claude-sonnet-5-5`. */
  id: string;
  /** Largest response per model call, in tokens. Default 16 000. */
  maxTokens?: number;
  /** An OpenAI-compatible server, e.g. `http://localhost:11434/v1`. */
  baseURL?: string;
  /** Defaults to the SDK's environment variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`). */
  apiKey?: string;
}

/**
 * Hard limits for one run. Reaching one fails the run, with the limit's name
 * as `error.reason`.
 */
export interface AgentLimits {
  /** Model calls. Default 20. */
  steps?: number;
  /** Input plus output tokens over the whole run. Default 200 000. */
  tokens?: number;
  /** Time from the first step: milliseconds or `'30s'`, `'15m'`, `'1h'`. Default `'15m'`. */
  duration?: number | string;
  /** Tool calls. Default 50. */
  toolCalls?: number;
}

export interface AgentOptions {
  /** The agent's name, in runs and logs. Defaults to the class name in kebab case, without `Agent`. */
  name?: string;
  model: AgentModelConfig;
  /** The system prompt. */
  system?: string;
  /**
   * The `@Tool` routes this agent may call: an allowlist by tag or name.
   * Without it the agent gets no tools.
   */
  tools?: ToolFilter;
  limits?: AgentLimits;
  /** The queue its steps run on. Default `agents`. */
  queue?: string;
  /**
   * Attempts per step, for provider errors and crashed workers. A retried
   * step continues from the last saved state. Default 3.
   */
  attempts?: number;
}

/** @internal An agent's settings, resolved. */
export interface AgentDefinition {
  name: string;
  target: AgentClass;
  model: AgentModelConfig;
  system?: string;
  tools?: ToolFilter;
  limits: { steps: number; tokens: number; duration: number; toolCalls: number };
  queue: string;
  attempts: number;
}

/**
 * Base class for an agent. `Input` is what `agents.start(...)` takes.
 *
 *   @Agent({ model: { provider: 'anthropic', id: 'claude-sonnet-5-5' }, tools: { tags: ['orders'] } })
 *   export class SupportTriageAgent extends MeghAgent<{ ticketId: string }> {
 *     prompt(input: { ticketId: string }) {
 *       return `Triage ticket ${input.ticketId}.`;
 *     }
 *   }
 */
export abstract class MeghAgent<Input = unknown> {
  /** @internal Carries the input type for `start()`. */
  declare readonly __input?: Input;

  /**
   * Turn the run's input into the first user message. By default a string
   * input is sent as it is and anything else as JSON.
   */
  prompt?(input: Input): string | Promise<string>;
}

export type AgentClass<Input = any> = abstract new (...args: any[]) => MeghAgent<Input>;

const AGENT_META = Symbol.for("megh:agent");

/** Declare an agent. Register it with `app.useAgents([...])`. */
export function Agent(options: AgentOptions): ClassDecorator {
  if (!options?.model?.provider || !options.model.id) {
    throw new Error("[Megh] @Agent needs a model: { provider: 'anthropic', id: 'claude-sonnet-5-5' }.");
  }
  return (target: any) => {
    Object.defineProperty(target, AGENT_META, { value: { ...options }, enumerable: false, configurable: true });
    Injectable()(target);
  };
}

const DEFAULT_LIMITS = { steps: 20, tokens: 200_000, duration: 15 * 60_000, toolCalls: 50 };

/** @internal */
export function getAgentDefinition(target: Function): AgentDefinition | undefined {
  const options: AgentOptions | undefined = Object.prototype.hasOwnProperty.call(target, AGENT_META)
    ? (target as any)[AGENT_META]
    : undefined;
  if (!options) return undefined;
  const where = `@Agent on ${target.name}`;
  const limits = { ...DEFAULT_LIMITS };
  for (const key of ["steps", "tokens", "toolCalls"] as const) {
    const v = options.limits?.[key];
    if (v === undefined) continue;
    if (!Number.isInteger(v) || v < 1) throw new Error(`[Megh] ${where}: limits.${key} must be a whole number of at least 1.`);
    limits[key] = v;
  }
  if (options.limits?.duration !== undefined) limits.duration = parseDuration(options.limits.duration, where);
  const attempts = options.attempts ?? 3;
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error(`[Megh] ${where}: attempts must be at least 1.`);
  return {
    name: options.name ?? defaultAgentName(target.name),
    target: target as AgentClass,
    model: options.model,
    system: options.system,
    tools: options.tools,
    limits,
    queue: options.queue ?? "agents",
    attempts,
  };
}

/** `SupportTriageAgent` → `support-triage`. */
export function defaultAgentName(className: string): string {
  const base = className.replace(/Agent$/, "") || className;
  return base
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
}

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** `1500`, `'30s'`, `'15m'`, `'1h'` → milliseconds. */
export function parseDuration(value: number | string, where: string): number {
  let ms = NaN;
  if (typeof value === "number") ms = value;
  else {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)\s*$/i.exec(value);
    if (m) ms = Number(m[1]) * UNITS[m[2].toLowerCase()];
  }
  if (!Number.isFinite(ms) || ms < 1) {
    throw new Error(`[Megh] ${where}: invalid duration ${JSON.stringify(value)}. Use milliseconds or '30s', '15m', '1h'.`);
  }
  return Math.round(ms);
}
