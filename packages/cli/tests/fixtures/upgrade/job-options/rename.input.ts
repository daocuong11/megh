import type { Job, JobsOptions } from "@meghjs/core";

export const defaults: JobsOptions = { attempts: 3 };

export function describeJob(job: Job, opts: JobsOptions) {
  return `${job.name} ${opts.attempts}`;
}
