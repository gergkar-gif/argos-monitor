/**
 * Cloudflare Worker Cron Trigger for Argos Monitor.
 *
 * GitHub Actions' native `schedule:` cron drops or delays runs on busy repos.
 * This Worker fires on Cloudflare's SLA-backed cron schedule and dispatches
 * `daily.yml` (every 6h: 04/10/16/22 UTC) and `alerts.yml` (hourly) via the
 * GitHub Actions `workflow_dispatch` API, skipping dispatch if a run is
 * already queued/in-progress or succeeded recently.
 *
 * Required Worker secret:
 *   GITHUB_DISPATCH_TOKEN  — fine-grained PAT with `Actions: Read & Write` on gergkar-gif/argos-monitor
 */

const REPO = "gergkar-gif/argos-monitor";
const API = `https://api.github.com/repos/${REPO}/actions/workflows`;

function ghHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "argos-monitor-cron-worker",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
}

async function shouldSkip(workflow, minGapMinutes, token) {
  const res = await fetch(`${API}/${workflow}/runs?branch=main&per_page=3`, {
    headers: ghHeaders(token),
  });
  if (!res.ok) return false;
  const data = await res.json();
  const now = Date.now();
  for (const run of data.workflow_runs || []) {
    if (run.status === "queued" || run.status === "in_progress") {
      return `already ${run.status} (run ${run.id})`;
    }
    if (run.conclusion === "success") {
      const ageMin = (now - Date.parse(run.created_at)) / 60000;
      if (ageMin < minGapMinutes) {
        return `recent success ${Math.round(ageMin)}m ago (run ${run.id})`;
      }
    }
  }
  return false;
}

async function dispatch(workflow, minGapMinutes, env) {
  const token = env.GITHUB_DISPATCH_TOKEN;
  if (!token) {
    console.error("Missing GITHUB_DISPATCH_TOKEN secret");
    return;
  }
  const skip = await shouldSkip(workflow, minGapMinutes, token);
  if (skip) {
    console.log(`Skipping ${workflow}: ${skip}`);
    return;
  }
  const res = await fetch(`${API}/${workflow}/dispatches`, {
    method: "POST",
    headers: ghHeaders(token),
    body: JSON.stringify({ ref: "main" }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Dispatch ${workflow} failed (${res.status}): ${body}`);
  }
  console.log(`Dispatched ${workflow} on main`);
}

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === "0 4,10,16,22 * * *") {
      ctx.waitUntil(dispatch("daily.yml", 180, env));
    } else if (event.cron === "12 * * * *") {
      ctx.waitUntil(dispatch("alerts.yml", 45, env));
    }
  },
};
