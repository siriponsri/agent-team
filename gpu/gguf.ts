import { openSync, readSync, closeSync } from "node:fs";
import { check } from "./schedule.ts";

// Relevant names in src/llama-arch.cpp at ENGINE. Header support says
// nothing about successful placement or execution of individual operators.
const candidates = new Set([
  "llama",
  "qwen",
  "qwen2",
  "qwen2moe",
  "qwen2vl",
  "qwen3",
  "qwen3moe",
  "qwen3next",
  "qwen3vl",
  "qwen3vlmoe",
  "qwen35",
  "qwen35moe",
  "qwen4exp",
  "olmo",
  "olmo2",
  "olmoe",
  "deepseek",
  "deepseek2",
  "deepseek2-ocr",
  "deepseek32",
  "deepseek4",
  "deepseek41",
  "mistral3",
  "mistral4",
  "mistral-large4",
  "qwen3tts",
]);
export function architecture(b: Buffer) {
  let offset = 0;
  const take = (n: number) => {
    check(
      Number.isSafeInteger(n) && n >= 0 && offset + n <= b.length,
      "GGUF header truncated or unsupported",
    );
    offset += n;
    return b.subarray(offset - n, offset);
  };
  const u32 = () => take(4).readUInt32LE();
  const u64 = () => Number(take(8).readBigUInt64LE());
  const text = () => take(u64()).toString();
  check(
    take(4).toString() === "GGUF" && [2, 3].includes(u32()),
    "GGUF version",
  );
  u64();
  const count = u64();
  check(count > 0 && count < 1_000_000, "GGUF metadata count");
  const skip = (kind: number, n: number) => {
    if (kind === 8) {
      check(n < 1_000_000, "oversized GGUF array");
      for (let i = 0; i < n; i++) take(u64());
    } else {
      const size = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8][kind];
      check(size, "unsupported GGUF type");
      take(n * size);
    }
  };
  for (let i = 0; i < count; i++) {
    const key = text(),
      kind = u32();
    if (key === "general.architecture") {
      check(kind === 8, "invalid architecture tag");
      const value = text();
      check(
        candidates.has(value),
        "architecture absent from reviewed engine list",
      );
      return value;
    }
    if (kind === 9) skip(u32(), u64());
    else skip(kind, 1);
  }
  throw Error("GPU_BLOCKED missing architecture");
}
export function inspectFirstShard(path: string) {
  const fd = openSync(path, "r");
  try {
    const b = Buffer.allocUnsafe(4 * 1024 * 1024);
    return architecture(b.subarray(0, readSync(fd, b, 0, b.length, 0)));
  } finally {
    closeSync(fd);
  }
}
