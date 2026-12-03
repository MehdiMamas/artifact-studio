// Read-only parity check: plans a hub folder once with planRender (the whole folder) and once with HubPlanner (per canvas, in a worker),
// and fails when the jobs, blocked frames, manifests or findings differ. Findings compare as a sorted multiset.
// Usage: node scripts/plan-parity.ts [hub-dir]   (default ~/studio-hub)
import { homedir } from "node:os";
import { join } from "node:path";
import { HubPlanner } from "../src/core/render/hub-plan.ts";
import { planRender } from "../src/core/render/jobs.ts";

const dir = process.argv[2] ?? join(homedir(), "studio-hub");
const key = (x: unknown) => JSON.stringify(x);
const sorted = (a: unknown[]) => a.map(key).sort();

let t = performance.now();
const old = planRender(dir);
const tOld = performance.now() - t;
t = performance.now();
const p = new HubPlanner(dir);
await p.ready();
const next = p.plan();
const tNew = performance.now() - t;
p.close();

const diff = (name: string, a: unknown[], b: unknown[], ordered: boolean) => {
  const x = ordered ? a.map(key) : sorted(a), y = ordered ? b.map(key) : sorted(b);
  const bad = x.length !== y.length || x.some((v, i) => v !== y[i]);
  console.log(`${bad ? "DIFF" : "same"}  ${name}: ${a.length} vs ${b.length}`);
  if (bad) {
    const ys = new Set(y), xs = new Set(x);
    for (const v of x.filter((v) => !ys.has(v)).slice(0, 3)) console.log("  only old:", v.slice(0, 300));
    for (const v of y.filter((v) => !xs.has(v)).slice(0, 3)) console.log("  only new:", v.slice(0, 300));
  }
  return bad;
};

const bad = [
  diff("jobs", old.jobs, next.jobs, false),
  diff("blocked", old.blocked, next.blocked, false),
  diff("manifests (in order)", old.manifests, next.manifests, true),
  diff("findings (multiset)", old.findings, next.findings, false),
  old.artifacts !== next.artifacts,
].some(Boolean);
console.log(`artifacts: ${old.artifacts} vs ${next.artifacts}`);
console.log(`planRender ${tOld.toFixed(0)} ms (main thread), HubPlanner ${tNew.toFixed(0)} ms (worker)`);
console.log(bad ? "PARITY FAILED" : "PARITY OK");
process.exit(bad ? 1 : 0);
