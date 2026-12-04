// The one source: todos.scenarios.json. Stories, Play buttons and tests all read it through here.
import { HttpResponse, delay, http } from "msw";
import file from "../todos.scenarios.json";

export type Reply = { status?: number; body?: unknown; delayMs?: number; never?: boolean; networkError?: boolean };
export type Scenario = {
  id: string; label: string; trigger: string;
  replies: Record<string, Reply>;
  given: string; when: string; then: string;
  action: "load" | "add-blank" | "add-title";
  expectText: string;
};
export const scenarios = file.scenarios as Scenario[];

export function handlersFor(s: Scenario) {
  return Object.entries(s.replies).map(([key, r]) => {
    const [m, path] = key.split(" ") as [string, string];
    return http[m!.toLowerCase() as "get" | "post"](path, async () => {
      if (r.never) return new Promise<never>(() => {});
      if (r.delayMs) await delay(r.delayMs);
      if (r.networkError) return HttpResponse.error();
      return HttpResponse.json(r.body as never, { status: r.status ?? 200 });
    });
  });
}
