# Plan: Blueprint v2 — see every screen, play the app, know why

Status: proposed. Nothing gets built until the owner says go.
Builds on [local-claude-artifacts.md](local-claude-artifacts.md) (#100): the prototype runs as a Studio app.
Replaces the old blueprint method (the `blueprint` and `studio-blueprint` skills and the `blueprint-check.mjs` gate); see "Kept and dropped".

## Goal

The owner doesn't plan every case up front. A case is real to the owner only once it can be seen. So a blueprint must:
1. **Show every screen in every state**, with the ones nobody built yet visible as gaps.
2. **Play like the finished app**, with buttons on each page that put it into any edge case.
3. **Show how and why it's made**: architecture, data, flows and every decision, each as a picture where a picture is clearer.
4. **Be enough for an agent to build it with no bugs**: every edge case is a test it must pass.

One source feeds all four, so they can't drift apart.

## The idea in one picture

```
scenarios (one list per page)  ──►  Play: edge-case buttons
  label, trigger, fake reply,  ──►  See all: one tile per state
  Given/When/Then              ──►  Tests: one browser test + screenshot each
flow model (state machine)     ──►  flow diagram + generated path tests
schema / OpenAPI / code        ──►  data diagram + API table (generated)
decisions (text)               ──►  "why?" badges on every box, tile and arrow
```

## What professionals do (checked 2026-12-04)

- Every screen has five states: ideal, empty, loading, partial, error. A happy-path-only handoff leaves the engineer to design the rest; each state needs a trigger, its words and a way out ([O'Reilly](https://www.oreilly.com/content/mechanics-interface-design), [NN/g](https://nngroup.com/articles/empty-state-interface-design), [Customer.io](https://pluma.customer.io/patterns/states)).
- Storybook shows each component state as a story; Mock Service Worker (MSW) fakes API replies (500, empty, never answers), and the same fakes run in tests ([Storybook](https://storybook.js.org/docs/writing-stories/mocking-data-and-modules/mocking-network-requests), [msw addon](https://storybook.js.org/addons/msw-storybook-addon?s=09)).
- XState models a flow once and generates the paths through it as tests; loops must be modelled explicitly ([Stately](https://stately.ai/docs/xstate-test)).
- GitHub Spec Kit: principles → spec → plan → tasks, as files any of ~30 agents works from ([Spec Kit](https://github.github.com/spec-kit/)).

## The two modes

### See all (the wall)
- One row per page; its states side by side. Rows grouped by journey (sign up → set up → daily use), not A–Z.
- **A state that isn't built yet is a grey "missing" tile.** That's how a gap shows up without anyone planning it.
- Each tile is labelled with its trigger ("server returns 500", "list is empty"). Hover plays its animation.
- Approve a tile (✓) or pin a comment on it. Comparing versions highlights changed tiles and fades the rest.

### Play (the walkthrough)
- ▶ runs the whole app on fake data, real components, real animations.
- Each page has an edge-case panel: empty, slow, server error, offline, session expired, no permission, bad input, and the page's own cases. A button switches one fake reply.

Click a tile → Play opens at that state. In Play, "all states of this page" → that row on the wall.

## Every section, in its best form

| Section | Form | What it shows |
|---|---|---|
| Cover | Short text + numbers | What, for whom, status, version, tiles done / missing |
| Screens | Live (wall + Play) | Above |
| User stories | Journey map diagram; stories as Given/When/Then text under each step | Each step links to its tiles |
| Flows | Diagram generated from the flow model | Click a state → its tile |
| Architecture | Zoomable diagrams: system → parts → inside a part (C4) | Click a box → what, why, cost |
| Key actions | Sequence diagram per action (save, sign in…) | What calls what; each failure links to its error tile |
| Data | Entity diagram generated from the schema, short notes | — |
| API | Table generated from code / OpenAPI | Endpoint, which screen calls it, which tile shows each failure |
| Design | Live: colours, type, components | Where each colour comes from (file named) |
| Decisions | Text + an "options compared" card | Chosen, rejected, why |
| Cost and speed | Chart | Budget per request, per job, per month |
| Plan | Checklist | Each task linked to tiles, grey → done |
| History | Version compare | What changed and why |

**The "why?" layer:** a toggle puts badges on every box, tile and arrow. Click one → the decision, the rejected options and the reason. A decision is written once and shows everywhere it applies.

## Use what's already made

| Need | Tool | Home-made part (reason) |
|---|---|---|
| The prototype | The real app's own components | — |
| Fake replies per scenario | MSW | — |
| State gallery | Storybook (stories from the scenario list) | — |
| Screenshot + browser tests | Playwright | — |
| Flow model, path tests | XState + `xstate/graph` | — |
| Architecture diagrams | C4 in PlantUML or Mermaid (pick in phase 0) | — |
| Hosting, versions, compare, comments | Studio | The wall's "missing" tiles, approvals, the why-layer, Play↔wall links: no tool does these |

## Kept and dropped (vs the old blueprint)

- **Kept:** As-is before any change to an existing app; every state; edge cases with evidence; decisions with rejected options; architecture, data and API; versions and history; owner approval before code; the rebuild exam.
- **Changed:** As-is is recorded from the running app (screens and network traffic per state) instead of rebuilt by hand; frames are live renders, not drawn; flow and API pages are generated; the exam's questions come from the scenario list, so it's cheaper.
- **Dropped:** one static frame per state (redundant: tiles are rendered); claude.ai-only markup (Studio is the host); the structure-only gate (replaced by the tests and the missing-tile count).

## Phases

| # | Phase | What ships | Proof |
|---|---|---|---|
| 0 | **Spike** | One small real app: scenario list → Storybook + MSW wall → Play panel → Playwright tests, inside a Studio app. Try recording a running app's traffic into scenarios. Pick PlantUML or Mermaid. | It works end to end on one page; the gaps list written down |
| 1 | **Scenario format** | The one file per page (label, trigger, fake reply, Given/When/Then) and its generators: stories, Play buttons, tests | Changing one scenario changes the tile, the button and the test |
| 2 | **The wall in Studio** | Rows by journey, missing tiles, hover animation, ✓ and pinned comments, version compare | A page with 2 of 6 states built shows 4 grey tiles; approving one is saved |
| 3 | **Play** | ▶ walkthrough, edge-case panel, tile↔Play links | Every button on a test app reaches its state |
| 4 | **Diagrams and the why-layer** | Journey map, flow diagram from the model, C4, sequence, data, API table, design page, decision cards, why badges | Clicking any box, arrow or tile opens its decision |
| 5 | **As-is recorder** | Point it at a running app: it records screens and traffic per state into scenarios | Recording a known app gives a wall that matches it (screenshot diff) |
| 6 | **The skill** | One `blueprint` skill for every agent (through Agent Sync / rulesync), replacing the two old skills and the gate | A fresh agent turns a one-line ask into a blueprint with a full wall and passes the exam |
| 7 | **Exam v2** | Questions drawn from the scenario list; a fresh agent answers from the blueprint only | Pass = 0 wrong facts, 0 gaps |

0 first; 1 before 2–3; 4 and 5 can run beside 2–3; 6 and 7 last.

## Edge cases

- **A page has no API** (pure local state): scenarios set the state directly instead of a fake reply.
- **A state needs time** (a slow load, a toast that fades): the tile shows a paused frame and plays on hover.
- **Real backend behaviour the fake can't show** (race, rate limit): the scenario is still listed and its test runs against a test server; the tile says "simulated".
- **The scenario list and the real app drift:** the tests fail, so the build can't be called done.
- **An app not built with web components** (native iOS): wall and Play use simulator screenshots per state; noted as a gap to solve in phase 0.

## Decisions for the owner

1. Wall engine: **A)** Storybook inside Studio (recommended: widely used, free, every frontend dev knows it); **B)** Studio's own gallery.
2. Diagrams: **A)** decide in phase 0 by trying both (recommended); **B)** PlantUML as today; **C)** Mermaid.

## Sources

- O'Reilly, Mechanics of interface design: https://www.oreilly.com/content/mechanics-interface-design
- NN/g, Empty states: https://nngroup.com/articles/empty-state-interface-design
- Customer.io Pluma, States: https://pluma.customer.io/patterns/states
- Storybook, Mocking network requests: https://storybook.js.org/docs/writing-stories/mocking-data-and-modules/mocking-network-requests
- msw-storybook-addon: https://storybook.js.org/addons/msw-storybook-addon?s=09
- Stately, XState testing: https://stately.ai/docs/xstate-test
- GitHub Spec Kit: https://github.github.com/spec-kit/
