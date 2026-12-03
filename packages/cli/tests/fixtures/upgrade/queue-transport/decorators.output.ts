import { MeghQueue, MeghWorker, MeghWorkerBase, Queue } from "@meghjs/core";

@Queue({ name: "email", transport: "redis" })
export class EmailQueue extends MeghQueue {}

@Queue({ name: 'audit', transport: 'memory', attempts: 3 })
export class AuditQueue extends MeghQueue {}

@MeghWorker({
  queue: "report",
  transport: "memory", sync: true,
  concurrency: 2,
})
export class ReportWorker extends MeghWorkerBase {}

// TODO(megh-upgrade): `driver` is now `transport`: bullmq → 'redis', memory → 'memory', sync → 'memory' with sync: true. See https://meghjs.github.io/getting-started/upgrading-0.8#driver-is-now-transport
@Queue({ name: "dynamic", driver: process.env.QUEUE as any })
export class DynamicQueue extends MeghQueue {}
