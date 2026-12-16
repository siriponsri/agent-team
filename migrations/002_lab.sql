CREATE TABLE lab(
 project_id text NOT NULL REFERENCES targets(workspace), id text PRIMARY KEY, kind text NOT NULL,
 revision int NOT NULL CHECK(revision>0), state text NOT NULL, digest text NOT NULL,
 data jsonb NOT NULL, updated timestamptz DEFAULT now());
CREATE INDEX lab_ns ON lab(project_id,kind,updated);
CREATE UNIQUE INDEX lab_active ON lab(project_id) WHERE kind='release' AND state='active';
CREATE TABLE lab_events(seq bigserial PRIMARY KEY, project_id text NOT NULL, entity text REFERENCES lab(id),
 revision int NOT NULL, action text NOT NULL, state text NOT NULL, digest text NOT NULL, at timestamptz DEFAULT now(),
 snapshot jsonb NOT NULL, UNIQUE(entity,revision));
CREATE TABLE lab_oracle(experiment text PRIMARY KEY REFERENCES lab(id), salt text NOT NULL, consumed_by text REFERENCES lab(id));
