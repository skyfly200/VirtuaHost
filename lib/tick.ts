// The site's one scheduled job, run by netlify/functions/tick.mts every minute while background jobs are on
// (lib/background.ts): the hub's just-in-time tick and the schedules, side by side.
// They used to be two scheduled functions (hub-tick and scheduler), which doubled Netlify's call count.
import { createLogger } from "./log.js";
import { hubDb } from "./hub/db.js";
import { netlifyAudioBlobs } from "./hub/audio.js";
import { dispatchConfigured, signSlot } from "./hub/dispatch.js";
import { createJit, createPgStore } from "./hub/jit-cjs.js";
import { runTick } from "./hub/runner.js";
import { runDueSchedules } from "./scheduler.js";

const hubLog = createLogger("hub-tick");
const scheduleLog = createLogger("scheduler");

// Expire clips nobody picked up, tidy up, and start a background run (hub-slot-background) for each slot whose time has come.
// Does nothing until DATABASE_URL (the hub's Neon database) is set.
export async function hubTick(): Promise<void> {
  const db = hubDb();
  if (!db) return;
  const base = process.env.URL ?? process.env.SITE_URL ?? "";
  if (!dispatchConfigured() || !base) {
    hubLog.warn("not dispatching: set HUB_DISPATCH_KEY (or SESSION_SECRET) and make sure the site URL is known");
    return;
  }
  try {
    const result = await runTick(
      { db, blobs: netlifyAudioBlobs(), createJit, createPgStore },
      async (slotId) => {
        const res = await fetch(new URL("/.netlify/functions/hub-slot-background", base), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slotId, sig: signSlot(slotId) }),
        });
        if (!res.ok) throw new Error(`background run not accepted: ${res.status}`);
      },
    );
    if (result.due.length || result.failed.length) hubLog.info("tick", { due: result.due.length, dispatched: result.dispatched.length, failed: result.failed.length });
  } catch (err) {
    hubLog.error("tick failed", { err });
  }
}

// Make whatever schedules are due (lib/scheduler.ts).
export async function scheduleTick(): Promise<void> {
  try {
    const result = await runDueSchedules();
    if (result.ran || result.skipped) scheduleLog.info("schedules processed", result);
  } catch (err) {
    scheduleLog.error("schedules failed", { err });
  }
}

// Both at once, so neither waits on the other inside the 30 seconds a scheduled function has; one failing does not stop the other.
export async function runBackgroundTick(): Promise<void> {
  await Promise.allSettled([hubTick(), scheduleTick()]);
}
