import { MeghQueue, MeghWorker, MeghWorkerBase, Queue } from "@meghjs/core";
import { app } from "./app";

const port = 6379;

@Queue({ name: "email", adapter: { connection: { host: "10.0.0.5", port: 6379 } } })
export class EmailQueue extends MeghQueue {}

@MeghWorker({ queue: "report", connection: { host: "10.0.0.5", port } })
export class ReportWorker extends MeghWorkerBase {}

@MeghWorker({ queue: "tls", connection: { host: "redis", tls: {} }, options: { lockDuration: 1000 } })
export class TlsWorker extends MeghWorkerBase {}

app.useMail({
  queue: { adapter: { connection: { host: "127.0.0.1", port: 6379 } }, transport: "redis" },
});
