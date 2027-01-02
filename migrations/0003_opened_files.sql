-- Model files people open, such as an STL. Only the shape is kept, as packed text in pieces, because one row
-- can't be longer than 2 MB. Their project's code names them by ID, and they go when the project is deleted.
CREATE TABLE files (
  id TEXT NOT NULL,
  chunk INTEGER NOT NULL,
  model TEXT NOT NULL REFERENCES models (id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  PRIMARY KEY (id, chunk)
);
CREATE INDEX files_by_model ON files (model);

-- A file that's still on its way in from the 3D view. It's removed as soon as it's complete.
CREATE TABLE uploads (
  owner TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  chunk INTEGER NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (owner, id, chunk)
);
