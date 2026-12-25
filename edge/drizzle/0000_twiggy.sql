CREATE TABLE accounts (
 id TEXT PRIMARY KEY NOT NULL,
 email TEXT UNIQUE,
 pw TEXT,
 state TEXT NOT NULL,
 invite TEXT UNIQUE,
 version INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE sessions (
 token TEXT PRIMARY KEY NOT NULL,
 owner TEXT NOT NULL REFERENCES accounts(id),
 expires INTEGER NOT NULL
);
