import "reflect-metadata";
import type { AddressInfo } from "net";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiController,
  AppService,
  AuthUser,
  Authorized,
  Get,
  MeghApplication,
  MeghContainer,
  MeghAuthentication,
  Param,
  Post,
  requestContext,
  resetMemoryQueues,
  setQueueTransport,
  waitForMemoryQueues,
  type IRequest,
} from "@meghjs/core";
import {
  Agent,
  AgentModel,
  AgentRunner,
  MeghAgent,
  MemoryAgentRunStore,
  Tool,
  aiPlugin,
  type AgentRunStore,
  type AgentStep,
} from "../src";

@AppService
class HeaderAuthentication extends MeghAuthentication {
  async authenticate(req: IRequest) {
    const name = req.headers["x-user"];
    return name ? { name, role: req.headers["x-role"] ?? "user" } : null;
  }
}

@AppService
class RoleAuthorizer {
  authorize(req: IRequest, options: { role?: string } = {}) {
    const user = (req as any).user;
    if (!user) return false;
    return options.role ? user.role === options.role : true;
  }
}

const hits: string[] = [];

@ApiController("/orders")
class OrderController {
  @Get("/:id")
  @Tool({ description: "Look up an order.", tags: ["orders"] })
  find(@Param("id") id: string) {
    hits.push(`find ${id}`);
    return { id, status: "shipped" };
  }

  @Get("/whoami/now")
  @Authorized()
  @Tool({ name: "whoami", description: "Who is calling.", tags: ["orders"] })
  whoami(@AuthUser() user: { name: string }) {
    hits.push("whoami");
    return { name: user.name, context: requestContext.getUser<{ name: string }>()?.name };
  }

  @Post("/:id/note")
  @Tool({ description: "Add a note to an order.", tags: ["orders"], confirm: false })
  note(@Param("id") id: string) {
    hits.push(`note ${id}`);
    return { noted: id };
  }

  @Post("/:id/refund")
  @Tool({ description: "Refund an order.", tags: ["orders"], confirm: true })
  refund(@Param("id") id: string) {
    hits.push(`refund ${id}`);
    return { refunded: id };
  }

  @Get("/admin/report")
  @Authorized({ role: "admin" } as any)
  @Tool({ name: "admin_report", description: "Admins only.", tags: ["orders"] })
  report() {
    hits.push("report");
    return { secret: true };
  }

  @Get("/internal/wipe")
  @Tool({ name: "internal_wipe", description: "Not for agents.", tags: ["internal"] })
  wipe() {
    hits.push("wipe");
    return { wiped: true };
  }
}

const MODEL = { provider: "anthropic", id: "claude-sonnet-5-5" } as const;

@Agent({ model: MODEL, system: "You look up orders.", tools: { tags: ["orders"] } })
class SupportAgent extends MeghAgent<{ orderId: string }> {
  prompt(input: { orderId: string }) {
    return `Check order ${input.orderId}.`;
  }
}

@Agent({ model: MODEL, tools: { tags: ["orders"] }, limits: { steps: 2 } })
class StepLimitedAgent extends MeghAgent<string> {}

@Agent({ model: MODEL, tools: { tags: ["orders"] }, limits: { tokens: 100 } })
class TokenLimitedAgent extends MeghAgent<string> {}

@Agent({ model: MODEL, tools: { tags: ["orders"] }, limits: { toolCalls: 1 } })
class ToolLimitedAgent extends MeghAgent<string> {}

@Agent({ model: MODEL, tools: { tags: ["orders"] }, limits: { duration: 50 } })
class QuickAgent extends MeghAgent<string> {}

@Agent({ model: MODEL, tools: { tags: ["orders"] }, attempts: 1 })
class OneShotAgent extends MeghAgent<string> {}

const AGENTS = [SupportAgent, StepLimitedAgent, TokenLimitedAgent, ToolLimitedAgent, QuickAgent, OneShotAgent];

const apps: MeghApplication[] = [];

async function boot(options: { store?: AgentRunStore } = {}) {
  const app = MeghApplication.getInternalApp({ plugins: [aiPlugin], autoloadPlugins: false });
  app.useErrorLogger(false);
  app.useAuthentication(HeaderAuthentication);
  app.useAuthorization(RoleAuthorizer);
  app.useControllers([OrderController]);
  app.useAgents(AGENTS, { store: options.store ?? "memory" });
  apps.push(app);
  await app.run(0);
  return { app, agents: MeghContainer.get(AgentRunner) };
}

const alice = { name: "alice", role: "user" };

beforeAll(() => setQueueTransport("memory"));

beforeEach(() => {
  hits.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  resetMemoryQueues();
  AgentModel.restore();
  vi.restoreAllMocks();
});

describe("agent runs", () => {
  it("runs the tool calls the model asks for and saves every step", async () => {
    const { agents } = await boot();
    const model = AgentModel.fake([
      { toolCalls: [{ name: "order_find", args: { id: "42" } }], usage: { inputTokens: 10, outputTokens: 5 } },
      { text: "Order 42 shipped.", usage: { inputTokens: 20, outputTokens: 7 } },
    ]);

    const run = await agents.start(SupportAgent, { orderId: "42" }, { user: alice });
    expect(run.status).toBe("queued");
    await waitForMemoryQueues();

    run.assertStatus("succeeded");
    run.assertToolCalled("order_find", (args) => args.id === "42");
    run.assertToolNotCalled("order_note");
    expect(run.output).toBe("Order 42 shipped.");
    expect(run.usage).toEqual({ inputTokens: 30, outputTokens: 12 });
    expect(run.steps.map((s) => s.type)).toEqual(["model", "tool", "model"]);
    expect(hits).toEqual(["find 42"]);

    // The model got the system prompt, the prompt and the agent's tools only.
    model.assertCalledTimes(2);
    expect(model.requests[0].system).toBe("You look up orders.");
    expect(model.requests[0].model).toBe("claude-sonnet-5-5");
    expect(model.requests[0].messages[0]).toEqual({ role: "user", content: "Check order 42." });
    expect(model.requests[0].tools.map((t) => t.name)).not.toContain("internal_wipe");
    const toolMessage = model.requests[1].messages[2];
    expect(toolMessage).toMatchObject({ role: "tool", name: "order_find", isError: false });
    expect(JSON.parse((toolMessage as any).content)).toEqual({ id: "42", status: "shipped" });

    const again = await agents.get(run.id);
    expect(again!.status).toBe("succeeded");
    expect(JSON.stringify(again)).not.toContain("alice");
  });

  it("runs tools as the user who started the run", async () => {
    const { agents } = await boot();
    AgentModel.fake([{ toolCalls: [{ name: "whoami" }] }, { text: "done" }]);

    const run = await agents.start(SupportAgent, { orderId: "1" }, { user: alice });
    await waitForMemoryQueues();

    run.assertStatus("succeeded");
    const call = run.toolCalls[0];
    expect(call.httpStatus).toBe(200);
    expect(JSON.parse(call.content!)).toEqual({ name: "alice", context: "alice" });
  });

  it("ignores a run-as header sent from outside", async () => {
    const { app } = await boot();
    // tools.call(..., { user }) works from code...
    const ok = await app.tools().call("whoami", {}, { user: alice });
    expect(ok.status).toBe(200);
    // ...but a client can't pass itself off as a user with the header.
    const { port } = app.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/orders/whoami/now`, {
      headers: { "x-megh-run-as": "guess" },
    });
    expect(res.status).toBe(403);
  });

  it("returns a route's 401 or 403 to the model as a tool error", async () => {
    const { agents } = await boot();
    AgentModel.fake([{ toolCalls: [{ name: "admin_report" }, { name: "whoami" }] }, { text: "I can't see that." }]);

    const run = await agents.start(SupportAgent, { orderId: "1" }, { user: alice });
    await waitForMemoryQueues();

    run.assertStatus("succeeded");
    expect(run.toolCalls.map((c) => [c.tool, c.status, c.httpStatus])).toEqual([
      ["admin_report", "failed", 403],
      ["whoami", "succeeded", 200],
    ]);
    expect(hits).not.toContain("report");
  });

  it("refuses tools outside the agent's tags", async () => {
    const { agents } = await boot();
    const model = AgentModel.fake([{ toolCalls: [{ name: "internal_wipe" }] }, { text: "ok" }]);

    const run = await agents.start(SupportAgent, { orderId: "1" }, { user: alice });
    await waitForMemoryQueues();

    run.assertStatus("succeeded");
    expect(hits).toEqual([]);
    expect(run.toolCalls[0]).toMatchObject({ tool: "internal_wipe", status: "failed", httpStatus: 0 });
    expect((model.requests[1].messages[2] as any).content).toContain('Unknown tool "internal_wipe"');
  });

  it("fails the run with 'approval needed' for a confirm tool, without running it", async () => {
    const { agents } = await boot();
    AgentModel.fake([{ toolCalls: [{ name: "order_refund", args: { id: "7" } }] }]);

    const run = await agents.start(SupportAgent, { orderId: "7" }, { user: alice });
    await waitForMemoryQueues();

    run.assertStatus("failed");
    expect(run.error!.reason).toBe("approval");
    expect(run.error!.message).toContain("approval needed");
    expect(hits).toEqual([]);
  });

  it("can be cancelled", async () => {
    const { agents } = await boot();
    const model = AgentModel.fake([{ toolCalls: [{ name: "order_find", args: { id: "1" } }], delay: 100 }, { text: "x" }]);

    const run = await agents.start(SupportAgent, { orderId: "1" }, { user: alice });
    await vi.waitFor(() => expect(model.requests).toHaveLength(1));
    await agents.cancel(run.id, { user: alice });
    await waitForMemoryQueues();

    run.assertStatus("cancelled");
    expect(hits).toEqual([]);
    model.assertCalledTimes(1);
    // Cancelling a finished run changes nothing.
    expect((await agents.cancel(run.id))!.status).toBe("cancelled");
  });
});

describe("limits", () => {
  it("steps", async () => {
    const { agents } = await boot();
    const call = { toolCalls: [{ name: "order_find", args: { id: "1" } }] };
    AgentModel.fake([call, call, call]);
    const run = await agents.start(StepLimitedAgent, "go", { user: alice });
    await waitForMemoryQueues();
    run.assertStatus("failed");
    expect(run.error!.reason).toBe("steps");
    expect(hits).toHaveLength(2);
  });

  it("tokens", async () => {
    const { agents } = await boot();
    AgentModel.fake([
      { toolCalls: [{ name: "order_find", args: { id: "1" } }], usage: { inputTokens: 80, outputTokens: 40 } },
    ]);
    const run = await agents.start(TokenLimitedAgent, "go", { user: alice });
    await waitForMemoryQueues();
    run.assertStatus("failed");
    expect(run.error!.reason).toBe("tokens");
    expect(hits).toEqual([]);
  });

  it("toolCalls", async () => {
    const { agents } = await boot();
    AgentModel.fake([
      {
        toolCalls: [
          { name: "order_find", args: { id: "1" } },
          { name: "order_find", args: { id: "2" } },
        ],
      },
    ]);
    const run = await agents.start(ToolLimitedAgent, "go", { user: alice });
    await waitForMemoryQueues();
    run.assertStatus("failed");
    expect(run.error!.reason).toBe("toolCalls");
    expect(hits).toEqual(["find 1"]);
  });

  it("duration", async () => {
    const { agents } = await boot();
    AgentModel.fake([{ text: "too slow", delay: 5000 }]);
    const started = Date.now();
    const run = await agents.start(QuickAgent, "go", { user: alice });
    await waitForMemoryQueues();
    run.assertStatus("failed");
    expect(run.error!.reason).toBe("duration");
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe("crashes", () => {
  it("retries a failed step and continues from the last saved one", async () => {
    const { agents } = await boot();
    const model = AgentModel.fake([
      { toolCalls: [{ name: "order_find", args: { id: "1" } }] },
      { error: "provider overloaded" },
      { text: "done" },
    ]);
    const run = await agents.start(SupportAgent, { orderId: "1" }, { user: alice });
    await waitForMemoryQueues();

    run.assertStatus("succeeded");
    expect(hits).toEqual(["find 1"]); // the tool didn't run twice
    model.assertCalledTimes(3);
    expect(model.requests[2].messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
  });

  it("fails the run once the attempts are used up", async () => {
    const { agents } = await boot();
    AgentModel.fake([{ error: "provider down" }]);
    const run = await agents.start(OneShotAgent, "go", { user: alice });
    await waitForMemoryQueues();
    run.assertStatus("failed");
    expect(run.error).toEqual({ reason: "error", message: "provider down" });
  });

  /** A store that crashes the worker once, right after a tool call finished. */
  function crashingStore(): AgentRunStore {
    const store = new MemoryAgentRunStore();
    let crashed = false;
    const saveStep = store.saveStep.bind(store);
    store.saveStep = async (id: string, step: AgentStep) => {
      if (!crashed && step.type === "tool" && step.status !== "started") {
        crashed = true;
        throw new Error("worker died");
      }
      return saveStep(id, step);
    };
    return store;
  }

  it("runs a read-only tool again when the worker died while it ran", async () => {
    const { agents } = await boot({ store: crashingStore() });
    AgentModel.fake([{ toolCalls: [{ name: "order_find", args: { id: "1" } }] }, { text: "done" }]);
    const run = await agents.start(SupportAgent, { orderId: "1" }, { user: alice });
    await waitForMemoryQueues();
    run.assertStatus("succeeded");
    expect(hits).toEqual(["find 1", "find 1"]);
    expect(run.toolCalls).toHaveLength(1);
  });

  it("doesn't repeat a tool with side effects that may have run", async () => {
    const { agents } = await boot({ store: crashingStore() });
    AgentModel.fake([{ toolCalls: [{ name: "order_note", args: { id: "1" } }] }, { text: "done" }]);
    const run = await agents.start(SupportAgent, { orderId: "1" }, { user: alice });
    await waitForMemoryQueues();
    run.assertStatus("failed");
    expect(run.error!.reason).toBe("interrupted");
    expect(hits).toEqual(["note 1"]);
  });
});

describe("setup", () => {
  it("refuses an unregistered agent and an unknown provider", async () => {
    const { agents } = await boot();
    class NotRegistered extends MeghAgent {}
    await expect(agents.start(NotRegistered, "x")).rejects.toThrow(/isn't registered/);

    @Agent({ model: { provider: "mystery", id: "m" } })
    class MysteryAgent extends MeghAgent {}
    const app = MeghApplication.getInternalApp({ plugins: [aiPlugin], autoloadPlugins: false });
    apps.push(app);
    expect(() => app.useAgents([MysteryAgent])).toThrow(/provider "mystery"/);
  });

  it("validates limits when the agent is registered", () => {
    @Agent({ model: MODEL, limits: { duration: "soon" } })
    class BadAgent extends MeghAgent {}
    const app = MeghApplication.getInternalApp({ plugins: [aiPlugin], autoloadPlugins: false });
    apps.push(app);
    expect(() => app.useAgents([BadAgent])).toThrow(/invalid duration "soon"/);
  });
});
