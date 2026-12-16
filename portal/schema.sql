CREATE TABLE IF NOT EXISTS members (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL,
 pass text NOT NULL, role text NOT NULL DEFAULT 'user' CHECK(role IN ('admin','user')),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','disabled')),
 rotate boolean NOT NULL DEFAULT false,
 opens text NOT NULL DEFAULT '00:00', closes text NOT NULL DEFAULT '00:00',
 quota integer NOT NULL DEFAULT 500 CHECK(quota BETWEEN 0 AND 10000),
 day date, used integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS credentials (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner uuid NOT NULL REFERENCES members,
 digest text UNIQUE NOT NULL, name text, expires timestamptz NOT NULL, revoked boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS credentials_owner ON credentials(owner);
CREATE TABLE IF NOT EXISTS activity (
 at timestamptz DEFAULT now(), actor uuid REFERENCES members, event text NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_time ON activity(at DESC);
