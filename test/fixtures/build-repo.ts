// Builds the fixture repository c1-c10 from the "Fixture repository" table on the Diffing frame.
// Fixed names, emails, dates and an empty git config make every commit SHA the same on every machine.
// Run: node test/fixtures/build-repo.ts <empty-dir>
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The artifact root inside the fixture repository. */
export const ROOT = "design";

interface F {
  id: string;
  title: string;
  src: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const frame = (n: number, extra: Partial<F> = {}): F => ({ id: `f${n}`, title: `Frame ${n}`, src: `frames/f${n}.html`, x: (n - 1) * 500, y: 0, w: 400, h: 300, ...extra });

// f1 and f5 use shared/tokens.css (c6 changes it); the rest carry their own colour so c6 leaves them unchanged.
const body = (n: number, indent = "  ", script = "") =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Frame ${n}</title>\n${n === 1 || n === 5 ? '<link rel="stylesheet" href="../../../shared/tokens.css">\n' : `<style>body { color: #17181A; }</style>\n`}</head>\n<body>\n<main>\n${indent}<h1>Frame ${n}</h1>\n${indent}<p>Fixture frame number ${n}.</p>\n</main>\n${script}</body>\n</html>\n`;

const TOKENS = (accent: string) => `:root { --accent: ${accent}; }\nh1 { color: var(--accent); }\n`;

/** Builds the repository in dir (must be missing or empty) and returns tag -> commit SHA. */
export function buildFixtureRepo(dir: string): Record<string, string> {
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} is not empty; give an empty or new folder.`);
  mkdirSync(dir, { recursive: true });
  let minute = 0;
  const git = (...args: string[]) => {
    const date = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
    return execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      // No user or system config: no signing, hooks, autocrlf or templates can change the objects.
      env: {
        ...process.env,
        // "/dev/null" works on Git for Windows too; os.devNull there does not.
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_DATE: date,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  };
  const put = (rel: string, text: string) => {
    const p = join(dir, ROOT, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  };
  const pageFile = join(dir, ROOT, "pages/p1/page.json");
  const page = (fn: (frames: F[]) => F[]) => {
    const frames = existsSync(pageFile) ? (JSON.parse(readFileSync(pageFile, "utf8")).frames as F[]) : [];
    put("pages/p1/page.json", `${JSON.stringify({ id: "p1", title: "Fixture page", frames: fn(frames) }, null, 2)}\n`);
  };
  const shas: Record<string, string> = {};
  const commit = (tag: string, msg: string) => {
    minute++;
    git("add", "-A");
    git("commit", "-q", "-m", `${tag}: ${msg}`);
    git("tag", tag);
    shas[tag] = git("rev-parse", "HEAD");
  };

  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");

  put("artifact.json", `${JSON.stringify({ schemaVersion: 1, id: "fixture", title: "Fixture repository", pages: ["p1"] }, null, 2)}\n`);
  put("shared/tokens.css", TOKENS("#2F4BD8"));
  for (const n of [1, 2, 3, 4, 5, 6]) put(`pages/p1/frames/f${n}.html`, body(n));
  page(() => [1, 2, 3, 4, 5, 6].map((n) => frame(n)));
  commit("c1", "create 6 frames");

  put("pages/p1/frames/f7.html", body(7));
  page((fs) => [...fs, frame(7)]);
  commit("c2", "add f7");

  rmSync(join(dir, ROOT, "pages/p1/frames/f2.html"));
  page((fs) => fs.filter((f) => f.id !== "f2"));
  commit("c3", "delete f2");

  page((fs) => fs.map((f) => (f.id === "f3" ? { ...f, x: f.x + 50 } : f)));
  commit("c4", "move f3");

  page((fs) => fs.map((f) => (f.id === "f4" ? { ...f, h: 360 } : f)));
  commit("c5", "resize f4");

  put("shared/tokens.css", TOKENS("#B3261E"));
  commit("c6", "change the accent colour used by f1 and f5");

  put("pages/p1/frames/f5.html", body(5, "    "));
  commit("c7", "re-indent f5");

  page((fs) => fs.map((f) => (f.id === "f6" ? { ...f, id: "f6b" } : f)));
  commit("c8", "rename f6 to f6b");

  git("checkout", "-q", "-b", "feature");
  put("pages/p1/frames/f8.html", body(8));
  page((fs) => [...fs, frame(8)]);
  commit("b1", "add f8 on a branch");

  git("checkout", "-q", "main");
  put("pages/p1/frames/f1.html", body(1, "  ", "<script>document.title = 'x';</script>\n"));
  commit("c9", "add a script to f1");

  minute++;
  git("merge", "-q", "--no-ff", "-m", "c10: merge feature (adds f8)", "feature");
  git("tag", "c10");
  shas.c10 = git("rev-parse", "HEAD");
  return shas;
}

if (import.meta.filename === resolve(process.argv[1] ?? "")) {
  const out = process.argv[2];
  if (!out) {
    console.error("usage: node test/fixtures/build-repo.ts <empty-dir>");
    process.exit(2);
  }
  for (const [tag, sha] of Object.entries(buildFixtureRepo(out))) console.log(`${tag} ${sha}`);
}
