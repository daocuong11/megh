import { MeghQueue, MeghWorker, MeghWorkerBase, Queue } from "@meghjs/core";

@Queue({ name: "email", driver: "bullmq" })
export class EmailQueue extends MeghQueue {}

@Queue({ name: 'audit', driver: 'memory', attempts: 3 })
export class AuditQueue extends MeghQueue {}

@MeghWorker({
  queue: "report",
  driver: "sync",
  concurrency: 2,
})
export class ReportWorker extends MeghWorkerBase {}

@Queue({ name: "dynamic", driver: process.env.QUEUE as any })
export class DynamicQueue extends MeghQueue {}
