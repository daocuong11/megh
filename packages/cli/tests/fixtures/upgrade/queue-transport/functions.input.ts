import { describe, beforeAll, afterAll } from "vitest";
import { setQueueDriver, type QueueDriver } from "@meghjs/core";

const fallback: QueueDriver = "memory";

describe("email", () => {
  beforeAll(() => setQueueDriver('sync'));
  afterAll(() => setQueueDriver(undefined));
});

export { fallback };
