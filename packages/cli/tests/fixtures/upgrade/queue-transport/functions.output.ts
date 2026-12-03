import { describe, beforeAll, afterAll } from "vitest";
import { setQueueTransport, type TransportName } from "@meghjs/core";

const fallback: TransportName = "memory";

describe("email", () => {
  beforeAll(() => setQueueTransport('memory', { sync: true }));
  afterAll(() => setQueueTransport(undefined));
});

export { fallback };
