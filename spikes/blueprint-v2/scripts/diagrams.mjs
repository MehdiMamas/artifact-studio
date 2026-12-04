// Renders the same two diagrams with PlantUML (the pinned jar, same SANDBOX flags as src/core/render/plantuml.ts)
// and Mermaid (mermaid-cli, offline headless Chrome). Prints time, size and click-through link count.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const jar = process.env.STUDIO_PLANTUML_JAR ?? join(homedir(), ".cache/artifact-studio/plantuml-mit-1.2026.10.jar");
const out = new URL("../dist/diagrams/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const here = new URL("../diagrams/", import.meta.url).pathname;
const links = (svg) => (svg.match(/<a[ >]/g) ?? []).length;

for (const name of ["c4", "seq"]) {
  let t = performance.now();
  try {
    execFileSync("java", ["-DPLANTUML_SECURITY_PROFILE=SANDBOX", "-Djava.awt.headless=true", "-jar", jar, "--svg", "-o", out, `${here}${name}.puml`], { stdio: ["ignore", "inherit", "inherit"] });
    const f = `${out}${name}.svg`;
    console.log(`plantuml ${name}: ${Math.round(performance.now() - t)} ms, ${statSync(f).size} B, ${links(readFileSync(f, "utf8"))} links`);
  } catch (e) { console.log(`plantuml ${name}: FAILED ${String(e.message).split("\n")[0]}`); }

  t = performance.now();
  try {
    const f = `${out}${name}-mmd.svg`;
    execFileSync("npx", ["mmdc", "-i", `${here}${name}.mmd`, "-o", f, "-q", "-p", new URL("./puppeteer.json", import.meta.url).pathname], { stdio: ["ignore", "inherit", "inherit"] });
    console.log(`mermaid  ${name}: ${Math.round(performance.now() - t)} ms, ${statSync(f).size} B, ${links(readFileSync(f, "utf8"))} links`);
  } catch (e) { console.log(`mermaid  ${name}: FAILED ${String(e.message).split("\n")[0]}`); }
}
