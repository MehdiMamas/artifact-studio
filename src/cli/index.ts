#!/usr/bin/env node
import { existsSync, readdirSync } from "node:fs";
import { parseArgs } from "node:util";
import { writeFixture } from "../core/fixture/generate.ts";
import { validate } from "../core/format/validate.ts";

const usage = "usage: studio validate [path] [--json] [--base <git-rev>]\n       studio fixture --frames <N> [out-dir]";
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

if (cmd !== "validate") {
  console.error(usage);
  process.exit(2);
}

const { values, positionals } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: { json: { type: "boolean" }, base: { type: "string" } },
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
