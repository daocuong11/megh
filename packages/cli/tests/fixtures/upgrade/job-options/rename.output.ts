import type { Job, JobOptions } from "@meghjs/core";

export const defaults: JobOptions = { attempts: 3 };

export function describeJob(job: Job, opts: JobOptions) {
  return `${job.name} ${opts.attempts}`;
}
