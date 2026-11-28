-- The schema on the "Entity relationship diagram" frame (docs/blueprint/project/v1-ErSchema.dc.html; v2 is the same).
-- Times are Unix seconds, UTC. Deleting a repository deletes its rows in every table (ON DELETE CASCADE on repoId).

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  githubId INTEGER NOT NULL UNIQUE,
  login TEXT NOT NULL,
  name TEXT,
  avatarUrl TEXT,
  tokenEnc BLOB,
  tokenExpiresAt INTEGER,
  createdAt INTEGER NOT NULL
);

CREATE TABLE sessions (
  idHash TEXT PRIMARY KEY,
  userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  createdAt INTEGER NOT NULL,
  lastSeenAt INTEGER NOT NULL
);
CREATE INDEX sessions_userId ON sessions(userId);

CREATE TABLE installations (
  id INTEGER PRIMARY KEY,
  accountLogin TEXT NOT NULL,
  accountType TEXT NOT NULL CHECK (accountType IN ('User', 'Organization')),
  suspendedAt INTEGER,
  deletedAt INTEGER
);

CREATE TABLE repos (
  id INTEGER PRIMARY KEY,
  installationId INTEGER REFERENCES installations(id),
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  defaultBranch TEXT NOT NULL,
  private INTEGER NOT NULL,
  state TEXT NOT NULL,
  fetchedAt INTEGER,
  addedBy INTEGER REFERENCES users(id),
  UNIQUE (owner, name)
);

CREATE TABLE agent_tokens (
  id INTEGER PRIMARY KEY,
  userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  tokenHash TEXT NOT NULL UNIQUE,
  repoIds TEXT NOT NULL,
  expiresAt INTEGER,
  lastUsedAt INTEGER,
  revokedAt INTEGER
);

CREATE TABLE renders (
  renderKey TEXT PRIMARY KEY,
  repoId INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  engine TEXT NOT NULL,
  w INTEGER NOT NULL,
  h INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'rendering', 'ok', 'failed')),
  png TEXT,
  png1x TEXT,
  thumb TEXT,
  snapshot TEXT,
  deps TEXT,
  diagnostics TEXT,
  ms INTEGER
);
CREATE INDEX renders_repoId_state ON renders(repoId, state);

CREATE TABLE snapshot_frames (
  repoId INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  treeSha TEXT NOT NULL,
  pageId TEXT NOT NULL,
  frameId TEXT NOT NULL,
  renderKey TEXT REFERENCES renders(renderKey) ON DELETE SET NULL,
  src TEXT NOT NULL,
  srcBlob TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  w INTEGER NOT NULL,
  h INTEGER NOT NULL,
  title TEXT NOT NULL,
  section TEXT,
  state TEXT,
  PRIMARY KEY (repoId, treeSha, pageId, frameId)
);
CREATE INDEX snapshot_frames_renderKey ON snapshot_frames(renderKey);

CREATE TABLE snapshots (
  repoId INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  root TEXT NOT NULL,
  treeSha TEXT NOT NULL,
  artifactId TEXT,
  valid INTEGER NOT NULL,
  manifest TEXT,
  findings TEXT,
  PRIMARY KEY (repoId, root, treeSha)
);

CREATE TABLE comments (
  id INTEGER PRIMARY KEY,
  repoId INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  artifactId TEXT NOT NULL,
  sha TEXT NOT NULL,
  pageId TEXT NOT NULL,
  frameId TEXT NOT NULL,
  frameHash TEXT NOT NULL,
  elementPath TEXT,
  x REAL,
  y REAL,
  parentId INTEGER REFERENCES comments(id),
  authorId INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  resolvedAt INTEGER,
  resolvedBy INTEGER,
  resolvedSha TEXT
);
CREATE INDEX comments_repoId_artifactId_frameId ON comments(repoId, artifactId, frameId);

CREATE TABLE reviews (
  id INTEGER PRIMARY KEY,
  repoId INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  artifactId TEXT NOT NULL,
  sha TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('approved', 'changes_requested')),
  authorId INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  createdAt INTEGER NOT NULL
);
CREATE INDEX reviews_repoId_artifactId_createdAt ON reviews(repoId, artifactId, createdAt);

CREATE TABLE review_frames (
  reviewId INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  pageId TEXT NOT NULL,
  frameId TEXT NOT NULL,
  png TEXT,
  PRIMARY KEY (reviewId, pageId, frameId)
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('clone', 'fetch', 'index', 'render', 'compare', 'gc')),
  key TEXT NOT NULL UNIQUE,
  repoId INTEGER REFERENCES repos(id) ON DELETE CASCADE,
  priority INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  runAfter INTEGER NOT NULL,
  createdAt INTEGER NOT NULL,
  startedAt INTEGER,
  endedAt INTEGER,
  error TEXT
);
CREATE INDEX jobs_state_priority_runAfter ON jobs(state, priority, runAfter);

CREATE TABLE comparisons (
  repoId INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  pageId TEXT NOT NULL,
  baseTree TEXT NOT NULL,
  headTree TEXT NOT NULL,
  engine TEXT NOT NULL,
  result TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  PRIMARY KEY (repoId, pageId, baseTree, headTree, engine)
);

CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,
  receivedAt INTEGER NOT NULL
);

CREATE VIRTUAL TABLE frame_text USING fts5(renderKey UNINDEXED, title, text);
