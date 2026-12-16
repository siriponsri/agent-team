import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { platform, arch } from "node:os";
const check = (command: string, args = ["--version"]) => {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split("\n")[0];
  } catch {
    return null;
  }
};
const git = check("git"),
  docker = check("docker"),
  browser = process.env.CHROMIUM_PATH || chromium.executablePath();
const supported =
  process.versions.node.split(".")[0] === "24" &&
  Number(process.versions.node.split(".")[1]) >= 15;
const details = {
  os: platform(),
  arch: arch(),
  node: process.version,
  supported,
  git,
  docker,
  python: check("python") || check("python3"),
  browser: existsSync(browser),
  lock: createHash("sha256")
    .update(readFileSync("pnpm-lock.yaml"))
    .digest("hex"),
};
console.log(JSON.stringify(details, null, 2));
if (!git || !supported) process.exitCode = 1;
