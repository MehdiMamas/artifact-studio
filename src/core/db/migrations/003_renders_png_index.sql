-- /img looks a render up by its PNG hash on every image request; without this it walks every render of the repo (seconds on a big canvas, blocking the server).
CREATE INDEX renders_repoId_png ON renders(repoId, png);
