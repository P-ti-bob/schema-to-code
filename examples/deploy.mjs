#!/usr/bin/env node
// Deploy website
// Generated from an Excalidraw schema.
import { spawn } from "node:child_process";
import { existsSync, readSync } from "node:fs";
import { join } from "node:path";

let environments = ["staging", "production"];
let servers = ["web1", "web2"];
let environment, server;
const INPUTS = ["environment"];
const options = {};

// --- Helpers ---
/** A step failed. Throw it from your own steps to follow the failure arrow. */
class StepError extends Error {}

function die(message, code = 1) {
  console.error(message);
  process.exit(code);
}

/** On Windows, "bash" is often WSL, a separate system: prefer Git Bash. SCHEMA_BASH overrides. */
function findBash() {
  if (process.env.SCHEMA_BASH) return process.env.SCHEMA_BASH;
  if (process.platform !== "win32") return "bash";
  for (const folder of ["ProgramFiles", "ProgramW6432", "LocalAppData"]) {
    for (const path of ["Git", "Programs/Git"]) {
      const bash = join(process.env[folder] ?? "", path, "bin", "bash.exe");
      if (existsSync(bash)) return bash;
    }
  }
  die("Git Bash was not found. Install Git for Windows, or set SCHEMA_BASH to the path of bash.exe.");
}

/** Runs a shell command with Bash. Variables travel outside the command line, so secrets stay hidden. */
function execute(command, variables = {}, { host, quiet, capture } = {}) {
  const quote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
  const env = { ...process.env };
  const prelude = [];
  for (const [i, [name, value]] of Object.entries(variables).entries()) {
    if (value === undefined) prelude.push(`unset -v ${name}`);
    else if (Array.isArray(value)) prelude.push(`${name}=(${value.map(quote).join(" ")})`);
    else if (host) prelude.push(`${name}=${quote(value)}`);
    else {
      env[`SCHEMA_VAR_${i}`] = String(value);
      prelude.push(`${name}=$SCHEMA_VAR_${i}; unset SCHEMA_VAR_${i}`);
    }
  }
  const output = quiet ? "ignore" : "inherit";
  const stdio = [host ? "pipe" : "inherit", capture ? "pipe" : output, output];
  const child = host
    ? spawn("ssh", ["--", host, "bash -euo pipefail -s"], { stdio })
    : spawn(findBash(), ["-euo", "pipefail", "-c", [...prelude, command].join("\n")], { stdio, env });
  return new Promise((resolve, reject) => {
    const chunks = [];
    child.stdout?.on("data", (chunk) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ status: code ?? 1, output: Buffer.concat(chunks).toString().replaceAll("\r\n", "\n").replace(/\n+$/, "") }));
    if (host) {
      child.stdin.on("error", () => {}); // the exit status tells the story
      child.stdin.end([...prelude, "{", command, "} </dev/null", ""].join("\n"));
    }
  });
}

async function sh(command, variables, settings) {
  const { status } = await execute(command, variables, settings);
  if (status) throw new StepError(`This failed (exit ${status}): ${command}`);
}

/** True unless the step returns false or throws StepError. */
async function attempt(step) {
  try {
    return (await step()) !== false;
  } catch (error) {
    if (error instanceof StepError) return false;
    throw error;
  }
}

/** Runs a step that has a failure arrow. */
async function works(step) {
  try {
    await step();
    return true;
  } catch (error) {
    console.error(error.message);
    return false;
  }
}

function text(value) {
  if (value === undefined) throw new StepError("A variable was used before it was set.");
  return String(value);
}

function number(value) {
  if (!/^-?\d+$/.test(text(value))) throw new StepError(`Not a whole number: ${value}`);
  return Number(value);
}

/** Unwritten steps stop the script, unless you pass --skip-todo. */
function todo(what) {
  console.error(`TODO, not written yet: ${what}`);
  if (!options.skip_todo) process.exit(1);
}

function readLine(prompt) {
  process.stderr.write(prompt);
  const bytes = [];
  const byte = Buffer.alloc(1);
  for (;;) {
    let count;
    try {
      count = readSync(0, byte);
    } catch (error) {
      if (error.code === "EOF") count = 0;
      else if (error.code !== "EAGAIN") throw error;
      else {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        continue;
      }
    }
    if (!count && !bytes.length) return null;
    if (!count || byte[0] === 10) return Buffer.from(bytes).toString().replace(/\r$/, "");
    bytes.push(byte[0]);
  }
}

const isYes = (value) => /^(y|yes|true|1|o|oui|vrai)$/i.test(text(value));

function ask(name, label, { choices, fallback } = {}) {
  let value = options[name];
  delete options[name];
  if (value === undefined) {
    value = readLine(`${label}${choices ? ` (${choices.join(" ")})` : ""}${fallback ? ` [${fallback}]` : ""}: `);
    if (value === null) die(`No answer for: ${label}`);
  }
  value ||= fallback;
  if (!value) die(`An answer is needed for: ${label}`);
  if (choices && !choices.includes(value)) die(`"${value}" is not a valid answer for: ${label} (${choices.join(" ")})`);
  return value;
}

function confirm(what) {
  if (options.yes) return;
  if (!isYes(readLine(`About to: ${what}. Continue? [y/N] `) ?? "")) die("Cancelled.");
}

function parseArgs(args) {
  while (args.length) {
    const arg = args.shift();
    const name = arg.slice(2).replaceAll("-", "_");
    if (arg === "--help") {
      console.log(`Usage: ${process.argv[1]} [--environment VALUE] [--yes] [--skip-todo]`);
      process.exit(0);
    }
    if (arg === "--yes" || arg === "--skip-todo") options[name] = true;
    else if (arg.startsWith("--") && INPUTS.includes(name)) {
      if (!args.length) die(`${arg} needs a value.`);
      options[name] = args.shift();
    } else die(`Unknown option: ${arg} (try --help)`);
  }
}

// --- Steps to write ---
async function build_the_site() {
  todo("build the site");
}

// Asks before touching production
async function back_up_the_live_site() {
  todo("back up the live site");
}

// Return true for yes, false for no.
async function site_answers() {
  todo("site answers");
}

async function roll_back() {
  todo("roll back");
}

// --- Main ---
async function main() {
  environment = ask("environment", "environment", { choices: environments });
  await build_the_site();
  if (text(environment) === "production") {
    confirm("back up the live site");
    await back_up_the_live_site();
  }
  for (server of [...servers]) {
    await sh("echo \"upload to $server\"", { server });
  }
  if (!(await works(async () => {
    if (!(await attempt(site_answers))) throw new StepError("Check failed: site answers");
  }))) {
    await roll_back();
    die("Failed (1)", 1);
  }
}

parseArgs(process.argv.slice(2));
try {
  await main();
} catch (error) {
  if (!(error instanceof StepError)) throw error;
  die(`Stopped: ${error.message}`);
}
