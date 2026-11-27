import { afterEach, describe, expect, it } from "vitest";
import { MessageBus } from "./bus";

// Its own file, so no test has connected Megh ORM in this module graph.
describe("outbox without Megh ORM", () => {
  const bus = new MessageBus().configure({ transport: "memory", outbox: true });
  afterEach(() => bus.reset());

  it("explains that outbox: true needs Megh ORM", async () => {
    await expect(bus.publish("t", 1, { outbox: true })).rejects.toThrow(
      /The outbox needs Megh ORM/,
    );
  });

  it("publishes directly when there is no transaction", async () => {
    await expect(bus.publish("t", 1)).resolves.toMatchObject({ type: "t" });
  });
});
