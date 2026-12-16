import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
export async function voyageFlow(
  api: (p: string, b?: any, k?: string, status?: number) => Promise<any>,
  base: string,
) {
  assert.equal((await fetch(base + "voyage/live")).status, 401);
  const key = randomUUID(),
    path = "voyage/server",
    body = { name: "local-host" };
  const h = await api(path, body, key);
  assert.equal((await api(path, body, key)).token, h.token);
  assert.equal(
    (
      await fetch(base + "voyage/live", {
        headers: { authorization: "Bearer " + h.token },
      })
    ).status,
    401,
  );
  await api(path + "/" + h.id, { environment: "QA" });
  const registered = async () => (await api("voyage")).servers.find((row: { id: string }) => row.id === h.id);
  assert.equal((await registered()).environment, "QA");
  await api(path + "/" + h.id, { environment: null });
  assert.equal((await registered()).environment, undefined);
  const post = (token: string, data: any = { cpu: 21 }) =>
    fetch(base + "voyage/heartbeat", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(data),
    }).then((r) => r.status);
  assert.equal(await post(h.token, { cpu: 101 }), 400);
  assert.equal(await post(h.token, { at: new Date().toISOString() }), 400);
  assert.equal(
    (
      await fetch(base + "jobs", {
        headers: { Authorization: "Bearer " + h.token },
      })
    ).status,
    401,
  );
  execFileSync(
    "python3",
    [
      "-B",
      "ops/voyage.py",
      "--url",
      new URL(base).origin,
      "--once",
      "--probe",
      "openai=1",
    ],
    { env: { PATH: process.env.PATH, VOYAGE_TOKEN: h.token } },
  );
  const result = await api("voyage");
  assert(!JSON.stringify(result).includes(h.token));
  const s = result.servers[0];
  assert(
    s.online &&
      s.sample.ramTotal > 0 &&
      s.sample.diskTotal > 0 &&
      s.sample.issues.length,
  );
  const url = path + "/" + h.id;
  const next = await api(url, { rotate: true });
  await api(path, body, key, 409);
  assert.equal(await post(h.token), 403);
  assert.equal(await post(next.token, { disk: 93, diskTotal: 100 }), 200);
  assert((await api("voyage")).servers[0].sample.issues.includes("disk-high"));
  assert.equal((await fetch(new URL("/voyage.py", base))).status, 200);
  await api(url, { enabled: false });
  assert.equal(await post(next.token), 403);
  assert(!(await api("voyage")).servers[0].online);
  const model = { serverId: h.id, name: "test", match: "fixture" };
  await api("voyage/model", model);
  await api("voyage/model", model, undefined, 409);
  await api(url, { remove: true });
  assert.equal((await api("voyage")).models.length, 0);
  assert.equal(await post(next.token), 403);
  console.log(
    "ModelVoyage Linux observation, scope, schema, replay, rotation, disable and removal passed",
  );
}
