// The site's background jobs (the hub tick and the schedules) are off unless BACKGROUND_JOBS=on.
//
// Netlify counts every call to a scheduled function, even one that returns at once, so switching them off
// has to remove the schedule itself: scripts/background-jobs.mjs leaves netlify/functions/tick.mts out of
// the deploy when this is off, and Netlify then never calls it. The check in tick.mts is a second guard
// (for `netlify dev`, and a deploy made without the build step). Change it in Netlify's environment
// variables and redeploy. The UI shows the state (GET /api/options -> features.backgroundJobs).
export function backgroundJobsOn(env: Record<string, string | undefined> = process.env): boolean {
  return ["on", "true", "1", "yes"].includes((env.BACKGROUND_JOBS ?? "").trim().toLowerCase());
}
