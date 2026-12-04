#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { backup, openDb } from "../core/db/db.ts";
import { gc } from "../core/db/gc.ts";
import { writeFixture } from "../core/fixture/generate.ts";
import { validate } from "../core/format/validate.ts";
import { planRender, renderErrors } from "../core/render/jobs.ts";
import { ContentStore } from "../core/store/store.ts";
import { buildApp } from "../server/app.ts";
import { diskUsed } from "../server/disk.ts";
import { stderr } from "../server/log.ts";
import { createStudioMcp } from "../mcp/server.ts";

const usage = "usage: studio validate [path] [--json] [--render] [--base <git-rev>]\n       studio render [path] [--out <dir>] [--json]\n       studio export <path> --page <id> --format pdf|zip|pptx --out <file> [--artifact <id>] [--data <dir>]\n       studio fixture --frames <N> [out-dir]\n       studio gc [--data <dir>] [--json]\n       studio serve [path] [--port <N>] [--data <dir>] [--allow-host <name>]...\n       studio new <name> [--hub <dir>]\n       studio invite <owner/name-canvas> <login> [--role viewer|commenter|editor] [--force] [--remove]\n       studio people <owner/name-canvas>\n       studio join <owner/name-canvas> [--hub <dir>]\n       studio migrate [--hub <old-hub>] [--owner <login>] [--apply]\n       studio mcp [path] [--port <N>] [--data <dir>] [--read-only]\n       studio server [--port <N>] [--host <addr>] [--data <dir>]";
const [cmd, ...rest] = process.argv.slice(2);

if (cmd === "fixture") {
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { frames: { type: "string" } } });
  const n = Number(values.frames);
  const out = positionals[0] ?? `fixture-${values.frames}`;
  // Never write into a folder that already holds something.
  if (existsSync(out) && readdirSync(out).length) {
    console.error(`studio: ${out} is not empty; give an empty or new folder.`);
    process.exit(2);
  }
  try {
    writeFixture(out, n);
  } catch (e) {
    console.error(`studio: ${(e as Error).message}\n${usage}`);
    process.exit(2);
  }
  console.log(`wrote ${n} frame(s) to ${out}`);
  process.exit(0);
}

if (cmd === "gc") {
  const { values } = parseArgs({ args: rest, options: { data: { type: "string" }, json: { type: "boolean" } } });
  const data = values.data ?? "data";
  if (!existsSync(join(data, "studio.db"))) {
    console.error(`studio: no ${join(data, "studio.db")}; give the data folder with --data.`);
    process.exit(2);
  }
  const db = openDb(join(data, "studio.db"));
  try {
    const r = await gc(db, new ContentStore(join(data, "store")), Date.now(), () => diskUsed(data));
    console.log(values.json ? JSON.stringify(r) : `removed ${r.renders} render(s), ${r.files} store file(s) (${(r.bytes / 1e6).toFixed(1)} MB), ${r.jobs} finished job(s)`);
  } finally {
    db.close();
  }
  process.exit(0);
}

if (cmd === "backup") {
  // A consistent copy of the database while the server runs; an existing target file is replaced.
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { data: { type: "string" } } });
  const data = values.data ?? process.env.STUDIO_DATA ?? "data";
  if (!positionals[0] || !existsSync(join(data, "studio.db"))) {
    console.error(`studio: usage: studio backup <file> [--data <dir>]; needs ${join(data, "studio.db")}.`);
    process.exit(2);
  }
  const db = openDb(join(data, "studio.db"));
  try {
    backup(db, resolve(positionals[0]));
  } finally {
    db.close();
  }
  console.log(`wrote ${resolve(positionals[0])}`);
  process.exit(0);
}

if (cmd === "server") {
  // Server mode: GitHub sign-in and many people's repositories. Settings come from the environment (see deploy/README.md); no secret is a flag.
  const { values } = parseArgs({ args: rest, options: { port: { type: "string" }, host: { type: "string" }, data: { type: "string" } } });
  const port = Number(values.port ?? 7420);
  const { loadConfig } = await import("../server/github/config.ts");
  const { buildServerApp } = await import("../server/github/app.ts");
  let cfg: ReturnType<typeof loadConfig>;
  try {
    cfg = loadConfig();
  } catch (e) {
    console.error(`studio: ${(e as Error).message}`);
    process.exit(2);
  }
  const data = values.data ?? process.env.STUDIO_DATA ?? join(homedir(), ".artifact-studio", "server");
  mkdirSync(data, { recursive: true });
  const webDir = join(import.meta.dirname, "../../dist/web");
  const { app, close } = await buildServerApp({ data, cfg, version: (JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf8")) as { version: string }).version, webDir: existsSync(webDir) ? webDir : undefined, background: true, trustProxy: process.env.STUDIO_TRUST_PROXY === "1" });
  await app.listen({ host: values.host ?? "127.0.0.1", port });
  console.log(`studio: server mode at ${cfg.publicUrl} (listening on ${values.host ?? "127.0.0.1"}:${port})`);
  const stop = () => void close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await new Promise(() => {});
}

if (cmd === "new") {
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { hub: { type: "string" } } });
  const name = positionals[0] ?? "";
  const { createCanvas, listCanvases, nameOk, whoami } = await import("../core/git/repo.ts");
  if (!nameOk(name)) {
    console.error(`studio: a canvas name is lowercase letters, digits and dashes.\n${usage}`);
    process.exit(2);
  }
  const hub = resolve(values.hub ?? join(homedir(), "studio-hub"));
  try {
    const me = await whoami();
    const dir = await createCanvas(hub, me, name, await listCanvases(me), undefined);
    console.log(`studio: created ${me}/${name}-canvas at ${dir}`);
  } catch (e) {
    console.error(`studio: ${(e as Error).message.split("\n")[0]}`);
    process.exit(1);
  }
  process.exit(0);
}

if (cmd === "invite" || cmd === "people" || cmd === "join") {
  // Invitations (#85): the canvas repository's GitHub collaborators, through the gh login already on this machine.
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { role: { type: "string" }, remove: { type: "boolean" }, force: { type: "boolean" }, hub: { type: "string" } } });
  const P = await import("../core/git/people.ts");
  const [repo, login] = cmd === "join" ? [positionals[0], ""] : [positionals[0], positionals[1]];
  const role = values.role as import("../core/git/people.ts").Role | undefined;
  try {
    if (!repo || (cmd === "invite" && !login)) throw new Error(`usage: ${cmd === "invite" ? "studio invite <owner/name-canvas> <login> [--role viewer|commenter|editor] [--force] [--remove]" : cmd === "people" ? "studio people <owner/name-canvas>" : "studio join <owner/name-canvas> [--hub <dir>]"}`);
    if (cmd === "people") {
      const list = await P.people(repo);
      for (const p of list.people) console.log(`${p.login}\t${p.role}${p.pending ? "\t(invited, not accepted)" : ""}`);
      if (list.invitesNote) console.log(`(${list.invitesNote})`);
      const mine = await P.pending();
      if (mine.length) console.log(`\nwaiting for you:\n${mine.map((i) => `${i.repo}\t${i.role}\tfrom ${i.inviter}`).join("\n")}`);
    } else if (cmd === "invite" && values.remove) {
      await P.remove(repo, login!);
      console.log(`studio: removed ${login} from ${repo}`);
    } else if (cmd === "invite") {
      const r = await P.invite(repo, login!, role, undefined, values.force);
      console.log(`studio: ${r.state === "invited" ? `invited ${login} to ${repo} as ${r.role}; they accept it in Studio or with: studio join ${repo}` : `${login} is already a collaborator; role is now ${r.role}`}`);
    } else {
      console.log(`studio: joined ${repo} at ${join(resolve(values.hub ?? join(homedir(), "studio-hub")), await P.join(resolve(values.hub ?? join(homedir(), "studio-hub")), repo))}`);
    }
  } catch (e) {
    console.error(`studio: ${(e as Error).message.split("\n")[0]}`);
    process.exit(e instanceof Error && e.message.startsWith("usage") ? 2 : 1);
  }
  process.exit(0);
}

if (cmd === "migrate") {
  // One-time: split the old one-repository hub into one private <owner>/<id>-canvas repository per canvas. Dry run unless --apply.
  const { values } = parseArgs({ args: rest, options: { hub: { type: "string" }, owner: { type: "string" }, apply: { type: "boolean" } } });
  const { plan, render, apply } = await import("../core/git/migrate.ts");
  const { whoami } = await import("../core/git/repo.ts");
  const hub = resolve(values.hub ?? join(homedir(), "studio-hub"));
  try {
    const p = await plan(hub, values.owner ?? (await whoami()));
    console.log(render(p, !!values.apply));
    if (values.apply) {
      const res = await apply(hub, p);
      console.log(`studio: migrated ${res.done.length} canvases${res.skippedTags.length ? `; tags left behind: ${res.skippedTags.join(", ")}` : ""}. ${hub} is unchanged.`);
      for (const m of res.refused) console.error(`studio: refused ${m}`);
      if (res.refused.length) process.exit(1);
    }
  } catch (e) {
    console.error(`studio: ${(e as Error).message}`);
    process.exit(1);
  }
  process.exit(0);
}

if (cmd === "serve" || cmd === "mcp") {
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { port: { type: "string" }, data: { type: "string" }, "allow-host": { type: "string", multiple: true }, "read-only": { type: "boolean" } } });
  const dir = resolve(positionals[0] ?? ".");
  const allowHosts = values["allow-host"] ?? [];
  const port = Number(values.port ?? 7420);
  if (!existsSync(dir) || !Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`studio: no such directory or bad port.\n${usage}`);
    process.exit(2);
  }
  // One data folder per served folder, so two projects never share a database.
  const data = values.data ?? join(homedir(), ".artifact-studio", `${basename(dir)}-${createHash("sha1").update(dir).digest("hex").slice(0, 8)}`);
  mkdirSync(data, { recursive: true });
  const webDir = join(import.meta.dirname, "../../dist/web");
  if (!existsSync(webDir)) console.error("studio: warning: the viewer is not built (dist/web is missing), so only the API answers; run npm run build.");
  if (cmd === "mcp") {
    // MCP over stdio: stdout carries the protocol, so everything else goes to stderr.
    const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
    // A serve of this folder on the port (e.g. the login agent) is the one studio: requests and links go to it, and this
    // process neither listens nor runs jobs, so many sessions never hold the port or share the job queue.
    const at = `http://127.0.0.1:${port}`;
    // A busy serve answers late (not never): wait 5 s, and when it only timed out while the port still accepts connections, it is the serve, so stay remote.
    const held = () => new Promise<boolean>((ok) => {
      const so = connect({ host: "127.0.0.1", port }, () => (so.destroy(), ok(true)));
      so.setTimeout(1000, () => (so.destroy(), ok(false)));
      so.on("error", () => ok(false));
    });
    const isServe = () => fetch(`${at}/api/local`, { signal: AbortSignal.timeout(5000) })
      .then((r) => r.json() as Promise<{ dir?: string }>)
      .then((j) => j.dir === resolve(dir));
    const running = await isServe().catch((e: Error) => (e.name === "TimeoutError" ? held().then((h) => h && isServe().catch(() => true)) : false)); // held and still silent after a second try: stay remote, tool calls fall back to this process's own studio
    let origin = running ? at : "";
    const mcp = await createStudioMcp({ dir, data, webDir, origin: () => origin, remote: running ? at : undefined, readOnly: values["read-only"] || process.env.STUDIO_MCP_READ_ONLY === "1" });
    if (!running) {
      // shortcut: with no serve running this process is the studio; a serve started later then shares the database with it.
      const listen = (p: number) => mcp.studio.app.listen({ host: "127.0.0.1", port: p });
      // A free port unless one was asked for: taking the serve's port while it restarts would lock the real serve
      // (and its --allow-host names) out until this session ends.
      await (values.port ? listen(port).catch(() => listen(0)) : listen(0));
      const a = mcp.studio.app.server.address();
      origin = `http://127.0.0.1:${typeof a === "object" && a ? a.port : port}`;
    }
    console.error(`studio: MCP on stdio for ${dir}; links at ${origin}`);
    await serveStdio(mcp.make);
    const stop = () => void mcp.close().then(() => process.exit(0));
    process.stdin.on("end", stop);
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    await new Promise(() => {});
  }
  const { app, close } = await buildApp({ dir, data, webDir, log: stderr, allowHosts, prerender: true, requireOrigin: true, background: true }); // stderr, so a `serve` log never mixes with output a script reads
  await app.listen({ host: "127.0.0.1", port });
  const addr = app.server.address();
  console.log(`studio: serving ${dir} at http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}`);
  const stop = () => void close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await new Promise(() => {});
}

if (cmd === "export") {
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { page: { type: "string" }, format: { type: "string" }, out: { type: "string" }, artifact: { type: "string" }, data: { type: "string" } } });
  const [{ exportPage }, { FORMATS }] = await Promise.all([import("../core/export/export.ts"), import("../core/export/run.ts")]);
  const format = values.format as keyof typeof FORMATS;
  const dir = positionals[0] ?? ".";
  if (!Object.hasOwn(FORMATS, format) || !values.page || !values.out || !existsSync(dir)) {
    console.error(`studio: export needs an existing folder, --page, --format pdf|zip|pptx and --out.\n${usage}`);
    process.exit(2);
  }
  const plan = planRender(dir);
  const ids = [...new Set(plan.manifests.map((m) => m.art.id))];
  const art = values.artifact ?? (ids.length === 1 ? ids[0] : undefined);
  if (!art || !ids.includes(art)) {
    console.error(`studio: ${art ? `no artifact ${art}` : "the folder holds more than one artifact; give --artifact"} (found: ${ids.join(", ") || "none"}).`);
    process.exit(2);
  }
  const jobs = plan.jobs.filter((j) => j.artifact === art && j.pageId === values.page);
  const stopped = plan.blocked.filter((b) => b.artifact === art && b.page === values.page);
  if (!jobs.length || stopped.length) {
    console.error(`studio: ${stopped.length ? `${stopped.length} frame(s) of page ${values.page} fail validation (${stopped.map((b) => b.frameId).join(", ")}); run studio validate` : `no frames on page ${values.page}`}.`);
    process.exit(1);
  }
  const { Renderer } = await import("../core/render/render.ts"); // only export and render load Playwright
  const r = new Renderer();
  // A server that gives up on this export sends SIGTERM: close Chromium first, so no browser is left behind.
  process.once("SIGTERM", () => void r.close().finally(() => process.exit(143)));
  const db = values.data && existsSync(join(values.data, "studio.db")) ? openDb(join(values.data, "studio.db")) : undefined;
  try {
    const bytes = await exportPage({ jobs, format, renderer: r, cache: db && { db, cs: new ContentStore(join(values.data!, "store")) }, onWarn: (m) => console.error(`studio: warning: ${m}`) });
    writeFileSync(values.out, bytes);
    console.log(`studio: wrote ${values.out} (${jobs.length} frame(s), ${(bytes.length / 1e3).toFixed(0)} kB)`);
  } catch (e) {
    console.error(`studio: ${(e as Error).message.split("\n")[0]}`);
    process.exit(1);
  } finally {
    db?.close();
    await r.close();
  }
  process.exit(0);
}

if (cmd === "render") {
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { out: { type: "string" }, json: { type: "boolean" } } });
  const dir = positionals[0] ?? ".";
  if (!existsSync(dir)) {
    console.error(`studio: no such directory: ${dir}`);
    process.exit(2);
  }
  const out = values.out ?? "renders";
  const plan = planRender(dir);
  const { Renderer } = await import("../core/render/render.ts"); // only `studio render` loads Playwright
  const r = new Renderer({ outDir: out });
  const t0 = performance.now();
  const results = [...plan.blocked];
  try {
    results.push(
      ...(await r.renderAll(plan.jobs, (x) => {
        if (!values.json) console.error(`${x.status === "ok" ? "ok    " : "failed"} ${x.page}/${x.frameId} ${x.ms} ms, ${x.diagnostics.length} diagnostic(s)`);
      })),
    );
  } finally {
    await r.close();
  }
  // Errors with no page stop a whole artifact before any frame is planned; they still fail the run.
  const stopped = plan.findings.filter((f) => f.severity === "error" && !f.page);
  const failed = results.filter((x) => x.status === "failed").length;
  const empty = plan.artifacts === 0 && !stopped.length;
  if (values.json) console.log(JSON.stringify({ engine: r.engine, frames: results.length, failed, stopped, out, results }, null, 2));
  else {
    for (const f of stopped) console.log(`error ${f.code} ${f.file}${f.line ? `:${f.line}` : ""} ${f.message}`);
    for (const x of results) {
      for (const f of x.findings) console.log(`error ${f.code} ${f.file}${f.line ? `:${f.line}` : ""} ${f.message}`);
      for (const d of x.diagnostics) console.log(`${d.measured === false ? "note " : d.kind === "objective" ? "error" : "check"} ${d.code} ${x.page}/${x.frameId}${d.line ? ` line ${d.line}` : ""} ${d.message}`);
    }
    console.log(empty ? "no artifact.json found" : `${results.length} frame(s), ${failed} failed, in ${Math.round(performance.now() - t0)} ms; engine ${r.engine || "not started"}${r.engine.startsWith("local-") ? " (unpinned)" : ""}; images in ${out}`);
  }
  process.exit(failed > 0 || stopped.length || empty ? 1 : 0);
}

if (cmd !== "validate") {
  console.error(usage);
  process.exit(2);
}

const { values, positionals } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: { json: { type: "boolean" }, base: { type: "string" }, render: { type: "boolean" } },
});
const dir = positionals[0] ?? ".";
if (!existsSync(dir)) {
  console.error(`studio: no such directory: ${dir}`);
  process.exit(2);
}

let result: ReturnType<typeof validate>;
try {
  result = validate(dir, { base: values.base });
} catch (e) {
  console.error(`studio: ${(e as Error).message}`);
  process.exit(2);
}
const { findings, artifacts } = result;
if (values.render && artifacts > 0) {
  // Render errors fail the run (fonts D006/D017, timeouts D013, crashes D016, any frame that did not render); frames with static errors are blocked and already listed.
  const { Renderer } = await import("../core/render/render.ts");
  const r = new Renderer();
  try {
    for (const x of await r.renderAll(planRender(dir).jobs)) {
      findings.push(...renderErrors(x));
    }
  } finally {
    await r.close();
  }
}
const errors = findings.filter((f) => f.severity === "error").length;
const warnings = findings.length - errors;
// An empty run is a failure: a typo in the path must not look like a pass.
const empty = artifacts === 0 && findings.length === 0;

if (values.json) {
  console.log(JSON.stringify({ artifacts, errors, warnings, findings }, null, 2));
} else {
  for (const f of findings) console.log(`${f.severity} ${f.code} ${f.file}${f.line ? `:${f.line}` : ""} ${f.message}`);
  console.log(empty ? "no artifact.json found" : `${artifacts} artifact(s), ${errors} error(s), ${warnings} warning(s)`);
}
process.exit(errors > 0 || empty ? 1 : 0);
