import { type Dirent, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { convert, convertFrame, frameId, type Ctx } from "../scripts/blueprint-to-artifact.ts";
import { validate } from "../src/core/format/validate.ts";

const board = (inner: string, helmet = "<style>.a{color:red}</style>") =>
  `<!doctype html><x-dc><helmet><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X">${helmet}</helmet>${inner}</x-dc><script src="./support.js"></script>`;
const ctx = (): Ctx => ({ page: "v1", ids: new Map([["v1-Cover.dc.html", "cover"]]), saveAsset: () => "../../../shared/img/x.png", stats: { kept: 0, dropped: 0, handlers: 0, images: 0 } });

describe("frameId", () => {
  it("drops the page prefix and splits camel case", () => {
    expect(frameId("v2-ScreenSignIn.dc.html")).toBe("screen-sign-in");
    expect(frameId("v1-ErSchema.dc.html")).toBe("er-schema");
    expect(frameId("v1-IA.dc.html")).toBe("ia");
    expect(frameId("v1-SeqGitHub.dc.html")).toBe("seq-git-hub");
  });
});

describe("convertFrame", () => {
  it("keeps same-page frame links, parks every other link in data-href, leaves escaped code text alone", () => {
    const c = ctx();
    const out = convertFrame(
      board(`<div><a href="v1-Cover.dc.html#x">c</a><a href="v2-Cover.dc.html">other page</a><a href="https://e.com/a?b=1&amp;c=2">ext</a><code>&lt;a href="x.html"&gt;</code></div>`),
      "T",
      c,
    );
    expect(out).toContain('href="cover.html#x"');
    expect(out).toContain('data-href="v2-Cover.dc.html"');
    expect(out).toContain('data-href="https://e.com/a?b=1&amp;c=2"');
    expect(out).toContain('&lt;a href="x.html"&gt;');
    expect(out).not.toMatch(/<script|googleapis|x-dc|helmet/);
    expect(c.stats).toMatchObject({ kept: 1, dropped: 2 });
  });

  it("removes on* handlers, fills template values with the start state, refuses unknown ones", () => {
    const html = convertFrame(board(`<div onPointerDown="{{ down }}" style="clip-path:inset(0 0 0 {{ clip }})">{{ posText }}</div>`), "T", ctx());
    expect(html).toContain('<div style="clip-path:inset(0 0 0 50%)">50% before · 50% after</div>');
    expect(() => convertFrame(board(`<p>{{ nope }}</p>`), "T", ctx())).toThrow(/nope/);
  });

  it("keeps the link look of parked links and rewords the Cover's invitation to try the divider", () => {
    const out = convertFrame(board(`<h3>The one interaction to try</h3><p>Open the <a href="v1-Cover.dc.html">working before / after divider</a>: two stationary images, one vertical line, dragging only moves the clip. It is a prototype inside this canvas, not the product.</p><a href="https://e.com">e</a>`), "T", ctx());
    expect(out).toContain(":where(a[data-href]){color:LinkText;text-decoration:underline");
    expect(out).toContain("<h3>The one interaction in the original canvas</h3>");
    expect(out).toContain('<a href="cover.html">before / after divider</a> frame: two stationary images and one vertical line, shown at its 50% start state');
    expect(out).not.toContain("dragging only moves");
  });

  it("moves big inline images to shared files and hides url( in prose from the CSS scan", () => {
    const c = ctx();
    const big = `data:image/png;base64,${"A".repeat(30_000)}`;
    const out = convertFrame(board(`<img src="${big}"><p>go(authoriseUrl(state))</p><span style="background:url(${big})">s</span>`), "T", c);
    expect(out).not.toContain("base64");
    expect(out).toContain('src="../../../shared/img/x.png"');
    expect(out).toContain("authoriseUrl&#40;state)");
    expect(c.stats.images).toBe(2);
  });
});

describe("the product blueprint", () => {
  const tmp = mkdtempSync(join(tmpdir(), "bp-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  it("converts to an artifact with no error finding, and the committed one is what the script makes", () => {
    const src = resolve(import.meta.dirname, "../docs/blueprint/project");
    const r = convert(src, join(tmp, "a"));
    const canvas = JSON.parse(readFileSync(join(src, "canvas.json"), "utf8"));
    expect(r.frames).toBe(Object.keys(canvas.boards).length + r.pumls);
    expect(r.pumls).toBe(4);
    const v = validate(join(tmp, "a"));
    expect(v.artifacts).toBe(1);
    expect(v.findings.filter((f) => f.severity === "error")).toEqual([]);
    // Every file of the committed folder, byte for byte; the failure names the path (re-run `npm run blueprint` after a blueprint edit).
    const committed = resolve(import.meta.dirname, "../docs/blueprint/artifact");
    const files = (d: string) => (readdirSync(d, { recursive: true, withFileTypes: true }) as Dirent[]).filter((e) => e.isFile()).map((e) => relative(d, join(e.parentPath, e.name)).replaceAll("\\", "/")).sort();
    const made = files(join(tmp, "a"));
    expect(made).toEqual(files(committed));
    for (const f of made) if (!readFileSync(join(tmp, "a", f)).equals(readFileSync(join(committed, f)))) expect.fail(`docs/blueprint/artifact/${f} differs from what scripts/blueprint-to-artifact.ts makes`);
  }, 60_000);

  it("takes another artifact id, and never wipes a folder that is not an earlier output", () => {
    const src = resolve(import.meta.dirname, "../docs/blueprint/project");
    convert(src, join(tmp, "b"), "gait-ink");
    expect(JSON.parse(readFileSync(join(tmp, "b", "artifact.json"), "utf8")).id).toBe("gait-ink");
    expect(() => convert(src, join(tmp, "c"), "Bad Id")).toThrow(/artifact id/);
    mkdirSync(join(tmp, "keep"));
    writeFileSync(join(tmp, "keep", "notes.txt"), "mine");
    expect(() => convert(src, join(tmp, "keep"))).toThrow(/not empty/);
    expect(readFileSync(join(tmp, "keep", "notes.txt"), "utf8")).toBe("mine");
  }, 60_000);
});
