// The viewer's event stream (src/web/api.ts): frames that finished before the stream opened must not stay grey.
import { afterEach, describe, expect, it } from "vitest";
import { api, keepPrev, mergeRenders } from "../src/web/api.ts";

class FakeES {
  static last: FakeES;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeES.last = this;
  }
  addEventListener() {}
  close() {}
}
const real = globalThis.EventSource;
afterEach(() => {
  globalThis.EventSource = real;
});

describe("viewer events", () => {
  it("asks for a fresh snapshot on the first open, not only after a drop", () => {
    globalThis.EventSource = FakeES as unknown as typeof EventSource;
    const got: string[] = [];
    api({ owner: "local", repo: "hub", repoId: 1 }).events((e) => got.push(e.type));
    FakeES.last.onopen?.();
    expect(got).toEqual(["reset"]);
    FakeES.last.onerror?.();
    FakeES.last.onopen?.();
    expect(got).toEqual(["reset", "reset"]);
  });

  it("a refetched snapshot does not turn a finished frame back to queued", () => {
    const now = new Map([
      ["a", { status: "ok", png: "new" }],
      ["b", { status: "queued" }],
      ["c", { status: "ok", png: "old" }],
    ]);
    const fresh = new Map([
      ["a", { status: "queued" }],
      ["b", { status: "ok", png: "b1" }],
      ["c", { status: "ok", png: "c2" }],
      ["d", { status: "queued" }],
    ]);
    expect(Object.fromEntries(mergeRenders(now, fresh))).toEqual({ a: { status: "ok", png: "new" }, b: { status: "ok", png: "b1" }, c: { status: "ok", png: "c2" }, d: { status: "queued" } });
  });

  it("keepPrev keeps the last good image when a render event says queued or failed", () => {
    const ok = { status: "ok" as const, png: "p1", key: "k1" };
    expect(keepPrev(ok, { status: "queued" })).toEqual({ status: "queued", prev: { png: "p1", key: "k1" } });
    const q = keepPrev(ok, { status: "queued" });
    expect(keepPrev(q, { status: "failed" }).prev).toEqual({ png: "p1", key: "k1" });
    expect(keepPrev(undefined, { status: "queued" })).toEqual({ status: "queued" });
    expect(keepPrev(q, { status: "ok", png: "p2" })).toEqual({ status: "ok", png: "p2" });
  });
});
