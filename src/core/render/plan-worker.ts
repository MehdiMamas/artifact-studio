// Plans one canvas folder per message, off the main thread; see HubPlanner in hub-plan.ts.
import { parentPort } from "node:worker_threads";
import { planRender } from "./jobs.ts";
import type { Plan } from "./jobs.ts";

const empty = (): Plan => ({ jobs: [], blocked: [], findings: [], artifacts: 0, manifests: [] });

parentPort!.on("message", (m: { id: number; dir: string; prefix: string }) => {
  try {
    const plan = planRender(m.dir);
    // Findings name files relative to the planned folder; the hub's callers read them relative to the hub. The blocked frames share these objects.
    if (m.prefix) for (const f of plan.findings) f.file = m.prefix + f.file;
    parentPort!.postMessage({ id: m.id, plan });
  } catch (e) {
    // The folder went away mid-plan (offloaded, renamed): it has no plan now.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") parentPort!.postMessage({ id: m.id, plan: empty() });
    else parentPort!.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) });
  }
});
