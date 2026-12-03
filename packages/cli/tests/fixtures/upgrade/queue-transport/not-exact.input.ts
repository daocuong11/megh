import { MeghQueue, resolveQueueDriver, setQueueDriver } from "@meghjs/core";

export function useDriver(name: string) {
  setQueueDriver(name as any);
}

export const onRedis = resolveQueueDriver() === "bullmq";

export class MailQueue extends MeghQueue {
  constructor() {
    super("mail", { connection: { host: "127.0.0.1" } }, { concurrency: 5 }, "bullmq");
  }
}

const driver = process.env.MEGH_QUEUE_DRIVER;
export { driver };
