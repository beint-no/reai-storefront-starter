#!/usr/bin/env node
import { allRules, lintFleet, lintRepo } from "./lint.mjs";

const args = process.argv.slice(2);
let dir = ".";
let fleet = "";
let rulePrefix = "";
let asJson = false;
let failOnWarn = false;
let listRules = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--dir" || arg === "-dir") dir = args[++i] || ".";
  else if (arg === "--fleet" || arg === "-fleet") fleet = args[++i] || "";
  else if (arg === "--rule" || arg === "-rule") rulePrefix = args[++i] || "";
  else if (arg === "--json" || arg === "-json") asJson = true;
  else if (arg === "--fail-on-warn" || arg === "-fail-on-warn") failOnWarn = true;
  else if (arg === "--list-rules" || arg === "-list-rules") listRules = true;
  else if (arg === "--help" || arg === "-h") {
    process.stdout.write(
      "Usage: reai-site-lint [--dir <path>] [--fleet <customer-sites-root>] [--rule <prefix>] [--json] [--fail-on-warn] [--list-rules]\n",
    );
    process.exit(0);
  }
}

if (listRules) {
  for (const r of allRules()) {
    process.stdout.write(`${r.id.padEnd(36)} [${r.severity.padEnd(5)}] ${r.description}\n`);
  }
  process.exit(0);
}

const result = fleet
  ? await lintFleet(fleet, { rulePrefix })
  : await lintRepo(dir, { rulePrefix });

if (asJson) {
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} else {
  for (const f of result.findings) {
    let loc = f.repo;
    if (f.file) {
      loc += `:${f.file}`;
      if (f.line) loc += `:${f.line}`;
    }
    process.stdout.write(`[${f.severity.padEnd(5)}] ${f.rule.padEnd(36)} ${loc} — ${f.message}\n`);
    if (f.hint) {
      process.stdout.write(`        hint: ${f.hint}\n`);
    }
  }
  process.stdout.write(
    `\nChecked ${result.repos} repository(ies) in ${result.durationMs}ms: ${result.errors} error(s), ${result.warnings} warning(s)\n`,
  );
}

if (result.errors > 0 || (failOnWarn && result.warnings > 0)) {
  process.exit(1);
}
