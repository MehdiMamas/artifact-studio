// Run with `npm run test:unit`. A canvas's HTML frames become scenario files that gen.mjs accepts, one story per frame.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { convert, scenarioId, split } from "../scripts/frames-to-scenarios.mjs";
import { generate } from "../scripts/gen.mjs";

function canvas() {
  const dir = mkdtempSync(join(tmpdir(), "bp-frames-"));
  const frames = join(dir, "pages/screens/frames");
  mkdirSync(frames, { recursive: true });
  for (const n of ["rider-home-desktop", "rider-home-offline-phone", "solo"]) writeFileSync(join(frames, `${n}.html`), `<!doctype html><title>${n} title</title><p>${n}</p>`);
  writeFileSync(join(dir, "pages/screens/page.json"), JSON.stringify({ id: "screens", sections: [{ id: "rider", title: "Rider app" }], frames: [{ id: "a", src: "frames/rider-home-desktop.html", section: "rider" }] }));
  return dir;
}

test("names split into screen, state and size; ids are valid words", () => {
  assert.deepEqual(split("director-devices-assign-desktop"), { screen: "director-devices", state: ["assign"], size: "desktop" });
  assert.deepEqual(split("rider-home"), { screen: "rider-home", state: [], size: "" });
  assert.equal(split("solo").screen, "other");
  assert.equal(scenarioId(["404"]), "four-zero-four");
  assert.equal(scenarioId(["m", "active", "buttons"]), "mactive-buttons");
});

test("3 frames -> 2 scenario files, 3 scenarios, the unsplit one under other", () => {
  const { files, other } = convert(canvas(), ["screens"]);
  assert.deepEqual(Object.keys(files).sort(), ["other.scenarios.json", "rider-home.scenarios.json"]);
  assert.deepEqual(other, ["solo"]);
  const home = files["rider-home.scenarios.json"];
  assert.deepEqual(home.scenarios.map((s) => s.id), ["default-desktop", "offline-phone"]);
  assert.equal(home.journey, "Rider app");
  assert.equal(home.scenarios[0].frame, "pages/screens/frames/rider-home-desktop.html");
  assert.equal(home.scenarios[0].expect, "rider-home-desktop title");
});

test("gen.mjs accepts them: one story per frame showing that frame, no spec, no component needed", () => {
  const c = canvas();
  const inDir = mkdtempSync(join(tmpdir(), "bp-in-"));
  const outDir = mkdtempSync(join(tmpdir(), "bp-out-"));
  for (const [n, d] of Object.entries(convert(c, ["screens"]).files)) writeFileSync(join(inDir, n), JSON.stringify(d));
  const r = generate({ inDir, outDir, canvas: c });
  assert.deepEqual(r.errors, []);
  const story = readFileSync(join(outDir, "rider-home.stories.tsx"), "utf8");
  assert.match(story, /export const OfflinePhone: Story/);
  assert.match(story, /src="\/_studio\/canvas\/pages\/screens\/frames\/rider-home-offline-phone\.html"/);
  assert.equal(existsSync(join(outDir, "rider-home.spec.ts")), false);
  assert.doesNotMatch(readFileSync(join(outDir, "plays.ts"), "utf8"), /rider-home/);
});

test("each framed scenario carries the git blob sha of its frame, and it changes with the file", () => {
  // The canvas is a subfolder of the repository: git resolves stdin paths from the repository top, so a relative path would miss the frame.
  const top = mkdtempSync(join(tmpdir(), "bp-repo-"));
  execFileSync("git", ["init", "-q"], { cwd: top });
  const c = join(top, "sub/canvas");
  cpSync(canvas(), c, { recursive: true });
  const f = join(c, "pages/screens/frames/rider-home-desktop.html");
  const sha = () => convert(c, ["screens"]).files["rider-home.scenarios.json"].scenarios[0].frameSha;
  assert.equal(sha(), execFileSync("git", ["hash-object", f], { encoding: "utf8" }).trim());
  const before = sha();
  writeFileSync(f, "<title>changed</title>");
  assert.notEqual(sha(), before);
});

test("gen.mjs needs --canvas when any page has frames", () => {
  const inDir = mkdtempSync(join(tmpdir(), "bp-in-"));
  for (const [n, d] of Object.entries(convert(canvas(), ["screens"]).files)) writeFileSync(join(inDir, n), JSON.stringify(d));
  const r = generate({ inDir, outDir: mkdtempSync(join(tmpdir(), "bp-out-")) });
  assert.ok(r.errors.some((e) => e.includes("--canvas")), r.errors.join("\n"));
  assert.deepEqual(r.files, []);
});

test("a frame that is missing, or a page mixing frames and plain scenarios, fails", () => {
  const c = canvas();
  const inDir = mkdtempSync(join(tmpdir(), "bp-in-"));
  const files = convert(c, ["screens"]).files;
  files["rider-home.scenarios.json"].scenarios[0].frame = "pages/screens/frames/gone.html";
  for (const [n, d] of Object.entries(files)) writeFileSync(join(inDir, n), JSON.stringify(d));
  assert.ok(generate({ inDir, outDir: mkdtempSync(join(tmpdir(), "bp-out-")), canvas: c }).errors.some((e) => e.includes("no file pages/screens/frames/gone.html")));
  delete files["rider-home.scenarios.json"].scenarios[0].frame;
  writeFileSync(join(inDir, "rider-home.scenarios.json"), JSON.stringify(files["rider-home.scenarios.json"]));
  assert.ok(generate({ inDir, outDir: mkdtempSync(join(tmpdir(), "bp-out-")), canvas: c }).errors.some((e) => e.includes("all frames or none")));
});

test("a canvas with no frames converts to nothing and does not call git", () => {
  const dir = mkdtempSync(join(tmpdir(), "bp-none-")); // not a repository: git hash-object would fail here
  mkdirSync(join(dir, "pages/p/frames"), { recursive: true });
  assert.deepEqual(convert(dir, ["p"]), { files: {}, other: [] });
});

test("a frame name Studio would not serve fails gen.mjs", () => {
  const c = canvas();
  const inDir = mkdtempSync(join(tmpdir(), "bp-in-"));
  const files = convert(c, ["screens"]).files;
  files["rider-home.scenarios.json"].scenarios[0].frame = "pages/screens/frames/.hidden.html";
  for (const [n, d] of Object.entries(files)) writeFileSync(join(inDir, n), JSON.stringify(d));
  assert.ok(generate({ inDir, outDir: mkdtempSync(join(tmpdir(), "bp-out-")), canvas: c }).errors.some((e) => e.includes("would not serve")));
});
