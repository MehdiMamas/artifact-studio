// E1: render the 12 fixture templates N times each and print one PNG hash per frame; exits 1 if a frame gave two hashes.
// The CI workflow runs this on two runners and compares their output.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { planRender } from "../src/core/render/jobs.ts";
import { Renderer, sha256 } from "../src/core/render/render.ts";

const runs = Number(process.argv[2] ?? 20);
const dir = mkdtempSync(join(tmpdir(), "e1-"));
writeFixture(dir, 12);
const { jobs } = planRender(dir);
const r = new Renderer({ concurrency: 1 });
let bad = 0;
try {
  for (const job of jobs) {
    const hashes = new Set<string>();
    for (let k = 0; k < runs; k++) {
      const { result, png } = await r.renderFrame(job);
      if (!k && job === jobs[0]) console.log(`engine ${result.engine}`);
      hashes.add(png && result.status !== "failed" ? sha256(png) : `failed:${result.diagnostics.map((d) => d.code).join(",")}`);
    }
    if (hashes.size > 1) bad++;
    console.log(`${job.pageId}/${job.frame.id} ${[...hashes].join(" ")}`);
  }
} finally {
  await r.close();
}
console.error(`${jobs.length} frames x ${runs} renders, ${bad} not deterministic`);
process.exit(bad || jobs.length !== 12 ? 1 : 0);
