-- The viewer looks up a frame's last good render across earlier trees by page (renderState's `prev`); the primary key starts with treeSha.
CREATE INDEX snapshot_frames_page ON snapshot_frames(repoId, pageId, frameId);
