import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "yaml";
const load = (f: string) =>
  readFileSync(new URL("../" + f, import.meta.url), "utf8");
test("Compose models network and storage have no host port and no workspace bind", () => {
  const q = parse(load("compose.qml.yaml")),
    local = parse(load("compose.local.yaml"));
  assert.equal(q.networks.models.name, "agent-team");
  assert(q.networks.models.internal && q.networks.storage.internal);
  assert.deepEqual(local.services.db.ports, ["127.0.0.1:5432:5432"]);
  assert(!q.services.db.ports);
  assert.deepEqual(q.services.control.ports, ["127.0.0.1:4310:4310"]);
  assert.equal(q.services.control.environment.TEAM_MODE, "qml");
  assert(q.services.control.read_only);
  for (const s of [local.services.db, q.services.db, q.services.control]) {
    assert(!s.privileged);
    assert(
      s.volumes.every(
        (v: string) => !v.includes("docker.sock") && !v.startsWith("/:"),
      ),
    );
    if (s.image) assert.match(s.image, /@sha256:[0-9a-f]{64}$/);
  }
});
test("Image recipes pin Linux base and compile for Volta", () => {
  const gpu = load("gpu/Dockerfile"),
    control = load("ops/Dockerfile.control");
  assert.match(gpu, /CUDA_ARCHITECTURES=70/);
  assert.match(gpu, /cuobjdump/);
  for (const recipe of [control, gpu])
    for (const line of recipe.split("\n").filter((l) => l.startsWith("FROM ")))
      assert.match(line, /@sha256:[a-f0-9]{64}/);
});
