// Shapes of the local API, shared by the server and the viewer (the viewer imports types only).
export interface RenderInfo {
  status: "ok" | "failed" | "queued";
  /** Hash without the "sha256:" prefix; /img/:repoId/:hash?size=thumb|1x|2x takes the png hash. */
  png?: string;
  snapshot?: string;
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
}

export interface FrameDetail {
  frame: Omit<FrameRow, "render">;
  render: RenderInfo & { diagnostics: { code: string; kind: string; message: string }[] };
  findings: { code: string; message: string; line?: number }[];
  lastChanged: string;
}

export type ServerEvent =
  | { type: "progress"; done: number; total: number }
  | { type: "frame"; artifact: string; page: string; frameId: string; render: RenderInfo };
