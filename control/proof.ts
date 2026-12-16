import { verify, createPublicKey } from "node:crypto";
import { z } from "zod";
import { check } from "./store.ts";
import { encode } from "./workflow.ts";
const hex = z.string().regex(/^[a-f0-9]{64}$/);
export const challenge = z.strictObject({
  id: z.string().uuid(),
  project_id: z.string().min(1),
  proposal: hex,
  experiment: hex,
  input: hex,
  task: z.number().int().min(0).max(5),
  split: z.literal("oracle"),
  expires: z.number().int().positive(),
});
export function verifyProof(
  request: unknown,
  response: unknown,
  publicKey: string,
) {
  const r = challenge.parse(request);
  const parsed = z
    .strictObject({
      challenge,
      passed: z.boolean(),
      signature: z.string().min(1).max(128),
    })
    .parse(response);
  const key = createPublicKey(publicKey);
  check(
    key.asymmetricKeyType === "ed25519" &&
      encode(r) === encode(parsed.challenge) &&
      Date.now() < r.expires &&
      verify(
        null,
        Buffer.from(encode({ challenge: r, passed: parsed.passed })),
        key,
        Buffer.from(parsed.signature, "base64"),
      ),
    "INVALID_ORACLE_PROOF",
    403,
  );
  return parsed.passed;
}
