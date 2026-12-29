import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0, visible INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  description TEXT NOT NULL,
  preferred_date TEXT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received',
  consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  activity_at TEXT NOT NULL,           -- last activity by either side
  customer_activity_at TEXT NOT NULL,  -- last thing the customer did
  admin_seen_at TEXT,
  finished_at TEXT,                    -- when it became Completed/Closed
  files_deleted_at TEXT,
  link_nonce TEXT NOT NULL,            -- the private link is derived from this, never stored
  link_hash TEXT NOT NULL UNIQUE,
  link_active INTEGER NOT NULL DEFAULT 1,
  form_nonce TEXT UNIQUE,
  price_cents INTEGER, price_currency TEXT, price_note TEXT, price_paid_at TEXT
);
CREATE INDEX IF NOT EXISTS requests_status ON requests(status, created_at);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  author TEXT NOT NULL CHECK (author IN ('customer','admin')),
  kind TEXT NOT NULL CHECK (kind IN ('update','question','delivery','reply')),
  body TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_request ON messages(request_id);

-- Internal notes live in their own table so a customer page can never pick them up by accident.
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  body TEXT NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('public','admin')), created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  draft_id INTEGER REFERENCES drafts(id) ON DELETE SET NULL,
  request_id INTEGER REFERENCES requests(id) ON DELETE CASCADE,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('draft','original','reply','completed','proof')),
  name TEXT NOT NULL, stored TEXT NOT NULL UNIQUE, ext TEXT NOT NULL,
  size INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS files_request ON files(request_id);
CREATE INDEX IF NOT EXISTS files_draft ON files(draft_id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  method TEXT NOT NULL, amount_cents INTEGER, currency TEXT NOT NULL, note TEXT,
  proof_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified','confirmed','not_received')),
  source TEXT NOT NULL CHECK (source IN ('customer','admin')),
  created_at TEXT NOT NULL, decided_at TEXT
);

CREATE TABLE IF NOT EXISTS feedback (
  request_id INTEGER PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL, comment TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallets (
  id INTEGER PRIMARY KEY, asset TEXT NOT NULL, network TEXT NOT NULL,
  address TEXT NOT NULL, memo TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1
);

-- Emails are queued as "which template, for which request" and written out only
-- when sent, so private links are never stored here.
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY,
  request_id INTEGER REFERENCES requests(id) ON DELETE CASCADE,
  template TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
  next_at TEXT NOT NULL, last_error TEXT, created_at TEXT NOT NULL, sent_at TEXT
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, credential TEXT NOT NULL, expires_at TEXT NOT NULL
);

-- A record that something was deleted, without keeping any personal details.
CREATE TABLE IF NOT EXISTS deletions (
  id INTEGER PRIMARY KEY, ref TEXT NOT NULL, what TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL
);
`;

const DEFAULT_SERVICES = [
  ['Photo improvements', 'Brighten a dark photo, repair an old one, crop it, or remove something from the background.'],
  ['Video edits', 'Trim a clip, join a few together, add a title, or make a video small enough to share.'],
  ['Document formatting', 'Tidy up a letter, CV, form or spreadsheet so it looks neat and is easy to read.'],
  ['Help writing something', 'Find the right words for a letter, an email, a speech, an advert or a notice.'],
  ['File conversions', 'Turn a Word document into a PDF, change a photo type, or open a file that won’t open.'],
  ['General digital questions', 'Ask how something works, what a message means, or what to do next.'],
];

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new Database(path.join(dataDir, 'helping-hand.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('secure_delete = ON'); // overwrite deleted personal information
  db.exec(SCHEMA);
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'seeded'").get()) {
    const add = db.prepare('INSERT INTO services (title, description, sort) VALUES (?, ?, ?)');
    DEFAULT_SERVICES.forEach(([t, d], i) => add.run(t, d, i + 1));
    db.prepare("INSERT INTO settings VALUES ('seeded', 'true')").run();
  }
  return db;
}

export const now = () => new Date().toISOString();
