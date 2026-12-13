/**
 * Checks that production settings are present and sensible. Prints variable NAMES with PASS/FAIL, never values.
 * Run with: npm run check:prod-env -- .env.production.local   (a file of NAME=value lines)
 *           npm run check:prod-env                           (the current shell's environment)
 */
import * as fs from "node:fs";
import { readEnvFile } from "./lib/envfile";
import { checkProdEnv, formatChecks } from "./lib/preflight";

const file = process.argv[2];
let env: Record<string, string | undefined> = process.env;
if (file) {
  try {
    env = readEnvFile(file, fs);
  } catch (e) {
    console.error(e instanceof Error ? e.message : "Could not read that env file.");
    process.exit(1);
  }
}
const checks = checkProdEnv(env);
console.log(formatChecks(checks));
process.exit(checks.every((c) => c.ok) ? 0 : 1);
