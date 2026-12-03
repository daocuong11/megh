import { describe, expect, it, vi } from "vitest";
import { AgentModel, AnthropicModel, OpenAIModel, type AgentMessage, type ModelRequest } from "../src";

const messages: AgentMessage[] = [
  { role: "user", content: "Check order 42." },
  {
    role: "assistant",
    text: "Looking it up.",
    toolCalls: [
      { id: "c1", name: "order_find", args: { id: "42" } },
      { id: "c2", name: "order_note", args: { id: "42" } },
    ],
  },
  { role: "tool", toolCallId: "c1", name: "order_find", content: '{"id":"42"}', isError: false },
  { role: "tool", toolCallId: "c2", name: "order_note", content: "Error 403: Forbidden", isError: true },
];

const request: ModelRequest = {
  model: "claude-sonnet-5-5",
  system: "You look up orders.",
  messages,
  tools: [{ name: "order_find", description: "Look up an order.", inputSchema: { type: "object" } }],
  maxTokens: 1000,
};

describe("Anthropic adapter", () => {
  it("maps the request and the response", async () => {
    const create = vi.fn().mockResolvedValue({
      content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: "Order 42 " },
        { type: "text", text: "shipped." },
        { type: "tool_use", id: "t9", name: "order_find", input: { id: "43" } },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 },
    });
    const model = new AnthropicModel({ client: { messages: { create } } });
    const signal = new AbortController().signal;
    const res = await model.generate({ ...request, signal });

    const [body, options] = create.mock.calls[0];
    expect(options).toEqual({ signal });
    expect(body).toEqual({
      model: "claude-sonnet-5-5",
      max_tokens: 1000,
      system: "You look up orders.",
      tools: [{ name: "order_find", description: "Look up an order.", input_schema: { type: "object" } }],
      messages: [
        { role: "user", content: "Check order 42." },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Looking it up." },
            { type: "tool_use", id: "c1", name: "order_find", input: { id: "42" } },
            { type: "tool_use", id: "c2", name: "order_note", input: { id: "42" } },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "c1", content: '{"id":"42"}', is_error: false },
            { type: "tool_result", tool_use_id: "c2", content: "Error 403: Forbidden", is_error: true },
          ],
        },
      ],
    });

    expect(res.text).toBe("Order 42 shipped.");
    expect(res.toolCalls).toEqual([{ id: "t9", name: "order_find", args: { id: "43" } }]);
    expect(res.usage).toEqual({ inputTokens: 150, outputTokens: 20 });
    expect(res.stopReason).toBe("tool_use");
    expect(res.raw?.provider).toBe("anthropic");
  });

  it("replays its own content blocks unchanged, thinking included", async () => {
    const create = vi.fn().mockResolvedValue({ content: [], usage: {} });
    const model = new AnthropicModel({ client: { messages: { create } } });
    const blocks = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "c1", name: "order_find", input: { id: "42" } },
    ];
    await model.generate({
      ...request,
      system: undefined,
      tools: [],
      messages: [messages[0], { ...messages[1], raw: { provider: "anthropic", content: blocks } } as AgentMessage],
    });
    const body = create.mock.calls[0][0];
    expect(body.messages[1]).toEqual({ role: "assistant", content: blocks });
    expect(body).not.toHaveProperty("system");
    expect(body).not.toHaveProperty("tools");
  });
});

describe("OpenAI adapter", () => {
  it("maps the request and the response", async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: null,
            tool_calls: [
              { id: "t1", type: "function", function: { name: "order_find", arguments: '{"id":"43"}' } },
              { id: "t2", type: "function", function: { name: "order_find", arguments: "{oops" } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 70, completion_tokens: 9 },
    });
    const model = new OpenAIModel({ client: { chat: { completions: { create } } } });
    const res = await model.generate({ ...request, model: "gpt-5" });

    const body = create.mock.calls[0][0];
    expect(body).toEqual({
      model: "gpt-5",
      max_completion_tokens: 1000,
      tools: [
        {
          type: "function",
          function: { name: "order_find", description: "Look up an order.", parameters: { type: "object" } },
        },
      ],
      messages: [
        { role: "system", content: "You look up orders." },
        { role: "user", content: "Check order 42." },
        {
          role: "assistant",
          content: "Looking it up.",
          tool_calls: [
            { id: "c1", type: "function", function: { name: "order_find", arguments: '{"id":"42"}' } },
            { id: "c2", type: "function", function: { name: "order_note", arguments: '{"id":"42"}' } },
          ],
        },
        { role: "tool", tool_call_id: "c1", content: '{"id":"42"}' },
        { role: "tool", tool_call_id: "c2", content: "Error 403: Forbidden" },
      ],
    });

    expect(res.text).toBe("");
    expect(res.toolCalls).toEqual([
      { id: "t1", name: "order_find", args: { id: "43" } },
      { id: "t2", name: "order_find", args: {}, invalidArguments: "{oops" },
    ]);
    expect(res.usage).toEqual({ inputTokens: 70, outputTokens: 9 });
    expect(res.stopReason).toBe("tool_calls");
  });

  it("sends max_tokens to an OpenAI-compatible server", async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: "hi" } }] });
    const model = new OpenAIModel({
      baseURL: "http://localhost:11434/v1",
      client: { chat: { completions: { create } } },
    });
    const res = await model.generate({ ...request, tools: [], messages: [messages[0]] });
    const body = create.mock.calls[0][0];
    expect(body.max_tokens).toBe(1000);
    expect(body).not.toHaveProperty("max_completion_tokens");
    expect(body).not.toHaveProperty("tools");
    expect(res.text).toBe("hi");
  });
});

describe("provider SDKs", () => {
  it("asks for the SDK to be installed when it's missing", async () => {
    await expect(AgentModel.anthropic().generate(request)).rejects.toThrow(
      "npm install @anthropic-ai/sdk",
    );
    await expect(AgentModel.openai().generate(request)).rejects.toThrow("npm install openai");
  });
});
