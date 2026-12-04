// Run with `npm run test:unit`. Proves the one-source rule and the schema errors, on temp copies (the real files are never touched).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { toId, storyNameFromExport } from "storybook/internal/csf";
import { generate, pascal } from "../scripts/gen.mjs";
import { installMocks } from "../src/mock.ts";

const REAL = resolve(import.meta.dirname, "../scenarios");
const GEN = resolve(import.meta.dirname, "../scripts/gen.mjs");

function temp() {
  const dir = mkdtempSync(join(tmpdir(), "bp-gen-"));
  cpSync(REAL, join(dir, "in"), { recursive: true });
  return { inDir: join(dir, "in"), outDir: join(dir, "out") };
}
const edit = (file, fn) => { const d = JSON.parse(readFileSync(file, "utf8")); fn(d); writeFileSync(file, JSON.stringify(d, null, 2)); };
const read = (dir, n) => readFileSync(join(dir, n), "utf8");

test("changing one scenario changes the story, the Play button and the test", () => {
  const { inDir, outDir } = temp();
  assert.deepEqual(generate({ inDir, outDir }).errors, []);
  const before = { stories: read(outDir, "todos.stories.tsx"), plays: read(outDir, "plays.ts"), spec: read(outDir, "todos.spec.ts") };
  assert.match(before.stories, /name: "Empty"/);
  assert.match(before.plays, /"label":"Empty"/);
  assert.match(before.spec, /todos--empty play: Empty: .*then an empty message/);

  edit(join(inDir, "todos.scenarios.json"), (d) => {
    const s = d.scenarios.find((x) => x.id === "empty");
    s.label = "No todos";
    s.then = "a friendly empty hint";
    s.expect = "Add your first todo";
  });
  assert.deepEqual(generate({ inDir, outDir }).errors, []);
  const after = { stories: read(outDir, "todos.stories.tsx"), plays: read(outDir, "plays.ts"), spec: read(outDir, "todos.spec.ts"), wall: read(outDir, "wall/todos.html") };

  assert.match(after.stories, /name: "No todos"/); // the wall tile
  assert.doesNotMatch(after.stories, /name: "Empty"/);
  assert.match(after.plays, /"label":"No todos"/); // the Play button
  assert.doesNotMatch(after.plays, /"label":"Empty"/);
  assert.match(after.spec, /todos--empty play: No todos: .*then a friendly empty hint/); // the test title
  assert.match(after.spec, /getByText\("Add your first todo"/); // the test assertion
  assert.doesNotMatch(after.spec, /Nothing to do yet/);
  assert.match(after.wall, /then a friendly empty hint/);
  // the other scenarios did not move
  assert.match(after.stories, /name: "Server error"/);
});

test("story and test ids are <page>--<id>", () => {
  const { inDir, outDir } = temp();
  generate({ inDir, outDir });
  assert.match(read(outDir, "todos.spec.ts"), /iframe\.html\?id=todos--server-error/);
  assert.match(read(outDir, "login.spec.ts"), /iframe\.html\?id=login--wrong-password/);
  assert.match(read(outDir, "todos.stories.tsx"), /export const ServerError: Story/);
});

test("a bad file fails with file and JSON path, and nothing is written", () => {
  const { inDir, outDir } = temp();
  edit(join(inDir, "todos.scenarios.json"), (d) => { d.scenarios[1].mock[0].status = "ok"; });
  const { errors, files } = generate({ inDir, outDir });
  assert.deepEqual(files, []);
  assert.ok(errors.some((e) => e.startsWith("todos.scenarios.json: /scenarios/1/mock/0/status ")), errors.join("\n"));
  assert.equal(existsSync(join(outDir, "todos.stories.tsx")), false);
});

test("a mock needs a status unless it is a network failure, and fill needs a value", () => {
  const { inDir, outDir } = temp();
  edit(join(inDir, "todos.scenarios.json"), (d) => {
    delete d.scenarios[0].mock[0].status;
    d.scenarios[8].steps[0] = { action: "fill", target: "New todo" };
  });
  const { errors } = generate({ inDir, outDir });
  assert.ok(errors.some((e) => e.includes("/scenarios/0/mock/0") && e.includes("status")), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes("/scenarios/8/steps/0") && e.includes("value")), errors.join("\n"));
});

test("duplicate ids fail, naming both places", () => {
  const { inDir, outDir } = temp();
  edit(join(inDir, "login.scenarios.json"), (d) => { d.scenarios[2].id = "ideal"; });
  const { errors } = generate({ inDir, outDir });
  assert.deepEqual(errors, ['login.scenarios.json: /scenarios/2/id duplicate id "ideal" (first at /scenarios/0)']);
});

test("the same id on two different pages is fine", () => {
  const { inDir, outDir } = temp();
  assert.deepEqual(generate({ inDir, outDir }).errors, []); // todos and login both have "ideal" and "offline"
});

test("a page must match its file name and have a component", () => {
  const { inDir, outDir } = temp();
  edit(join(inDir, "login.scenarios.json"), (d) => { d.page = "signin"; });
  assert.ok(generate({ inDir, outDir }).errors.some((e) => e.startsWith('login.scenarios.json: /page "signin" must equal')));
  const t2 = temp();
  cpSync(join(t2.inDir, "login.scenarios.json"), join(t2.inDir, "ghost.scenarios.json"));
  edit(join(t2.inDir, "ghost.scenarios.json"), (d) => { d.page = "ghost"; });
  assert.ok(generate(t2).errors.some((e) => e.startsWith("ghost.scenarios.json: /page no component at")));
});

test("the CLI exits 1 and prints file:path on a bad file", () => {
  const { inDir, outDir } = temp();
  edit(join(inDir, "login.scenarios.json"), (d) => { d.scenarios[0].extra = 1; });
  const r = spawnSync(process.execPath, [GEN, "--in", inDir, "--out", outDir], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /login\.scenarios\.json: \/scenarios\/0 must NOT have additional properties \(extra\)/);
});

test("a page slug with a digit segment still generates valid imports", () => {
  const { inDir, outDir } = temp();
  const src = join(tmpdir(), `bp-src-${Date.now()}`);
  mkdirSync(join(src, "pages"), { recursive: true });
  writeFileSync(join(src, "pages", "step-2.tsx"), "export default () => null;");
  for (const p of ["todos", "login"]) cpSync(resolve(import.meta.dirname, `../src/pages/${p}.tsx`), join(src, "pages", `${p}.tsx`));
  cpSync(join(inDir, "login.scenarios.json"), join(inDir, "step-2.scenarios.json"));
  edit(join(inDir, "step-2.scenarios.json"), (d) => { d.page = "step-2"; });
  assert.deepEqual(generate({ inDir, outDir, src }).errors, []);
  const plays = read(outDir, "plays.ts");
  assert.doesNotMatch(plays, /import \w*-/);
  assert.match(plays, /"step-2": P\d/);
});

test("reserved ids, one-letter segments and status below 200 are rejected", () => {
  const { inDir, outDir } = temp();
  edit(join(inDir, "login.scenarios.json"), (d) => { d.scenarios[0].id = "page"; d.scenarios[1].id = "meta"; d.scenarios[2].id = "a-b"; d.scenarios[3].mock[0].status = 100; });
  const { errors } = generate({ inDir, outDir });
  for (const p of ["/scenarios/0/id", "/scenarios/1/id", "/scenarios/2/id", "/scenarios/3/mock/0/status"]) assert.ok(errors.some((e) => e.includes(p)), `${p}\n${errors.join("\n")}`);
});

test("every real scenario id becomes the Storybook story id <page>--<id>", () => {
  for (const f of ["todos", "login"]) {
    for (const s of JSON.parse(readFileSync(join(REAL, `${f}.scenarios.json`), "utf8")).scenarios)
      assert.equal(toId(f, storyNameFromExport(pascal(s.id))), `${f}--${s.id}`);
  }
});

test("generate leaves files it did not write, and removes its own stale ones", () => {
  const { inDir, outDir } = temp();
  generate({ inDir, outDir });
  writeFileSync(join(outDir, "mine.spec.ts"), "// hand written\n");
  writeFileSync(join(outDir, "gone.spec.ts"), "// GENERATED by scripts/gen.mjs from gone\n");
  generate({ inDir, outDir });
  assert.equal(existsSync(join(outDir, "mine.spec.ts")), true);
  assert.equal(existsSync(join(outDir, "gone.spec.ts")), false);
});

test("a mocked 204 answers with no body instead of throwing", async () => {
  const off = installMocks([{ method: "DELETE", path: "/api/x", status: 204 }, { method: "GET", path: "/api/y", status: 200, body: { a: 1 } }]);
  try {
    const r = await fetch("http://localhost/api/x", { method: "DELETE" });
    assert.equal(r.status, 204);
    assert.equal(await r.text(), "");
    assert.deepEqual(await (await fetch("http://localhost/api/y")).json(), { a: 1 });
  } finally { off(); }
});
