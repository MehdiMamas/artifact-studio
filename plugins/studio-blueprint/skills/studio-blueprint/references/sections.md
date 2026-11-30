# Sections per profile (read in step 2 when choosing pages)

|---|---|
| `product` | cover, play, flows, architecture, screens, design, decisions, plan, deploy, questions, history |
| `change` | cover, play, flows, architecture, design, decisions, plan, questions, history |
| `research` | cover, findings, options, decision, plan, sources, history |

What each section holds (one or more frames):
- **cover** ("Start here"): a sitemap of every screen where each box opens that screen, a colour legend and "how to read this canvas"; what it is, status, who it is for, the date last changed, a map picture, and links to every section with its date; every N/A section with its reason; every older version.
- **play**: the screens (one static frame per screen, step and state, linked by real buttons) plus one scenario diagram frame per scenario (happy first, then each edge and error case that applies: empty, loading, server error, offline, permission denied, session expired, validation error, slow network). A scenario is a user story with acceptance criteria and its ordered steps, each step a link to the screen that shows it, with what the system does (endpoint, response). Plus a state-matrix frame (screens by conditions, each cell linking to its scenario).
- **flows**: one real workflow per diagram frame in the A2E style (see Diagram style), a timeline frame where time matters, a state frame for every entity with a status, and an edge-case table frame: one numbered row per edge case with what happens, its evidence (real log lines, counts, file:line, or "not captured yet") and the fix.
- **architecture** (only frames with real content: real modules with file:line, what calls what and when; no thin generic boxes): a container (C4) frame, an ER frame of every table or collection (fields, types, relations, indexes, security rules), the UML use case, class, component and deployment frames (see UML), a UML sequence frame per main action, and the endpoint table: method and path, input, output, auth, and when it is called. The server side is covered as fully as the screens: every background job (what triggers it, how often, how much it does per run), each query's cost at production size, and the database's memory, connection and storage budget on its plan, each with a check that runs on every change (for example a production-sized seed run in CI that fails on memory spills, slow queries or too many connections).
- **screens** (product): the `data-screen` frames of play: every screen and each of its states (default, empty, loading, error, long text, phone and desktop) as its own frame; the reason it looks that way goes on a diagram or design frame, never on the screen.
- **design**: visual direction and reason, the token table (value, use, why, contrast), type, spacing and motion with reasons.
- **decisions**: one record per choice (MADR): context, options with pros and cons, the chosen one, why-not on the others, status, date; a replaced one stays, marked superseded.
- **plan**: every file and what changes, steps in order, the check per step, out of scope.
- **deploy** (product): where each part runs, how it ships, environments, cost.
- **questions**: open questions and risks, each with who answers.
- **findings, options, decision, sources** (research): what was found, options with pros and cons, the decision, every source as an https link with its fetch date.
- **history**: the changelog (date, version, what changed, why).

**N/A**: only `architecture`, `screens`, `design` and `deploy`; every frame of the section shows the reason and the cover lists it.

