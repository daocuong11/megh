import { MeghQueue, MeghWorker, MeghWorkerBase, Queue } from "@meghjs/core";
import { app } from "./app";

const port = 6379;

@Queue({ name: "email", redis: { host: "10.0.0.5", port: 6379 } })
export class EmailQueue extends MeghQueue {}

@MeghWorker({ queue: "report", redis: { host: "10.0.0.5", port } })
export class ReportWorker extends MeghWorkerBase {}

// TODO(megh-upgrade): @MeghWorker takes `redis` ({ url, host, port, ... }) instead of `connection`. See https://meghjs.github.io/next/getting-started/upgrading-next#adapter-and-connection-are-now-redis
@MeghWorker({ queue: "tls", connection: { host: "redis", tls: {} }, options: { lockDuration: 1000 } })
export class TlsWorker extends MeghWorkerBase {}

app.useMail({
  queue: { redis: { host: "127.0.0.1", port: 6379 }, transport: "redis" },
});
