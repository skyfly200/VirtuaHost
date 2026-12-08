import type { Config } from "@netlify/functions";
import { backgroundJobsOn } from "../../lib/background.js";
import { runBackgroundTick } from "../../lib/tick.js";

// The site's background jobs (hub tick and schedules), every minute, only while BACKGROUND_JOBS=on.
// With it off, the build leaves this file out of the deploy (scripts/background-jobs.mjs), so Netlify never calls it.
export default async () => {
  if (!backgroundJobsOn()) return;
  await runBackgroundTick();
};

export const config: Config = {
  schedule: "* * * * *",
};
