// Validator V001-V020; V021 (PlantUML syntax) is raised by the renderer, src/core/render/plantuml.ts; V022 (typographic quote in font-family) by scan.ts and for the font kit here.
import { Ajv2020 } from "ajv/dist/2020.js";
import { childEnv } from "../child-env.ts";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { curlyFonts, endScanRun, realInside, realMemo, realRoots, scanFrame, statOf } from "./scan.ts";
import type { Artifact, Finding, Frame, Page, Severity } from "./types.ts";

const SCHEMA_DIR = resolve(import.meta.dirname, "../../../schema");
const ajv = new Ajv2020({ allErrors: true });
const schema = (n: string) => JSON.parse(readFileSync(join(SCHEMA_DIR, n), "utf8"));
const checkArtifact = ajv.compile(schema("artifact.v1.json"));
const checkPage = ajv.compile(schema("page.v1.json"));

const EXTS = new Set([".html", ".md", ".svg", ".puml"]);
const SOURCE_MAX = 2 * 1024 * 1024;
const JSON_MAX = 1024 * 1024;
const SKIP_DIRS = new Set([".git", "node_modules"]);

const posix = (p: string) => p.split(sep).join("/");

/** Every file under dir, skipping .git and node_modules (a hub has hundreds of thousands of git objects). */
export function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), out);
    } else out.push(join(dir, e.name));
  }
  return out;
}

const git = (cwd: string, ...args: string[]) => {
  try {
    return execFileSync("git", args, { cwd, env: childEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
};

export interface Options {
  /** Git revision to compare against for V018 (the parent commit). Off when unset. */
  base?: string;
}

export function validate(rootDir: string, opts: Options = {}): { findings: Finding[]; artifacts: number } {
  if (opts.base?.startsWith("-")) throw new Error(`--base "${opts.base}" must be a git revision, not an option.`);
  try {
    return run(rootDir, opts);
  } finally {
    // Kept only for the length of one run, also when it throws: the same checks guard paths in the long-running server.
    realRoots.clear();
    realMemo.map = undefined;
    realMemo.stats = undefined;
    endScanRun(resolve(rootDir));
  }
}

function run(rootDir: string, opts: Options): { findings: Finding[]; artifacts: number } {
  const top = resolve(rootDir);
  realRoots.clear();
  realMemo.map = new Map();
  realMemo.stats = new Map();
  const findings: Finding[] = [];
  const rel = (abs: string) => posix(relative(top, abs));
  const add = (
    code: string,
    severity: Severity,
    abs: string,
    message: string,
    extra: { line?: number; page?: string; frameId?: string } = {},
  ) => findings.push({ code, severity, file: rel(abs), ...extra, message });

  // Reads and parses a manifest; V001 on bad JSON (message carries line and column).
  const readJson = (abs: string, root: string, page?: string): unknown => {
    try {
      if (!realInside(root, abs)) {
        add("V014", "error", abs, "File resolves outside the artifact root through a link; keep it inside.", { page });
        return undefined;
      }
      if (statSync(abs).size > JSON_MAX) {
        add("V001", "error", abs, "Not valid JSON: file is over 1 MB; shrink it.", { page });
        return undefined;
      }
      return JSON.parse(readFileSync(abs, "utf8").replace(/^﻿/, ""));
    } catch (e) {
      const msg = (e as Error).message;
      const m = /line (\d+) column (\d+)/.exec(msg);
      add("V001", "error", abs, `Not valid JSON${m ? ` at line ${m[1]}, column ${m[2]}` : ""}: ${msg}. Fix the syntax.`, {
        line: m ? Number(m[1]) : undefined,
        page,
      });
      return undefined;
    }
  };

  // Schema errors become V003, one finding each.
  const schemaErrors = (
    fn: typeof checkArtifact | typeof checkPage,
    data: unknown,
    abs: string,
    page?: string,
  ): boolean => {
    if (fn(data)) return false;
    for (const e of fn.errors ?? []) {
      const prop = e.keyword === "additionalProperties" ? ` "${e.params.additionalProperty}"` : "";
      const fm = /^\/frames\/(\d+)/.exec(e.instancePath);
      const fid = fm ? ((data as Page).frames?.[Number(fm[1])] as Frame | undefined)?.id : undefined;
      add("V003", "error", abs, `${e.instancePath || "/"}${prop}: ${e.keyword === "additionalProperties" ? "unknown field; remove it" : e.message}.`, {
        page,
        frameId: typeof fid === "string" ? fid : undefined,
      });
    }
    return true;
  };

  const manifests = walk(top)
    .filter((f) => f.endsWith(`${sep}artifact.json`))
    .sort();
  const roots = manifests.map(dirname);

  type Loaded = { root: string; manifest: string; data: Artifact };
  const loaded: Loaded[] = [];
  for (const manifest of manifests) {
    const root = dirname(manifest);
    // V020: an artifact root inside another artifact root.
    if (roots.some((r) => r !== root && root.startsWith(r + sep))) {
      add("V020", "error", manifest, "This artifact root is inside another artifact root; move it out or delete it.");
      continue;
    }
    const data = readJson(manifest, root) as Artifact | undefined;
    if (data === undefined) continue;
    const sv = (data as Partial<Artifact> | null)?.schemaVersion;
    if (sv !== 1) {
      add("V002", "error", manifest, `schemaVersion is ${sv === undefined ? "missing" : JSON.stringify(sv)}; this reader supports 1 only. Set "schemaVersion": 1.`);
      continue;
    }
    if (schemaErrors(checkArtifact, data, manifest)) continue;
    loaded.push({ root, manifest, data });
  }

  // V004: two artifacts share an id (reported on the later ones).
  const seenIds = new Set<string>();
  for (const a of loaded) {
    if (seenIds.has(a.data.id)) {
      add("V004", "error", a.manifest, `Artifact id "${a.data.id}" is already used by another artifact in this repository; rename it.`);
      a.data.pages = [];
    }
    seenIds.add(a.data.id);
  }

  const framesOf = new Map<Loaded, Set<string>>();
  for (const a of loaded) {
    if (a.data.fonts !== undefined) {
      const kit = resolve(a.root, a.data.fonts);
      const r = relative(a.root, kit);
      if (r === ".." || r.startsWith(`..${sep}`) || isAbsolute(a.data.fonts)) add("V014", "error", a.manifest, `fonts "${a.data.fonts}" resolves outside the artifact root; keep it inside.`);
      else if (!statOf(kit)?.isFile()) add("V016", "error", a.manifest, `fonts "${a.data.fonts}" points to a file that does not exist; add the file or fix the path.`);
      else if (!realInside(a.root, kit)) add("V014", "error", a.manifest, `fonts "${a.data.fonts}" resolves outside the artifact root through a link; keep it inside.`);
      else for (const h of curlyFonts(readFileSync(kit, "utf8"))) add(h.code, "error", kit, h.message, { line: h.line });
    }
    const seenPages = new Set<string>();
    for (const pid of a.data.pages) {
      if (seenPages.has(pid)) {
        add("V004", "error", a.manifest, `Page id "${pid}" is listed twice in pages; list each page once.`, { page: pid });
        continue;
      }
      seenPages.add(pid);
      validatePage(a, pid);
    }
  }

  // Every frame file of every page of the artifact: a link may open a frame of another page (#57). A page that cannot be read adds none; its own check reports it.
  function artifactFrames(a: Loaded): Set<string> {
    let out = framesOf.get(a);
    if (!out) {
      out = new Set();
      for (const pid of a.data.pages) {
        const dir = join(a.root, "pages", pid);
        try {
          for (const f of (JSON.parse(readFileSync(join(dir, "page.json"), "utf8")) as Page).frames ?? []) if (typeof f?.src === "string") out.add(resolve(dir, f.src));
        } catch {
          /* unreadable page.json */
        }
      }
      framesOf.set(a, out);
    }
    return out;
  }

  function validatePage(a: Loaded, pid: string) {
    const pageDir = join(a.root, "pages", pid);
    const pageFile = join(pageDir, "page.json");
    if (!existsSync(pageFile)) {
      add("V005", "error", a.manifest, `Page "${pid}" is listed but pages/${pid}/page.json is missing; add it or remove the page from pages.`, { page: pid });
      return;
    }
    const page = readJson(pageFile, a.root, pid) as Page | undefined;
    if (page === undefined || schemaErrors(checkPage, page, pageFile, pid)) return;
    if (page.id !== pid) {
      add("V005", "error", pageFile, `Page id "${page.id}" must equal its folder name "${pid}".`, { page: pid });
      return;
    }
    let blocked = false;
    const sectionIds = new Set<string>();
    for (const s of page.sections ?? []) {
      // Spec gap: duplicate section ids have no code of their own; reported as V003.
      if (sectionIds.has(s.id)) {
        add("V003", "error", pageFile, `/sections: id "${s.id}" is used twice; section ids must be unique.`, { page: pid });
        blocked = true;
      }
      sectionIds.add(s.id);
    }
    const ids = new Set<string>();
    for (const f of page.frames) {
      if (ids.has(f.id)) {
        add("V006", "error", pageFile, `Frame id "${f.id}" is used twice; ids must be unique in the page.`, { page: pid, frameId: f.id });
        blocked = true;
      }
      ids.add(f.id);
    }
    if (blocked) return;

    const abs = (f: Frame) => resolve(pageDir, f.src);
    const frameFiles = new Set(page.frames.map(abs));
    const linkable = artifactFrames(a);
    const bySrc = new Map<string, Frame[]>();
    for (const f of page.frames) bySrc.set(abs(f), [...(bySrc.get(abs(f)) ?? []), f]);
    const usedSections = new Set<string>();

    for (const f of page.frames) {
      const ctx = { page: pid, frameId: f.id };
      const file = abs(f);
      const err = (code: string, message: string, line?: number) => add(code, "error", file, message, { ...ctx, line });
      if (f.section !== undefined) {
        usedSections.add(f.section);
        if (!sectionIds.has(f.section)) add("V010", "error", pageFile, `Frame "${f.id}" uses section "${f.section}", which is not defined in sections; define it or fix the name.`, ctx);
      }
      if ((bySrc.get(file) ?? []).length > 1)
        add("V009", "error", pageFile, `Frame "${f.id}" shares src "${f.src}" with another frame; give each frame its own file.`, ctx);
      if (!EXTS.has(extname(file).toLowerCase())) {
        add("V015", "error", pageFile, `Frame "${f.id}" has unsupported extension "${extname(file)}"; use .html, .md, .svg or .puml.`, ctx);
        continue;
      }
      const r = relative(a.root, file);
      if (r === ".." || r.startsWith(`..${sep}`)) {
        add("V014", "error", pageFile, `Frame "${f.id}" src "${f.src}" resolves outside the artifact root; keep it inside.`, ctx);
        continue;
      }
      const st = statOf(file);
      if (!st?.isFile()) {
        add("V007", "error", pageFile, `Frame "${f.id}" src "${f.src}" does not exist; add the file or fix src.`, ctx);
        continue;
      }
      if (!realInside(a.root, file)) {
        add("V014", "error", pageFile, `Frame "${f.id}" src "${f.src}" resolves outside the artifact root through a link; keep it inside.`, ctx);
        continue;
      }
      if (st.size > SOURCE_MAX) {
        err("V017", `Frame source is over 2 MB; split it or shrink it.`);
        continue;
      }
      for (const h of scanFrame({ root: a.root, file, frameFiles: linkable, scripts: f.scripts ?? a.data.scripts })) {
        if (!h.file) err(h.code, h.message, h.line);
        // A hit in shared CSS is the same finding for every frame that links it: reported once, at the CSS file.
        else if (!findings.some((x) => x.code === h.code && x.file === rel(h.file!) && x.line === h.line)) add(h.code, "error", h.file, h.message, { line: h.line });
      }
    }

    // V008: file under frames/ that no frame references.
    const framesDir = join(pageDir, "frames");
    if (existsSync(framesDir))
      for (const f of walk(framesDir))
        if (!frameFiles.has(f)) add("V008", "warning", f, "File is not referenced by any frame in page.json; add a frame or delete it.", { page: pid });

    // V019: section defined but used by no frame.
    for (const s of page.sections ?? [])
      if (!usedSections.has(s.id)) add("V019", "warning", pageFile, `Section "${s.id}" is used by no frame; remove it or assign frames.`, { page: pid });

    // V011: overlapping rectangles (strict).
    for (let i = 0; i < page.frames.length; i++)
      for (let j = i + 1; j < page.frames.length; j++) {
        const p = page.frames[i]!;
        const q = page.frames[j]!;
        if (p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h)
          add("V011", "warning", pageFile, `Frame "${q.id}" overlaps frame "${p.id}" on the canvas; move one of them.`, { page: pid, frameId: q.id });
      }

    // V018: removed id and added id with the same source blob, against opts.base.
    if (opts.base) {
      const old = git(a.root, "show", `${opts.base}:./pages/${pid}/page.json`);
      if (old) {
        let before: Page | undefined;
        try {
          before = JSON.parse(old) as Page;
          if (!Array.isArray(before?.frames)) before = undefined;
        } catch {
          /* old commit invalid: nothing to compare */
        }
        const blobOf = (f: Frame) => git(a.root, "rev-parse", `${opts.base}:./pages/${pid}/${f.src}`);
        const removed = (before?.frames ?? []).filter((f) => !ids.has(f.id));
        for (const f of page.frames) {
          if ((before?.frames ?? []).some((b) => b.id === f.id)) continue;
          const blob = existsSync(abs(f)) ? git(a.root, "hash-object", abs(f)) : undefined;
          const twin = blob && removed.find((r) => blobOf(r) === blob);
          if (twin)
            add("V018", "warning", pageFile, `Frame "${f.id}" has the same source as removed frame "${twin.id}"; if this is a rename, keep the old id so history stays joined.`, { page: pid, frameId: f.id });
        }
      }
    }
  }

  return { findings, artifacts: loaded.length };
}
