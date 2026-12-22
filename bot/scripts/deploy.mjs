#!/usr/bin/env node
// `npm run deploy`: creates the background-job queue if it does not exist yet, then deploys the Worker.
// (A missing queue makes `wrangler deploy` fail, so the bot never updates.)

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
const queue = (/\[\[queues\.producers\]\][^[]*?queue\s*=\s*"([^"]+)"/.exec(toml) || [])[1];
const wrangler = (args, capture = false) =>
  spawnSync("npx", ["wrangler", ...args], { stdio: capture ? ["inherit", "pipe", "pipe"] : "inherit", encoding: "utf8", shell: process.platform === "win32" });

if (queue) {
  const list = wrangler(["queues", "list"], true);
  if (list.status !== 0) {
    console.error(list.stderr || list.stdout);
    console.error("Could not list queues. Are you logged in? Run: npx wrangler login");
    process.exit(1);
  }
  if (!new RegExp(`\\b${queue}\\b`).test(list.stdout)) {
    console.log(`Creating the queue "${queue}"…`);
    const made = wrangler(["queues", "create", queue]);
    if (made.status !== 0) {
      console.error(`Could not create the queue. If your Cloudflare plan has no Queues, delete the [[queues.*]] blocks in wrangler.toml (jobs then run inline).`);
      process.exit(1);
    }
  }
}
const dep = wrangler(["deploy", ...process.argv.slice(2)]);
if (dep.status === 0) console.log("\nDeployed. Next: npm run setup:telegram (first time), then npm run doctor to check everything.");
process.exit(dep.status ?? 1);
