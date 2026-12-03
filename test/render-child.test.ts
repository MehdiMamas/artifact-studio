// A render process killed in the middle of a job (#74): the job fails once, is queued again by the attempts logic, and runs in a fresh process.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { openDb } from "../src/core/db/db.ts";
import { enqueue, startWorker } from "../src/core/db/jobs.ts";
import { forked } from "../src/core/render/backend.ts";
import { ContentStore } from "../src/core/store/store.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-child-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

it("restarts the render process and retries the job after the process is killed mid-render", async () => {
  const root = join(tmp, "art");
  mkdirSync(join(root, "pages/p"), { recursive: true });
  writeFileSync(join(root, "pages/p/f.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><h1>Hello</h1></body></html>`);
  const data = join(tmp, "data");
  mkdirSync(data);
  const db = openDb(join(data, "studio.db"));
  new ContentStore(join(data, "store"));
  db.prepare("INSERT INTO repos (id, owner, name, defaultBranch, private, state) VALUES (1, 'o', 'r', 'main', 0, 'ready')").run();
  const backend = forked(data);
  const pids: number[] = [];
  const frame = { root, pageId: "p", frame: { id: "f", title: "f", src: "f.html", x: 0, y: 0, w: 400, h: 300 } };
  enqueue(db, { kind: "render", key: "k", repoId: 1, priority: 3 });
  const worker = startWorker(
    db,
    {
      render: async () => {
        const run = backend.render(frame, { repoId: 1, treeSha: "t" });
        pids.push(backend.pid!()!);
        if (pids.length === 1) setTimeout(() => process.kill(pids[0]!, "SIGKILL"), 100); // starting Chromium takes longer than 100 ms
        await run;
      },
    },
    { idleMs: 200 },
  );
  try {
    let row: { state: string; attempts: number } | undefined;
    for (const end = Date.now() + 60_000; Date.now() < end; ) {
      row = db.prepare("SELECT state, attempts FROM jobs WHERE key = 'k'").get() as typeof row;
      if (row?.state === "done") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(row).toMatchObject({ state: "done", attempts: 2 }); // the first run died with the process, the second ran in a new one
    expect(new Set(pids).size).toBe(2);
    expect(db.prepare("SELECT COUNT(*) AS n FROM renders").get()).toEqual({ n: 1 });
  } finally {
    await worker.stop();
    await backend.close();
  }
}, 90_000);
