import type { Finding } from "../core/format/types.ts";
import type { Logo } from "./logo.ts";

// Shapes of the local API, shared by the server and the viewer (the viewer imports types only).
export interface RenderInfo {
  status: "ok" | "failed" | "queued";
  /** Hash without the "sha256:" prefix; /img/:repoId/:hash?size=thumb|1x|2x takes the png hash. */
  png?: string;
  snapshot?: string;
  /** Render key (source and dependency blobs); the comparison uses it to see a source-only change. */
  key?: string;
  /** Animation variants ("t=300", "motion=reduce"): key -> png hash without "sha256:"; the images are served by /img like the main one. */
  variants?: Record<string, string>;
  /** Why a frame failed when it is not the render's own diagnostics, e.g. "store_full". */
  reason?: string;
  /** Queued or failed frames only: the last good render, drawn while the new one is made. Never a current render: compare, reviews, exports and MCP ignore it. */
  prev?: { png: string; key: string; variants?: Record<string, string> };
}

export interface FrameRow {
  id: string;
  title: string;
  kind: string;
  src: string;
  x: number;
  y: number;
  w: number;
  h: number;
  section?: string;
  /** The frame opted in to scripts; Play runs it from the frames origin. */
  scripts?: boolean;
  render: RenderInfo;
}

export interface SnapshotResponse {
  repo: { id: number; fullName: string };
  artifact: { id: string; root: string; title: string; pages: string[] };
  commit: { sha: string; short: string; date: string; message: string };
  page: { id: string; title: string; sections: { id: string; title: string }[] };
  frames: FrameRow[];
  findings: unknown[];
}

export interface ArtifactRow {
  id: string;
  root: string;
  title: string;
  pages: { id: string; title: string }[];
  frameCount: number;
  valid: boolean;
  /** The card's logo; a "file" is served at /api/repos/:owner/:repo/artifacts/:artifact/logo. */
  logo: Logo;
}

/** One published app (src/mcp/apps.ts): version is the last commit that touched apps/<id>/ ("" if none). */
export interface AppRow {
  canvas: string;
  id: string;
  title: string;
  icon: string;
  version: string;
  url: string;
}

export interface FrameDetail {
  frame: Omit<FrameRow, "render">;
  render: RenderInfo & { diagnostics: { code: string; kind: string; message: string; node?: number; file?: string; line?: number }[] };
  findings: { code: string; message: string; line?: number }[];
  lastChanged: string;
}

export interface CommitInfo {
  sha: string;
  short: string;
  date: string;
  subject: string;
  /** Set when no branch contains the commit (a force-push left it behind). */
  orphan?: boolean;
  /** Topic tags (`<project>/topic/<slug>/start`) on the commit. */
  tags?: string[];
}

export interface TopicEnd {
  tag: string;
  sha: string;
  short: string;
  date: string;
}
export interface TopicPair {
  n: number;
  start: TopicEnd;
  /** Missing while the topic is in progress. */
  end?: TopicEnd;
  /** Commits of this canvas from start to end (to the newest one while open). */
  commits: number;
  /** The end tag sits on an older commit than the start tag. */
  swapped?: boolean;
}
export interface Topic {
  slug: string;
  state: "done" | "open" | "check";
  reopened: boolean;
  pairs: TopicPair[];
  commits: number;
  /** Other topics whose commits overlap this one's. */
  sharesWith: string[];
  /** Date of the newest tagged commit, for ordering. */
  date: string;
}
export interface TopicsResponse {
  topics: Topic[];
}

export interface CompareFrame {
  id: string;
  title: string;
  class: "added" | "removed" | "modified" | "resized" | "moved" | "source-only" | "failed" | "unchanged" | "pending";
  moved: boolean;
  a?: { x: number; y: number; w: number; h: number; png?: string };
  b?: { x: number; y: number; w: number; h: number; png?: string };
  /** Why a failed frame failed, from the validator (the side that did not render). */
  findings?: Finding[];
  pixels?: { changed: number; ratio: number; regions: { x: number; y: number; w: number; h: number }[] };
  /** Animation variants that differ between the sides, with their changed pixels. */
  variants?: Record<string, { a?: string; b?: string; pixels?: { changed: number; ratio: number; regions: { x: number; y: number; w: number; h: number }[] } }>;
}

export interface CompareResponse {
  base: CommitInfo | null;
  head: CommitInfo;
  page: { id: string; title: string };
  /** Where the two sides' histories meet, when both are commits; B is ahead commits ahead and behind commits behind A. */
  mergeBase: { sha: string; short: string; ahead: number; behind: number } | null;
  /** The head's parents when it is a merge, each with the branch it is best known by, for the Parent menu. */
  parents?: { sha: string; short: string; name: string }[];
  status: "complete" | "pending";
  pending?: { done: number; total: number };
  banner?: string;
  /** The validator warnings of each side for this page, plus V018 (a likely rename) found between the two. */
  findings: { base: Finding[]; head: Finding[] };
  summary: { added: number; removed: number; modified: number; resized: number; moved: number; sourceOnly: number; failed: number; unchanged: number };
  frames: CompareFrame[];
}

export interface CommitsResponse {
  git: boolean;
  dirty: boolean;
  commits: (CommitInfo & {
    parents: string[];
    author: string;
    /** first: the artifact's first version; merge: two or more parents; invalid: the manifest does not validate there. */
    kind?: "first" | "merge" | "invalid";
    /** Frames on the page at this commit. */
    frames: number;
    /** Frames changed against the previous timeline commit, when that comparison has been made; null until then. */
    changed: number | null;
    /** Only in an all-commits list: the commit is off the first-parent line. */
    side?: boolean;
    /** Carries a topic tag but does not touch this canvas. */
    tagOnly?: boolean;
  })[];
}

export interface BranchesResponse {
  /** The checked-out branch, or undefined on a detached HEAD. */
  current?: string;
  branches: { name: string; sha: string; short: string; date: string; subject: string; ahead: number; behind: number; hasArtifact: boolean }[];
}

export interface SourceDiffResponse {
  frame: string;
  file: string;
  fields: { name: string; a: string; b: string }[];
  diff: string;
  deps: { path: string; diff: string; add: number; del: number }[];
  unchangedDeps: number;
}

export type ReviewStatus = "none" | "changes_requested" | "approved" | "stale";

export type ServerEvent =
  | { type: "compare"; base?: string; head?: string; page?: string }
  /** Hosted: the repository moved to a new tree; fetch everything again. */
  | { type: "reload" }
  /** The event stream lost events (reconnect after an error, an id the server no longer holds): fetch the snapshot again. */
  | { type: "reset" }
  | { type: "progress"; done: number; total: number }
  /** An approval, a change request or a comment changed the review state of an artifact at a commit. */
  | { type: "review"; artifact: string; sha: string; status: ReviewStatus }
  /** The folder's git HEAD moved to a commit the viewer has not shown yet. */
  | { type: "commit"; sha: string; root?: string }
  | { type: "frame"; artifact: string; page: string; frameId: string; render: RenderInfo };

export interface SearchHit {
  id: string;
  title: string;
  section?: string;
  w: number;
  h: number;
  /** Where it matched first: the title, the id, the section title or the rendered text. */
  field: "title" | "id" | "section" | "text";
  /** A piece of the rendered text around the match, plain text. */
  snippet?: string;
}

export interface SearchResponse {
  q: string;
  /** Frames on the page searched. */
  total: number;
  frames: SearchHit[];
}

export interface SourceResponse {
  /** Artifact-relative path of the file shown. */
  path: string;
  blob: string;
  ref: string;
  binary: boolean;
  /** The file's text; absent when binary. Always shown as text, never as markup. */
  text?: string;
  /** The frame file first, then the local files its render used. */
  files: string[];
}

/** GET /healthz: liveness for a monitor, and the storage state the viewer's "Storage is nearly full" notice reads. */
export interface Health {
  ok: boolean;
  engine: string;
  queue?: { queued: number; running: number };
  /** `used` (left out for signed-out hosted callers) is the fraction of the data disk in use; state ok < 80%, warn from 80%, low from 90% (background renders wait), full from 95% (new renders fail with store_full). */
  disk: { used?: number; state: "ok" | "warn" | "low" | "full" };
  /** Canvases whose plan failed (their last good plan, if any, is still served); left out when none. */
  planErrors?: { canvas: string; message: string }[];
  /** Event-loop delay in ms over the last minute; a p99 over 50 ms means the viewer is freezing (#74). */
  loop?: { p50: number; p99: number; max: number };
}
