// .puml -> SVG with the pinned PlantUML jar, SANDBOX security profile (no includes outside, no URLs).
import { childEnv } from "../child-env.ts";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const PLANTUML_VERSION = "1.2026.10";
const JAR_URL = `https://github.com/plantuml/plantuml/releases/download/v${PLANTUML_VERSION}/plantuml-mit-${PLANTUML_VERSION}.jar`;
const JAR_SHA256 = "30a66b81a16127fd3ec560992f31964fe9ae3f1233c614ef4558a4558a21489e";
const TIMEOUT_MS = 10_000;

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Path of the pinned jar: STUDIO_PLANTUML_JAR, else the user cache (downloaded once, checked by SHA-256). */
export async function plantumlJar(): Promise<string> {
  const env = process.env.STUDIO_PLANTUML_JAR;
  const path = env ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "artifact-studio", `plantuml-mit-${PLANTUML_VERSION}.jar`);
  if (existsSync(path)) {
    // An override is the caller's choice; the cached copy must still match the pin.
    if (env || sha256(readFileSync(path)) === JAR_SHA256) return path;
  }
  if (env) throw new Error(`STUDIO_PLANTUML_JAR points to ${env}, which does not exist.`);
  const res = await fetch(JAR_URL);
  if (!res.ok) throw new Error(`PlantUML download failed: HTTP ${res.status} from ${JAR_URL}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (sha256(buf) !== JAR_SHA256) throw new Error(`PlantUML jar from ${JAR_URL} does not match the pinned SHA-256.`);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(`${path}.part`, buf);
  renameSync(`${path}.part`, path);
  return path;
}

export type PumlResult = { ok: true; svg: Buffer } | { ok: false; line?: number; message: string; crashed?: boolean };

/** Compiles one diagram. A syntax or include error comes back with the tool's line (V021). */
export async function compilePuml(source: string): Promise<PumlResult> {
  const jar = await plantumlJar();
  return new Promise((done) => {
    const p = spawn(
      "java",
      ["-DPLANTUML_SECURITY_PROFILE=SANDBOX", "-Djava.awt.headless=true", "-jar", jar, "--svg", "--pipe", "--no-error-image"],
      { stdio: ["pipe", "pipe", "pipe"], env: childEnv() },
    );
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill("SIGKILL");
    }, TIMEOUT_MS);
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => err.push(d));
    p.on("error", (e) => {
      clearTimeout(timer);
      done({ ok: false, crashed: true, message: `PlantUML could not start (${e.message}); install Java 17 or newer.` });
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      const text = Buffer.concat(err).toString("utf8").trim();
      if (timedOut) return done({ ok: false, crashed: true, message: `PlantUML took over ${TIMEOUT_MS / 1000} s; simplify the diagram.` });
      if (code === 0) return done({ ok: true, svg: Buffer.concat(out) });
      // stderr is "ERROR\n<line>\n<message>..." or contains "Error line N".
      const m = /Error line (\d+)/.exec(text) ?? /^ERROR\r?\n(\d+)/.exec(text);
      const msg = text.split(/\r?\n/).find((l) => l && l !== "ERROR" && !/^\d+$/.test(l) && !/^Error line/.test(l)) ?? `exit code ${code}`;
      done({ ok: false, line: m ? Number(m[1]) : undefined, message: `PlantUML: ${msg}`, crashed: code !== 200 && !m });
    });
    p.stdin.end(source);
  });
}
