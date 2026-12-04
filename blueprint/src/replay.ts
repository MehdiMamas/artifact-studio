// Replays a scenario's steps inside the page: the story's play function and the Play button both call this.
export type Step = { action: "click" | "fill"; target: string; value?: string };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function find(root: ParentNode, step: Step): HTMLElement | null {
  if (step.action === "fill") return root.querySelector<HTMLElement>(`[aria-label="${CSS.escape(step.target)}"]`);
  return [...root.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === step.target || b.getAttribute("aria-label") === step.target) ?? null;
}

export async function replay(root: ParentNode, steps: Step[] = [], signal?: AbortSignal): Promise<void> {
  for (const s of steps) {
    if (signal?.aborted) return;
    let el = find(root, s);
    for (let i = 0; !el && i < 50 && !signal?.aborted; i++) { await wait(100); el = find(root, s); }
    if (signal?.aborted) return;
    if (!el) throw new Error(`step target not found: ${s.action} "${s.target}"`);
    if (s.action === "click") el.click();
    else {
      // React tracks the input's value itself, so set it through the native setter and fire a real input event.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, s.value ?? "");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await wait(0);
  }
}
