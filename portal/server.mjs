import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { randomBytes, scrypt, createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const token = () => randomBytes(32).toString("base64url");
const digest = (s) => createHash("sha256").update(s).digest("hex");
export async function hash(password, salt = token()) {
  const bytes = await promisify(scrypt)(password, salt, 32, {
    N: 32768,
    r: 8,
    p: 3,
    maxmem: 64 * 1024 ** 2,
  });
  return salt + ":" + bytes.toString("hex");
}
export function allowed(t, a, b) {
  return a === b || (a < b ? t >= a && t < b : t >= a || t < b);
}
function check(ok, status = 400, error = "invalid") {
  if (!ok) throw Object.assign(new Error(error), { status });
}
const view = `id,email,role,status,rotate as "mustChange",opens as start,closes as "end",quota as "limit",case when day=(now() at time zone 'Asia/Bangkok')::date then used else 0 end as used`;
export async function portal(
  pool,
  {
    origin,
    adminHash,
    proofHash,
    dist,
    installer,
    voyage = "http://127.0.0.1:18444/api/v1/voyage",
  },
) {
  await pool.query(
    readFileSync(new URL("./schema.sql", import.meta.url), "utf8"),
  );
  if (adminHash && proofHash)
    await pool.query(
      "insert into members(email,pass,role,status,rotate) values('qml-admin',$1,'admin','active',true) on conflict do nothing",
      [adminHash],
    );
  const dummy = await hash(token()),
    url = new URL(origin);
  check(
    url.origin === origin &&
      (url.protocol === "https:" || url.hostname === "127.0.0.1"),
  );
  const cookie = "mv_session=",
    flags =
      "; HttpOnly; SameSite=Strict; Path=/api/v1/" +
      (url.protocol === "https:" ? "; Secure" : "");
  const binary =
    installer && existsSync(installer) ? readFileSync(installer) : null;
  const sha = binary && digest(binary);
  const release = binary
    ? {
        version: "0.1.0",
        url: origin + "/install.exe",
        sha256: sha,
        cli: `$f=Join-Path $env:TEMP ([guid]::NewGuid().ToString()+'.exe'); Invoke-WebRequest '${origin}/install.exe' -OutFile $f; if ((Get-FileHash $f).Hash -ne '${sha}') {throw 'SHA256'}; & $f --cli`,
      }
    : null;
  let busy = 0,
    count = 0,
    reset = 0;
  return http.createServer(
    { requestTimeout: 10000, headersTimeout: 8000 },
    async (req, res) => {
      const post = req.method === "POST",
        path = req.url;
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'",
      );
      function send(status, data, type = "application/json") {
        res.writeHead(status, { "Content-Type": type });
        res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
      }
      let db,
        auth = false;
      try {
        check(req.headers.host === url.host, 403);
        check(post || req.method === "GET", 405);
        if (!post) {
          if (path === "/api/v1/release") return send(200, release);
          if (path === "/install.exe" && binary)
            return send(200, binary, "application/octet-stream");
          if (
            dist &&
            (path === "/" ||
              /^\/assets\/[\w.-]+\.(js|css|svg|woff2)$/.test(path))
          ) {
            const file = resolve(
              dist,
              path === "/" ? "portal.html" : path.slice(1),
            );
            check(existsSync(file), 404);
            return send(
              200,
              readFileSync(file),
              path === "/"
                ? "text/html; charset=utf-8"
                : path.endsWith(".js")
                  ? "text/javascript"
                  : path.endsWith(".css")
                    ? "text/css"
                    : path.endsWith(".svg")
                      ? "image/svg+xml"
                      : "font/woff2",
            );
          }
        }
        check(path.startsWith("/api/v1/"), 404);
        const route = path.slice(7);
        let body = {};
        if (post) {
          check(
            req.headers.origin === origin &&
              req.headers["content-type"]?.split(";")[0] === "application/json",
            403,
          );
          let chunks = [],
            n = 0;
          for await (const chunk of req) {
            n += chunk.length;
            check(n <= 4096, 413);
            chunks.push(chunk);
          }
          try {
            body = JSON.parse(Buffer.concat(chunks).toString());
          } catch {
            check(false);
          }
          check(body && typeof body === "object" && !Array.isArray(body));
        }
        if (post && route.startsWith("/auth/") && route !== "/auth/logout") {
          if (Date.now() > reset) {
            reset = Date.now() + 60000;
            count = 0;
          }
          check(++count <= 40 && busy < 3, 429, "slow_down");
          busy++;
          auth = true;
        }
        db = await pool.connect();
        const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
        const one = async (...args) => (await rows(...args))[0];
        const log = (id, event) =>
          rows("insert into activity(actor,event) values($1,$2)", [id, event]);
        await rows("begin");
        const done = async (data = { ok: true }, session) => {
          await rows("commit");
          if (session !== undefined)
            res.setHeader(
              "Set-Cookie",
              cookie + session + flags + "; Max-Age=" + (session ? 28800 : 0),
            );
          send(200, data);
        };
        const { password } = body;
        const strong = () =>
          check(
            typeof password === "string" &&
              password.length >= 12 &&
              password.length <= 256,
            400,
            "password_length",
          );
        if (post && ["/auth/register", "/auth/login"].includes(route)) {
          const email =
            typeof body.email === "string"
              ? body.email.trim().toLowerCase()
              : "";
          check(
            email.length <= 254 &&
              typeof password === "string" &&
              password.length <= 256,
          );
          if (route === "/auth/register") {
            strong();
            check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
            const u = await one(
              "insert into members(email,pass) values($1,$2) on conflict do nothing returning id",
              [email, await hash(password)],
            );
            if (u) await log(u.id, "registered");
            return await done();
          }
          const u = await one(
            "select * from members where email=$1 for update",
            [email],
          );
          const saved = u?.pass || dummy,
            candidate = await hash(password, saved.split(":")[0]);
          if (
            !timingSafeEqual(Buffer.from(saved), Buffer.from(candidate)) ||
            !u ||
            u.status !== "active" ||
            (u.rotate &&
              (!proofHash || digest(String(body.proof)) !== proofHash))
          ) {
            await log(u?.id || null, "login_denied");
            await rows("commit");
            return send(401, { error: "login_denied" });
          }
          const session = token();
          await rows(
            "insert into credentials(owner,digest,expires) values($1,$2,now()+interval '8 hours')",
            [u.id, digest(session)],
          );
          await log(u.id, "login");
          return await done({ mustChange: u.rotate }, session);
        }
        const bearer = req.headers.authorization !== undefined;
        const raw = bearer
          ? req.headers.authorization.match(/^Bearer (mv_[\w-]+)$/)?.[1]
          : req.headers.cookie?.match(/(?:^|; )mv_session=([\w-]+)/)?.[1];
        check(raw, 401);
        const id = digest(raw);
        const u = await one(
          `select ${view},to_char(now() at time zone 'Asia/Bangkok','HH24:MI') as clock from members where id=(select owner from credentials where digest=$1) and status='active' for update`,
          [id],
        );
        check(
          u &&
            (await one(
              "select id from credentials where digest=$1 and not revoked and expires>clock_timestamp() and (name is not null)=$2",
              [id, bearer],
            )),
          401,
        );
        if (bearer) {
          check(
            !post && ["/me", "/voyage"].includes(route) && !u.mustChange,
            403,
          );
          check(allowed(u.clock, u.start, u.end), 403, "outside_window");
          check(u.used < u.limit, 429, "daily_limit");
          await rows(
            "update members set used=$1, day=(now() at time zone 'Asia/Bangkok')::date where id=$2",
            [++u.used, u.id],
          );
          await log(u.id, "ide" + route);
        }
        if (!post && route === "/me") return await done(u);
        if (post && route === "/auth/logout") {
          await rows("delete from credentials where digest=$1", [id]);
          await log(u.id, "logout");
          return await done({}, "");
        }
        if (post && route === "/auth/password") {
          strong();
          const saved = (
            await one("select pass from members where id=$1", [u.id])
          ).pass;
          const compare = async (v) =>
            typeof v === "string" &&
            (await hash(v, saved.split(":")[0])) === saved;
          check(u.mustChange || (await compare(body.current)), 403);
          check(!(await compare(password)));
          await rows("update members set pass=$1,rotate=false where id=$2", [
            await hash(password),
            u.id,
          ]);
          await rows("update credentials set revoked=true where owner=$1", [
            u.id,
          ]);
          await log(u.id, "password_changed");
          return await done({}, "");
        }
        check(!u.mustChange, 403);
        if (!post && route === "/voyage") {
          const response = await fetch(voyage, {
            redirect: "error",
            signal: AbortSignal.timeout(2500),
          });
          check(response.ok, 503);
          return await done(await response.json());
        }
        if (route === "/keys") {
          if (!post)
            return await done(
              await rows(
                "select id,name,expires,revoked from credentials where owner=$1 and name is not null order by expires desc",
                [u.id],
              ),
            );
          const { name, days } = body;
          check(
            typeof name === "string" &&
              name.trim() &&
              name.length <= 60 &&
              Number.isInteger(days) &&
              days >= 1 &&
              days <= 90,
          );
          check(
            (
              await one(
                "select count(*) as n from credentials where owner=$1 and name is not null and not revoked and expires>now()",
                [u.id],
              )
            ).n < 10,
            409,
          );
          const key = "mv_" + token();
          await rows(
            "insert into credentials(owner,digest,name,expires) values($1,$2,$3,now()+make_interval(days=>$4))",
            [u.id, digest(key), name.trim(), days],
          );
          await log(u.id, "key_created");
          return await done({ key });
        }
        if (post && /^\/keys\/[\da-f-]{36}\/revoke$/.test(route)) {
          check(
            await one(
              "update credentials set revoked=true where owner=$1 and id=$2 and name is not null returning id",
              [u.id, route.split("/")[2]],
            ),
            404,
          );
          await log(u.id, "key_revoked");
          return await done();
        }
        check(u.role === "admin", 403);
        if (!post && route === "/admin/users")
          return await done(
            await rows("select " + view + " from members order by email"),
          );
        if (!post && route === "/admin/activity")
          return await done(
            await rows(
              "select at,email,event from activity left join members on actor=id order by at desc limit 200",
            ),
          );
        if (post && /^\/admin\/users\/[\da-f-]{36}$/.test(route)) {
          const { status, start, end, limit } = body,
            target = route.split("/")[3];
          check(
            ["pending", "active", "disabled"].includes(status) &&
              [start, end].every(
                (x) =>
                  typeof x === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(x),
              ) &&
              Number.isInteger(limit) &&
              limit >= 0 &&
              limit <= 10000,
          );
          check(
            await one(
              "update members set status=$1,opens=$2,closes=$3,quota=$4 where id=$5 and role='user' returning id",
              [status, start, end, limit, target],
            ),
            404,
          );
          if (status !== "active")
            await rows("update credentials set revoked=true where owner=$1", [
              target,
            ]);
          await log(
            u.id,
            "policy " +
              target +
              " " +
              status +
              " " +
              start +
              "-" +
              end +
              " " +
              limit,
          );
          return await done();
        }
        check(false, 404);
      } catch (e) {
        if (db) await db.query("rollback").catch(() => {});
        send(e.status || 503, { error: e.status ? e.message : "unavailable" });
      } finally {
        db?.release();
        if (auth) busy--;
      }
    },
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const config = JSON.parse(readFileSync("/run/mv/config.json", "utf8"));
  const server = await portal(new pg.Pool(config.db), {
    ...config,
    dist: "/app/mv/dist",
    installer: "/app/mv/install.exe",
  });
  server.listen(18446, "127.0.0.1");
}
