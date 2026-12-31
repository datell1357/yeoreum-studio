CREATE TABLE IF NOT EXISTS credit_limits(
 project_key BLOB PRIMARY KEY, cap INTEGER CHECK(cap>=0), unit TEXT NOT NULL DEFAULT 'credit'
) STRICT;
CREATE TABLE IF NOT EXISTS credit_reservations(
 request_key BLOB PRIMARY KEY, project_key BLOB NOT NULL, owner_key BLOB NOT NULL, provider_ref BLOB UNIQUE,
 maximum INTEGER NOT NULL CHECK(maximum>=0), actual INTEGER CHECK(actual>=0 AND actual<=maximum),
 status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','accepted','settled')),
 created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
) STRICT;
CREATE INDEX IF NOT EXISTS credit_by_project ON credit_reservations(project_key);
