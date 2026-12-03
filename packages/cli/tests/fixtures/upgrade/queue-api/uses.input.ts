import { Job, MeghWorker, MeghWorkerBase } from "@meghjs/core";
import { emailQueue } from "./queues";

export const bull = emailQueue.getQueue();

@MeghWorker({ queue: "email" })
export class EmailWorker extends MeghWorkerBase {
  async process(job: Job) {
    if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
      console.log("last try", this.worker);
    }
  }
}
