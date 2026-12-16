import { check } from "./store.ts";
import { sha } from "./workflow.ts";
import { z } from "zod";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const outcome = z.strictObject({
  state: digest,
  policy: digest,
  answer: z.string().trim().min(1),
  receipt: digest,
});
// Execute only inside a trusted export worker. A supplied scalar or an agent's
// message is never a source of preference. The caller resolves scored receipts.
export function preference(
  pair: unknown,
  scores: ReadonlyMap<
    string,
    { state: string; answer: string; policy: string; score: number }
  >,
) {
  const [a, b] = z.tuple([outcome, outcome]).parse(pair);
  check(
    a.state === b.state && a.policy === b.policy && a.answer !== b.answer,
    "UNALIGNED",
  );
  const labels = [a, b].map((row) => {
    const evidence = scores.get(row.receipt);
    check(
      evidence &&
        evidence.state === row.state &&
        evidence.policy === row.policy &&
        evidence.answer === sha(row.answer) &&
        Number.isFinite(evidence.score),
      "MISSING_REWARD",
    );
    return evidence.score;
  });
  check(labels[0] > labels[1], "UNSUPPORTED_PREFERENCE");
  return { chosen: a, rejected: b, labels };
}
export function samples(input: unknown, behavior: string) {
  const ids = new Set<string>();
  const calls = z
    .array(
      z.strictObject({
        request: z.string().min(1),
        rollout: z.string().min(1),
        policy: digest,
        selected: z.boolean(),
        prefix: z.array(z.number().int().nonnegative()).min(1),
        tokens: z.array(z.number().int().nonnegative()).min(1),
        logprobs: z.array(z.number().finite().max(0)),
      }),
    )
    .nonempty()
    .parse(input);
  const eligible = calls.filter((x) => x.selected && x.policy === behavior);
  return eligible.map((x) => {
    check(
      x.tokens.length === x.logprobs.length && !ids.has(x.request),
      "UNALIGNED_SAMPLE",
    );
    ids.add(x.request);
    const siblings = eligible.filter((y) => y.rollout === x.rollout);
    return {
      ...x,
      weight: 1 / siblings.length,
      response_mask: [...x.prefix.map(() => 0), ...x.tokens.map(() => 1)],
      conditioning_digest: sha(x.prefix),
    };
  });
}
export function partition(
  rows: { family: string; source: string; purpose: string }[],
) {
  const locked = new Map<string, string>();
  for (const row of rows) {
    check(
      ["development", "selection", "oracle", "holdout"].includes(row.purpose) &&
        row.family &&
        row.source,
      "INVALID_SPLIT",
    );
    for (const k of ["family:" + row.family, "source:" + row.source]) {
      check(!locked.has(k) || locked.get(k) === row.purpose, "SPLIT_LEAKAGE");
      locked.set(k, row.purpose);
    }
  }
  return sha(rows);
}

// A transport replay must be byte-equivalent (including exact log probabilities).
// Distinct generation IDs never collapse by text, prefix or matching token IDs.
export function fromTransport(
  rows: { attempt: string; request: string; body: any }[],
  behavior: string,
) {
  const seen = new Map<string, string>(),
    calls = [];
  for (const item of rows) {
    const id = sha([item.attempt, item.request]);
    const content = JSON.stringify(item.body);
    if (seen.has(id)) {
      check(content === seen.get(id), "TRANSPORT_CONFLICT");
      continue;
    }
    seen.set(id, content);
    calls.push({ ...item.body, request: id });
  }
  return samples(calls, behavior);
}
