BEGIN;
CREATE TABLE IF NOT EXISTS targets(
 id text primary key, workspace text unique not null, enrollment text unique, expires timestamptz,
 credential text unique, pending text unique, rotation jsonb, journal text, cursor_seq bigint default 0,
 hello jsonb, last_seen timestamptz, revision int not null default 1, state text default 'active',
 name text default 'Workspace', workspace_revision int default 1, generation bigint default 0,
 unique(id,workspace));
CREATE TABLE IF NOT EXISTS jobs(
 id text primary key, target text not null, workspace text not null, state text not null check(state in
 ('queued','planning','executing','reviewing','integrating','completed','failed','cancelled','blocked_resource','blocked_runner','awaiting_decision','reconciling','cancelling')),
 revision int not null, generation bigint, seq int not null default 0, data jsonb not null,
 created timestamptz default now(), foreign key(target,workspace) references targets(id,workspace));
CREATE UNIQUE INDEX IF NOT EXISTS writer ON jobs(workspace) WHERE generation IS NOT NULL AND state NOT IN ('completed','failed','cancelled');
CREATE TABLE IF NOT EXISTS events(job text references jobs, seq int, data jsonb not null, primary key(job,seq));
CREATE TABLE IF NOT EXISTS operations(id text primary key, job text references jobs, slot text not null, op jsonb not null,
 transport text default 'prepared', outcome text, result jsonb, unique(job,slot));
CREATE TABLE IF NOT EXISTS receipts(target text references targets, seq bigint, operation text references operations, digest text not null, primary key(target,seq));
CREATE TABLE IF NOT EXISTS artifacts(id text primary key,job text references jobs, metadata jsonb not null, content bytea not null);
CREATE TABLE IF NOT EXISTS settings(kind text,id text,data jsonb not null, primary key(kind,id));
CREATE TABLE IF NOT EXISTS audit(id text primary key, route text not null,at timestamptz default now(),request_hash text);
CREATE TABLE IF NOT EXISTS requests(route text,key text, digest text not null, response jsonb not null,primary key(route,key));
COMMIT;
