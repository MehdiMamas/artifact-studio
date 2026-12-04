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
  /** Font kit: CSS file inside the artifact root, linked into every HTML and Markdown frame. */
  fonts?: string;
}
