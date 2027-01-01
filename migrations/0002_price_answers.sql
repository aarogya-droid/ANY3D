-- The answer to "from 1 to 10, how likely would you order at this price?". The latest one per model.
CREATE TABLE answers (
  person TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  usd REAL NOT NULL,
  score INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (person, model)
);
