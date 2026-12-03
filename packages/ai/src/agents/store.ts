import type { AgentRunRecord, AgentRunStatus, AgentStep } from "./types";

/** Fields of a run that `update` changes. Steps are saved with `saveStep`. */
export type AgentRunPatch = Partial<Omit<AgentRunRecord, "id" | "agent" | "steps" | "createdAt">>;

export interface AgentRunListOptions {
  agent?: string;
  status?: AgentRunStatus;
  /** Newest first; default 50. */
  limit?: number;
}

/**
 * Where runs are saved. The runner saves after every step, so a run picks up
 * from its last saved state when a worker dies. Implement it to keep runs in
 * your own database.
 */
export interface AgentRunStore {
  create(run: AgentRunRecord): Promise<void>;
  get(id: string): Promise<AgentRunRecord | undefined>;
  update(id: string, patch: AgentRunPatch): Promise<void>;
  /** Add a step, or replace the step with the same `index`. */
  saveStep(id: string, step: AgentStep): Promise<void>;
  list(options?: AgentRunListOptions): Promise<AgentRunRecord[]>;
  /** Delete finished runs that ended before `before`. Returns how many. */
  prune(before: Date): Promise<number>;
}

const FINISHED = new Set<AgentRunStatus>(["succeeded", "failed", "cancelled", "expired"]);

/**
 * Keeps runs in this process. For tests and local development, with the
 * memory queue transport: runs are lost on restart and other processes can't
 * see them.
 */
export class MemoryAgentRunStore implements AgentRunStore {
  private readonly runs = new Map<string, AgentRunRecord>();

  async create(run: AgentRunRecord): Promise<void> {
    if (this.runs.has(run.id)) throw new Error(`[Megh] Agent run ${run.id} already exists.`);
    this.runs.set(run.id, copy(run));
  }

  async get(id: string): Promise<AgentRunRecord | undefined> {
    const run = this.runs.get(id);
    return run && copy(run);
  }

  async update(id: string, patch: AgentRunPatch): Promise<void> {
    const run = this.require(id);
    Object.assign(run, copy(patch as AgentRunRecord), { updatedAt: Date.now() });
  }

  async saveStep(id: string, step: AgentStep): Promise<void> {
    const run = this.require(id);
    const at = run.steps.findIndex((s) => s.index === step.index);
    if (at === -1) run.steps.push({ ...step });
    else run.steps[at] = { ...step };
    run.updatedAt = Date.now();
  }

  async list(options: AgentRunListOptions = {}): Promise<AgentRunRecord[]> {
    return [...this.runs.values()]
      .filter((r) => (!options.agent || r.agent === options.agent) && (!options.status || r.status === options.status))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, options.limit ?? 50)
      .map(copy);
  }

  async prune(before: Date): Promise<number> {
    let n = 0;
    for (const [id, run] of this.runs) {
      if (FINISHED.has(run.status) && (run.finishedAt ?? run.updatedAt) < before.getTime()) {
        this.runs.delete(id);
        n++;
      }
    }
    return n;
  }

  private require(id: string): AgentRunRecord {
    const run = this.runs.get(id);
    if (!run) throw new Error(`[Megh] No agent run ${id}.`);
    return run;
  }
}

/**
 * Copy the record's containers so callers can't change the stored run. The
 * user and the input are kept as they are: they can be class instances.
 */
function copy<T extends Partial<AgentRunRecord>>(run: T): T {
  const out: T = { ...run };
  if (run.messages) out.messages = run.messages.map((m) => ({ ...m }));
  if (run.steps) out.steps = run.steps.map((s) => ({ ...s }));
  if (run.usage) out.usage = { ...run.usage };
  if (run.error) out.error = { ...run.error };
  return out;
}
