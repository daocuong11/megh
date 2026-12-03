import { MeghQueue, resolveQueueDriver, setQueueDriver } from "@meghjs/core";

export function useDriver(name: string) {
  // TODO(megh-upgrade): setQueueDriver() is now setQueueTransport(): bullmq → 'redis', sync → 'memory' with { sync: true }. See https://meghjs.github.io/next/getting-started/upgrading-next#driver-is-now-transport
  setQueueDriver(name as any);
}

// TODO(megh-upgrade): resolveQueueDriver() is now resolveQueueTransport(): bullmq → 'redis', sync → 'memory' with { sync: true }. See https://meghjs.github.io/next/getting-started/upgrading-next#driver-is-now-transport
export const onRedis = resolveQueueDriver() === "bullmq";

export class MailQueue extends MeghQueue {
  constructor() {
    // TODO(megh-upgrade): MeghQueue's constructor takes (name, options) now: super('email', { transport, redis, worker: { concurrency } }). See https://meghjs.github.io/next/getting-started/upgrading-next#driver-is-now-transport
    super("mail", { connection: { host: "127.0.0.1" } }, { concurrency: 5 }, "bullmq");
  }
}

// TODO(megh-upgrade): MEGH_QUEUE_DRIVER is ignored now: use MEGH_QUEUE_TRANSPORT (redis or memory). See https://meghjs.github.io/next/getting-started/upgrading-next#driver-is-now-transport
const driver = process.env.MEGH_QUEUE_DRIVER;
export { driver };
