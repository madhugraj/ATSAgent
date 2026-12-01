#!/usr/bin/env node
/**
 * Fixes that reached the integration branch (dev/combined, which production runs)
 * but never reached main. A branch cut from main silently lacks them — that is how
 * the Manning pilot read 1,569 CVs with a CV-parse prompt fixed weeks earlier.
 *
 * Compares by patch content (git cherry), so a fix cherry-picked to main under a
 * different commit id counts as present. Exit 1 when any fix older than
 * --max-age-days (default 7) is still missing.
 *
 *   node scripts/fixes-missing-from-main.mjs [--base origin/main] [--head origin/dev/combined] [--max-age-days 7]
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const base = arg("base", "origin/main");
const head = arg("head", "origin/dev/combined");
const maxAgeDays = Number(arg("max-age-days", "7"));
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();

const missing = git("cherry", base, head)
  .split("\n")
  .filter((l) => l.startsWith("+ "))
  .map((l) => l.slice(2));
const now = Date.now() / 1000;
const fixes = missing
  .map((sha) => {
    const [ts, subject] = git("show", "-s", "--format=%ct%x09%s", sha).split("\t");
    return { sha: sha.slice(0, 8), ageDays: Math.floor((now - Number(ts)) / 86400), subject };
  })
  // Fixes only: conventional "fix:" / "fix(scope):" subjects.
  .filter((c) => /^fix(\(|:)/.test(c.subject))
  .sort((a, b) => b.ageDays - a.ageDays);
const stale = fixes.filter((f) => f.ageDays >= maxAgeDays);

const lines = [
  `### Fixes on ${head} missing from ${base}`,
  "",
  `${fixes.length} fix commit(s) missing; ${stale.length} older than ${maxAgeDays} days.`,
  "",
  ...(fixes.length
    ? [
        "| Commit | Age (days) | Subject |",
        "|---|---|---|",
        ...fixes.map((f) => `| ${f.sha} | ${f.ageDays} | ${f.subject.replace(/\|/g, "\\|")} |`),
      ]
    : []),
];
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
process.exit(stale.length ? 1 : 0);
