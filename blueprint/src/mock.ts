// In-page mock: wraps this frame's own fetch, so nothing is shared between frames (no service worker).
// shortcut: exact method + path match, no wildcards or params; upgrade to MSW's matcher if a page needs them.
import { FetchInterceptor } from "@mswjs/interceptors/fetch";

export type Mock = { method: string; path: string; status?: number; body?: unknown; delayMs?: number; network?: "offline" | "hang" };

/** Starts answering fetches from `mocks`; returns the function that stops it. Other requests pass through. */
export function installMocks(mocks: Mock[]): () => void {
  const interceptor = new FetchInterceptor();
  interceptor.on("request", async ({ request, controller }) => {
    const m = mocks.find((x) => x.method === request.method && x.path === new URL(request.url).pathname);
    if (!m) return;
    if (m.network === "hang") return new Promise<never>(() => {});
    if (m.delayMs) await new Promise((r) => setTimeout(r, m.delayMs));
    if (m.network === "offline") return controller.errorWith(new TypeError("Failed to fetch"));
    const status = m.status ?? 200;
    // 204, 205 and 304 may not carry a body, and Response.json would throw on them.
    controller.respondWith([204, 205, 304].includes(status) ? new Response(null, { status }) : Response.json(m.body ?? null, { status }));
  });
  interceptor.apply();
  return () => interceptor.dispose();
}
