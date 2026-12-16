import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import Embedded from "embedded-postgres";
import pg from "pg";
import { portal, hash, allowed } from "./server.mjs";
const tmp = mkdtempSync(join(tmpdir(), "mv-"));
const portServer = createServer().listen(0, "127.0.0.1");
await once(portServer, "listening");
const port = portServer.address().port;
portServer.close();
const password = randomUUID(),
  proof = randomUUID(),
  next = randomUUID();
const db = new Embedded({
  databaseDir: join(tmp, "db"),
  port,
  password,
  user: "postgres",
  persistent: true,
  authMethod: "scram-sha-256",
  autoRehydrateSymlinks: true,
  postgresFlags: ["-c", "unix_socket_directories=", "-h", "127.0.0.1"],
  onLog() {},
  onError() {},
});
const pool = new pg.Pool({
  port,
  password,
  user: "postgres",
  host: "127.0.0.1",
  database: "postgres",
});
let app,
  started = false;
try {
  await db.initialise();
  await db.start();
  started = true;
  const origin = "http://127.0.0.1:27461";
  app = await portal(pool, {
    origin,
    adminHash: await hash(password),
    proofHash: createHash("sha256").update(proof).digest("hex"),
    dist: "web/portal-dist",
  });
  app.listen(27461, "127.0.0.1");
  await once(app, "listening");
  let cookie = "";
  async function call(route, body, status = 200, key) {
    const res = await fetch(origin + "/api/v1/" + route, {
      method: body ? "POST" : "GET",
      headers: {
        origin,
        "content-type": "application/json",
        ...(key ? { authorization: "Bearer " + key } : { cookie }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.status, status, route);
    if (res.headers.has("set-cookie"))
      cookie = res.headers.get("set-cookie").split(";")[0];
    return res.json();
  }
  const admin = { email: "qml-admin", password };
  const member = { email: "demo@example.invalid", password: randomUUID() };
  await call("auth/register", member);
  await call("auth/login", member, 401);
  await call("auth/login", admin, 401);
  await call("auth/login", { ...admin, proof });
  await call("admin/users", null, 403);
  await call("auth/password", { password: next });
  await call("auth/login", { ...admin, password: next });
  const session = cookie;
  const u = (await call("admin/users")).find((x) => x.email === member.email);
  const policy = { status: "active", start: "00:00", end: "00:00", limit: 1 };
  const route = "admin/users/" + u.id;
  await call(route, policy);
  await call("auth/login", member);
  await call("admin/activity", null, 403);
  const { key } = await call("keys", { name: "fixture", days: 1 });
  await call("keys", null, 403, key);
  await Promise.all(
    [200, 429].map(async () =>
      fetch(origin + "/api/v1/me", {
        headers: { authorization: "Bearer " + key },
      }).then((r) => r.status),
    ),
  ).then((a) => assert.deepEqual(a.sort(), [200, 429]));
  const memberSession = cookie;
  cookie = session;
  await call(route, { ...policy, status: "disabled" });
  await call(route, policy);
  cookie = memberSession;
  await call("me", null, 401);
  await call("me", null, 401, key);
  assert(
    allowed("23:00", "22:00", "02:00") && !allowed("02:00", "22:00", "02:00"),
  );
  console.log(
    "PASS PostgreSQL register, approval, bootstrap, rotation, roles, key scope, concurrent quota, disable, window",
  );
} finally {
  app?.close();
  await pool.end();
  if (started) await db.stop();
  rmSync(tmp, { recursive: true, force: true });
}
