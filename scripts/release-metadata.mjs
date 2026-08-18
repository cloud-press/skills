#!/usr/bin/env node
/**
 * Release metadata validator and release-notes extractor.
 *
 * One place that answers "is this tag releasable?" so the answer cannot differ
 * between the jobs that ask. Checks, all of them fatal:
 *
 *   1. package.json and .claude-plugin/plugin.json both carry the tag's version.
 *      A mismatch on plugin.json is the quiet one: marketplace users keep the
 *      stale skill while npm and zip users get the new one.
 *   2. The version is a valid `YYYY.M.PATCH` CalVer that npm will accept.
 *      Semver forbids leading zeros, so `2026.08.0` is not a version at all —
 *      and it is the natural thing to type.
 *   3. CHANGELOG.md has a section for exactly this version, it is the topmost
 *      entry, and it is not empty.
 *
 * Check 3 is the reason this script exists. A changelog nobody is forced to
 * write becomes twelve entries reading "updated the API reference", which is
 * worse than no changelog because it implies a completeness it does not have.
 * The skill is a prose artifact with no observable surface a user can diff, so
 * these notes are the only thing that answers "what changed since my copy".
 *
 * With --notes-output, writes that section's body for `gh release ... --notes-file`.
 *
 * Usage:
 *   node scripts/release-metadata.mjs --tag v2026.8.0 [--notes-output path.md]
 *   node scripts/release-metadata.mjs --version 2026.8.0
 *
 * Zero dependencies. Node >= 18. ESM.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const failures = [];
const fail = (msg) => failures.push(msg);

/* ------------------------------------------------------------------- args */

function parseArgs(argv) {
  const out = { tag: null, version: null, notesOutput: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        die(`${arg} requires a value`);
      }
      i += 1;
      return value;
    };
    if (arg === '--tag') out.tag = next();
    else if (arg === '--version') out.version = next();
    else if (arg === '--notes-output') out.notesOutput = next();
    else die(`unknown argument: ${arg}`);
  }
  return out;
}

function die(message) {
  process.stderr.write(`release-metadata: ${message}\n`);
  process.exit(2);
}

/* --------------------------------------------------------------- versions */

function readJson(rel) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  } catch (e) {
    die(`cannot read ${rel}: ${e.message}`);
  }
}

// YYYY.M.PATCH with no leading zeros in any component — the subset of semver
// this project uses. `2026.08.0` and `2026.8.01` are both rejected here rather
// than by npm at publish time.
const CALVER = /^(\d{4})\.([1-9]|1[0-2])\.(0|[1-9]\d*)$/;

/* -------------------------------------------------------------- changelog */

/**
 * Split CHANGELOG.md into `## [version] - date` sections, in file order.
 * Everything before the first such heading is preamble and is ignored.
 */
function parseChangelog(text) {
  const lines = text.split('\n');
  const heading = /^##\s+\[([^\]]+)\]\s+-\s+(\d{4}-\d{2}-\d{2})\s*$/;
  const sections = [];
  let current = null;
  for (const line of lines) {
    const m = line.match(heading);
    if (m) {
      current = { version: m[1], date: m[2], body: [] };
      sections.push(current);
    } else if (current) {
      // A later `## ` that is not a version heading ends the section rather
      // than being swallowed into it.
      if (/^##\s+/.test(line)) current = null;
      else current.body.push(line);
    }
  }
  return sections;
}

function checkChangelog(version) {
  const rel = 'CHANGELOG.md';
  let text;
  try {
    text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  } catch (e) {
    fail(`cannot read ${rel}: ${e.message}`);
    return null;
  }

  const sections = parseChangelog(text);
  if (!sections.length) {
    fail(`${rel} has no \`## [version] - YYYY-MM-DD\` sections`);
    return null;
  }

  const index = sections.findIndex((s) => s.version === version);
  if (index === -1) {
    fail(
      `${rel} has no section for ${version} — add \`## [${version}] - <YYYY-MM-DD>\` ` +
        `describing what changed (newest entry first; found: ${sections
          .slice(0, 3)
          .map((s) => s.version)
          .join(', ')})`,
    );
    return null;
  }

  const section = sections[index];

  if (index !== 0) {
    fail(
      `${rel} lists ${sections[0].version} above ${version} — the version being released ` +
        `must be the topmost entry, otherwise a newer entry is being shipped under an older tag`,
    );
  }

  const body = section.body.join('\n').trim();
  if (!body) {
    fail(`${rel} section for ${version} is empty`);
  }

  // Version encodes the publish month, so the entry's date must fall in it.
  // Catches a copy-pasted heading whose date was never updated.
  const [year, month] = version.split('.');
  const expectedPrefix = `${year}-${String(Number(month)).padStart(2, '0')}-`;
  if (!section.date.startsWith(expectedPrefix)) {
    fail(
      `${rel} section for ${version} is dated ${section.date}, which is not in ${expectedPrefix.slice(0, -1)} — ` +
        `the version's year and month are the publish month, so the two must agree`,
    );
  }

  return { ...section, body };
}

/* ------------------------------------------------------------------- main */

const args = parseArgs(process.argv.slice(2));
if (!args.tag && !args.version) die('one of --tag or --version is required');

const version = (args.version ?? args.tag).replace(/^v/, '');

if (!CALVER.test(version)) {
  fail(
    `"${version}" is not a valid YYYY.M.PATCH version — components must not have ` +
      `leading zeros (write 2026.8.0, not 2026.08.0) and the month must be 1-12`,
  );
}

const pkg = readJson('package.json');
const plugin = readJson('.claude-plugin/plugin.json');

if (pkg.version !== version) {
  fail(`package.json version ${pkg.version} does not match ${version}`);
}
if (plugin.version !== version) {
  fail(
    `.claude-plugin/plugin.json version ${plugin.version} does not match ${version} — ` +
      `marketplace users would keep the stale skill while npm and zip users get the new one`,
  );
}

const section = checkChangelog(version);

if (failures.length) {
  process.stderr.write('release-metadata: NOT RELEASABLE\n');
  for (const f of failures) process.stderr.write(`  - ${f}\n`);
  process.exit(1);
}

if (args.notesOutput) {
  const dest = path.resolve(ROOT, args.notesOutput);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, `${section.body}\n`, 'utf8');
  process.stdout.write(`release-metadata: wrote release notes to ${args.notesOutput}\n`);
}

process.stdout.write(
  `release-metadata: ok — version ${version}, changelog dated ${section.date}, ` +
    `${section.body.split('\n').length} lines of notes\n`,
);
