import { campaign } from "./workflow.ts";
import { readFileSync } from "node:fs";
// No agent, workspace, credentials or mutable JS from a proposal. The
// coordinator supplies only the two typed control parameters via stdin.
const { repairs, parallel, salt, seed } = JSON.parse(readFileSync(0, "utf8"));
const result = campaign({ repairs, parallel }, salt, "holdout", seed);
process.stdout.write(JSON.stringify(result));
