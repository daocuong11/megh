import { Job, MeghWorker, MeghWorkerBase } from "@meghjs/core";
import { emailQueue } from "./queues";

// TODO(megh-upgrade): getQueue() is gone: use raw() for BullMQ's Queue (outside Megh's compatibility promise). See https://meghjs.github.io/next/getting-started/upgrading-next#getqueue-and-getworker-are-gone
export const bull = emailQueue.getQueue();

@MeghWorker({ queue: "email" })
export class EmailWorker extends MeghWorkerBase {
  async process(job: Job) {
    // TODO(megh-upgrade): attemptsMade now counts the current attempt (1 on the first run): check this comparison. See https://meghjs.github.io/next/getting-started/upgrading-next#attemptsmade-counts-the-current-attempt
    if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
      // TODO(megh-upgrade): this.worker is gone from MeghWorkerBase, with no replacement. See https://meghjs.github.io/next/getting-started/upgrading-next#getqueue-and-getworker-are-gone
      console.log("last try", this.worker);
    }
  }
}
