// Plans one canvas folder per message, off the main thread; see HubPlanner in hub-plan.ts.
import { parentPort } from "node:worker_threads";
import { planRender } from "./jobs.ts";

parentPort!.on("message", (m: { id: number; dir: string; prefix: string; noScripts?: boolean }) => {
  try {
    const plan = planRender(m.dir, { noScripts: m.noScripts });
    // Findings name files relative to the planned folder; the hub's callers read them relative to the hub. The blocked frames share these objects.
    if (m.prefix) for (const f of plan.findings) f.file = m.prefix + f.file;
    parentPort!.postMessage({ id: m.id, plan });
  } catch (e) {
    // A folder that vanished mid-plan is an error too: the planner keeps the previous plan, and a folder really gone is dropped by its next refresh.
    parentPort!.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) });
  }
});
