import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backgroundJobsOn } from "../../lib/background.js";

describe("backgroundJobsOn", () => {
  it("is off unless BACKGROUND_JOBS says on", () => {
    expect(backgroundJobsOn({})).toBe(false);
    expect(backgroundJobsOn({ BACKGROUND_JOBS: "" })).toBe(false);
    expect(backgroundJobsOn({ BACKGROUND_JOBS: "off" })).toBe(false);
    expect(backgroundJobsOn({ BACKGROUND_JOBS: "on" })).toBe(true);
    expect(backgroundJobsOn({ BACKGROUND_JOBS: " TRUE " })).toBe(true);
    expect(backgroundJobsOn({ BACKGROUND_JOBS: "1" })).toBe(true);
  });
});

// The build step: off leaves the scheduled function out of a Netlify build, so nothing is scheduled.
describe("scripts/background-jobs.mjs", () => {
  const run = (env: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "bgjobs-"));
    mkdirSync(join(dir, "scripts")); mkdirSync(join(dir, "netlify/functions"), { recursive: true });
    cpSync("scripts/background-jobs.mjs", join(dir, "scripts/background-jobs.mjs"));
    cpSync("netlify/functions/tick.mts", join(dir, "netlify/functions/tick.mts"));
    const base = { ...process.env };
    delete base.BACKGROUND_JOBS; delete base.NETLIFY;
    execFileSync(process.execPath, [join(dir, "scripts/background-jobs.mjs")], { env: { ...base, ...env } });
    return existsSync(join(dir, "netlify/functions/tick.mts"));
  };
  it("removes the tick from a Netlify build when off", () => expect(run({ NETLIFY: "true" })).toBe(false));
  it("keeps it when on", () => expect(run({ NETLIFY: "true", BACKGROUND_JOBS: "on" })).toBe(true));
  it("changes nothing outside a Netlify build", () => expect(run({})).toBe(true));
});
