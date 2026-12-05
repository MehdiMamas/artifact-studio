export type Severity = "error" | "warning";

export interface Finding {
  code: string;
  severity: Severity;
  /** Path relative to the directory that was validated, forward slashes. */
  file: string;
  line?: number;
  page?: string;
  frameId?: string;
  message: string;
}

export interface Frame {
  id: string;
  title: string;
  src: string;
  x: number;
  y: number;
  w: number;
  h: number;
  section?: string;
  state?: string;
  note?: string;
  /** Opt-in: the frame's own scripts run (sandboxed, paused clock). The planner also sets it from the artifact's `scripts`. */
  scripts?: boolean;
  /** https origins a script frame may fetch; with none the CSP says `connect-src 'none'`. */
  network?: string[];
}

export interface Page {
  id: string;
  title: string;
  sections?: { id: string; title: string }[];
  frames: Frame[];
}

export interface Artifact {
  schemaVersion: number;
  id: string;
  title: string;
  pages: string[];
  /** Opt-in for every frame of the artifact; a frame's own `scripts` wins. */
  scripts?: boolean;
  /** Font kit: CSS file inside the artifact root, linked into every HTML and Markdown frame. */
  fonts?: string;
  /** Logo on the home: an emoji, or a path to an image inside the canvas. */
  icon?: string;
}
