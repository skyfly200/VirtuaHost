// Runs before the build on Netlify (netlify.toml). With background jobs off (BACKGROUND_JOBS is not "on"),
// it removes the scheduled function netlify/functions/tick.mts from this build, so the deploy has no
// schedule and Netlify makes no calls for it. Turning them on: set BACKGROUND_JOBS=on in Netlify's
// environment variables and redeploy. Outside a Netlify build (no NETLIFY=true) it changes nothing.
import { existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const on = ["on", "true", "1", "yes"].includes((process.env.BACKGROUND_JOBS ?? "").trim().toLowerCase());
const tick = fileURLToPath(new URL("../netlify/functions/tick.mts", import.meta.url));

if (on) {
  console.log("background jobs: on (tick runs every minute)");
} else if (process.env.NETLIFY !== "true") {
  console.log("background jobs: off, but this is not a Netlify build, so nothing was removed");
} else if (existsSync(tick)) {
  rmSync(tick);
  console.log("background jobs: off (BACKGROUND_JOBS is not \"on\"); tick.mts left out of this deploy, so nothing is scheduled");
} else {
  console.log("background jobs: off");
}
