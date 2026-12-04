-- Blueprint wall (#101): one approval per tile (a scenario of a page), saved with the hash of the tile it approved; a changed tile makes it stale.
CREATE TABLE tile_approvals (
  repoId INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  artifactId TEXT NOT NULL,
  pageId TEXT NOT NULL,
  scenarioId TEXT NOT NULL,
  tileHash TEXT NOT NULL,
  sha TEXT NOT NULL,
  authorId INTEGER NOT NULL REFERENCES users(id),
  createdAt INTEGER NOT NULL,
  PRIMARY KEY (repoId, artifactId, pageId, scenarioId)
);
