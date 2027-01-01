-- People are random IDs. No names, emails or addresses.
-- share = 0 means "don't use my designs to improve this tool".
CREATE TABLE people (
  id TEXT PRIMARY KEY,
  share INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE folders (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  UNIQUE (owner, name)
);

-- newest is the highest version number so far. head is the version being used now, which is an
-- older one after someone presses undo. spot is where on the selected part they tapped, as JSON.
-- picture is a small PNG for the list of projects.
CREATE TABLE models (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  folder TEXT REFERENCES folders (id) ON DELETE SET NULL,
  newest INTEGER NOT NULL,
  head INTEGER NOT NULL,
  selected TEXT,
  spot TEXT,
  picture TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX models_by_owner ON models (owner, updated_at);

-- design is the whole model as JSON: name, sliders, each part's code and the steps made by hand.
-- outcome is what the checks said, plus a fingerprint of every part.
-- parent is the version this one was made from, which is what undo goes back to.
-- made_by is 'claude' or 'hand'. label is a few words for the history.
CREATE TABLE versions (
  model TEXT NOT NULL REFERENCES models (id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  parent INTEGER,
  design TEXT NOT NULL,
  outcome TEXT NOT NULL,
  made_by TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (model, version)
);

-- Short-lived download links, for apps that can't save files themselves.
CREATE TABLE links (
  token TEXT PRIMARY KEY,
  model TEXT NOT NULL REFERENCES models (id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  format TEXT NOT NULL,
  part TEXT,
  supports INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- How often each person used the tool, per minute and per day. person = '*' counts everyone.
CREATE TABLE usage (
  person TEXT NOT NULL,
  period TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (person, period)
);

-- What worked in each version of Claude: 3D, downloads, full screen.
CREATE TABLE devices (
  person TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  host TEXT NOT NULL,
  platform TEXT NOT NULL,
  report TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (person, host, platform)
);
