// The forked backend's failure paths (#74), with a fake child so no process is started.
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

const kids: (EventEmitter & { send: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> })[] = [];
vi.mock("node:child_process", () => ({
  fork: () => {
    const c = Object.assign(new EventEmitter(), { send: vi.fn((_m: unknown, cb?: (e: Error | null) => void) => cb?.(null)), kill: vi.fn() });
    c.kill.mockImplementation(() => void c.emit("exit", null, "SIGKILL"));
    kids.push(c);
    return c;
  },
}));
const { forked } = await import("../src/core/render/backend.ts");
const job = { root: "/x", pageId: "p", frame: { id: "f", title: "f", src: "f.html", x: 0, y: 0, w: 1, h: 1 } };
const at = { repoId: 1, treeSha: "t" };

describe("forked render backend", () => {
  it("forks again after a failed fork (error, no exit) and rejects the waiting call", async () => {
    const b = forked("/d");
    const first = b.render(job, at);
    kids[0]!.emit("error", new Error("spawn failed"));
    await expect(first).rejects.toThrow("spawn failed");
    const second = b.render(job, at);
    expect(kids).toHaveLength(2);
    kids[1]!.emit("message", { id: 2, ok: true, value: "r" });
    await expect(second).resolves.toBe("r");
  });

  it("kills a child that never answers, so the call fails and the job is retried", async () => {
    const b = forked("/d", { renderMs: 30 });
    const n = kids.length;
    await expect(b.render(job, at)).rejects.toThrow("exited (SIGKILL)");
    expect(kids[n]!.kill).toHaveBeenCalledWith("SIGKILL");
  });

  it("asks for the engine id once and keeps it", async () => {
    const b = forked("/d");
    const n = kids.length;
    const first = b.engineId();
    kids[n]!.emit("message", { id: 1, ok: true, value: "eng" });
    expect(await first).toBe("eng");
    expect(await b.engineId()).toBe("eng");
    expect(kids[n]!.send).toHaveBeenCalledTimes(1);
  });
});
