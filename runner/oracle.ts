/** Independent evaluation host only. Never mount signing credentials into a candidate process. */
import { sign, createPrivateKey } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { run } from "../gpu/task-runner.ts";
import { challenge } from "../control/proof.ts";
import { encode, sha } from "../control/workflow.ts";
import { check } from "../control/store.ts";
export function evaluate(
  payload: unknown,
  answer: string,
  secret: string,
  root: string,
) {
  const request = challenge.parse(payload);
  check(
    sha(answer) === request.input && Date.now() < request.expires,
    "INVALID_CHALLENGE",
  );
  const k = createPrivateKey(secret);
  check(k.asymmetricKeyType === "ed25519", "KEY_TYPE");
  const dir = join(root, request.id);
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "intent.json"), encode(request), { mode: 0o600 });
  const evidence = run(request.task, answer);
  writeFileSync(join(dir, "execution.json"), JSON.stringify(evidence), {
    mode: 0o600,
  });
  const verdict = { challenge: request, passed: evidence.accepted };
  const receipt = {
    ...verdict,
    signature: sign(null, Buffer.from(encode(verdict)), k).toString("base64"),
  };
  writeFileSync(join(dir, "response.json"), encode(receipt), { mode: 0o600 });
  return receipt;
}
if (import.meta.main) {
  const [file, key, root] = process.argv.slice(2);
  check((statSync(key).mode & 0o077) === 0, "PRIVATE_KEY_MODE");
  const { challenge: request, answer } = JSON.parse(readFileSync(file, "utf8"));
  console.log(
    JSON.stringify(evaluate(request, answer, readFileSync(key, "utf8"), root)),
  );
}
