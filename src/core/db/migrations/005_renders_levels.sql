-- Smaller stored levels (0.5x, and 0.25x for frames wider than 1600 px), so the viewer picks a level instead of asking for a pixel width. Old rows stay NULL: /img falls back to the next larger level.
ALTER TABLE renders ADD COLUMN png05x TEXT;
ALTER TABLE renders ADD COLUMN png025x TEXT;
