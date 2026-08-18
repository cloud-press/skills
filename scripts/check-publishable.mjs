#!/usr/bin/env node
/**
 * Leak gate for @cloud-press/skills.
 *
 * Two surfaces publish from this repo, and they publish different things:
 *
 *   - `npm publish` ships whatever `files` in package.json whitelists. That is a
 *     wholesale directory whitelist, so anything dropped into skills/ ships.
 *   - `git push` makes the ENTIRE repository world-readable, including the files
 *     npm never packs — this one among them.
 *
 * So this script checks both: the packed set, and every tracked file in the repo.
 * Copying a private tree in from a sibling checkout is the hazard on the first
 * path; writing an internal hostname or repo path into a comment is the hazard on
 * the second. Both are effectively permanent — npm's unpublish window is 72 hours
 * and tarballs are CDN-cached, and a force-push does not retract what has already
 * been fetched, forked, or cached.
 *
 * Runs as `prepublishOnly`, in the release workflow's guard job, and — per the
 * update procedure — by hand before any push to main. Exits non-zero on any
 * failure. Fails closed: if it cannot determine what would be packed, that is a
 * failure, not a pass.
 *
 * Zero dependencies. Node >= 18. ESM.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');

const ALLOWED_SKILLS = ['cloudpress-api'];

// Assembled from fragments rather than written as literals, because this file is
// itself published by `git push`. A gate that names the internal hostnames and
// repo paths it is looking for would leak exactly what it exists to protect, and
// would also match itself once the whole-repo scan below runs. Joining at load
// time is a constant expression — no fragility, and the intent stays readable.
//
// Keep the patterns tight enough that ordinary prose cannot trip them. A bare
// skill name would match a README sentence mentioning it, turning a
// documentation edit into a confusing publish failure; the path-shaped forms
// still catch the real hazard of a private tree being copied in.
const j = (...parts) => parts.join('');
const FORBIDDEN_PATTERNS = [
  j('git.', 'cloudpress', '.com'),
  j('internal', '/cloudpress'),
  j('platform', '/cloud-press'),
  j('skills/', 'update-', 'skill'),
  j('update-', 'skill/SKILL.md'),
  j('skill-', 'cloudpress-api'),
  j('/home/', 'kwatson'),
];

const FORBIDDEN_PACK_PREFIXES = ['.claude-plugin/', '.github/'];
const REQUIRED_PACK_PREFIXES = ['skills/'];

const MAX_SCAN_BYTES = 8 * 1024 * 1024;

const failures = [];
const fail = (msg) => failures.push(msg);

/* ------------------------------------------------------- 1. skills/ contents */

function checkSkillsDir() {
  const skillsDir = path.join(ROOT, 'skills');
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    fail(`skills/ is missing or unreadable at ${skillsDir}`);
    return;
  }
  const names = entries.map((e) => e.name).sort();
  for (const name of names) {
    if (!ALLOWED_SKILLS.includes(name)) {
      fail(`skills/${name} is not publishable — skills/ may contain only: ${ALLOWED_SKILLS.join(', ')}`);
    }
  }
  for (const expected of ALLOWED_SKILLS) {
    if (!names.includes(expected)) fail(`skills/${expected} is missing`);
  }
}

/* --------------------------------------------------------- 2. npm pack list */

/**
 * `npm pack --dry-run --json` output shape has varied across npm versions
 * (array vs object, files as strings vs {path}). Parse defensively and fall
 * back to the human-readable listing before giving up.
 */
function extractJson(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  const start = trimmed.search(/[[{]/);
  if (start === -1) return null;
  try {
    return JSON.parse(trimmed.slice(start));
  } catch {
    return null;
  }
}

function filesFromJson(parsed) {
  const paths = [];

  // Walk for any object carrying a `files` array rather than assuming a shape.
  // Three have shipped: an array of records, a single record, and — since npm 11
  // — an object keyed by package name (`{"@scope/pkg": {files: [...]}}`). The
  // keyed form is what CI installs via `npm install -g npm@latest`, so pinning a
  // shape here means the gate fails closed on a runner while passing locally,
  // which reads as a leak-gate refusal rather than a parser problem.
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (Array.isArray(node.files)) {
      for (const f of node.files) {
        if (typeof f === 'string') paths.push(f);
        else if (f && typeof f === 'object' && typeof f.path === 'string') paths.push(f.path);
      }
      return;
    }
    for (const value of Object.values(node)) visit(value, depth + 1);
  };

  visit(parsed, 0);
  return paths;
}

function filesFromText(text) {
  // `npm notice 1.2kB bin/install.mjs`
  const paths = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^npm notice\s+[\d.]+\s*[kMG]?B\s+(.+?)\s*$/);
    if (m) paths.push(m[1]);
  }
  return paths;
}

function packedFiles() {
  let stdout = '';
  let stderr = '';
  try {
    stdout = execFileSync('npm', ['pack', '--dry-run', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    stdout = (e && e.stdout) || '';
    stderr = (e && e.stderr) || '';
    if (!stdout.trim()) {
      fail(`npm pack --dry-run failed: ${String(stderr || (e && e.message)).trim().split('\n').pop()}`);
      return null;
    }
  }

  const parsed = extractJson(stdout);
  let files = parsed ? filesFromJson(parsed) : [];
  if (!files.length) files = filesFromText(stdout + '\n' + stderr);

  if (!files.length) {
    const detail = String(stderr || stdout).trim().split('\n').filter(Boolean).pop();
    fail(
      'could not determine the packed file list from npm pack output (failing closed)' +
        (detail ? `: ${detail}` : ''),
    );
    return null;
  }
  return files.map((p) => p.replace(/^\.\//, ''));
}

/* --------------------------------------- 3. scan pack list and pack contents */

function scanPack(files) {
  for (const rel of files) {
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (rel.toLowerCase().includes(pattern.toLowerCase())) {
        fail(`packed path contains forbidden pattern "${pattern}": ${rel}`);
      }
    }
  }

  for (const rel of files) {
    if (rel.includes('..')) {
      fail(`packed path escapes the package root: ${rel}`);
      continue;
    }
    const abs = path.resolve(ROOT, rel);
    // The gate itself quotes the forbidden strings. It is not in `files`, so it
    // should never be packed; if it ever is, the pack-list assertions below are
    // what should catch that, not a self-inflicted content hit.
    if (abs === SELF) continue;
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue; // generated or virtual entry; the pack-list scan already covered its path
    }
    if (!stat.isFile() || stat.size > MAX_SCAN_BYTES) continue;
    let content;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    const lower = content.toLowerCase();
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (lower.includes(pattern.toLowerCase())) {
        fail(`packed file ${rel} contains forbidden pattern "${pattern}"`);
      }
    }
  }
}

function checkPackShape(files) {
  for (const prefix of FORBIDDEN_PACK_PREFIXES) {
    const hit = files.find((f) => f === prefix.replace(/\/$/, '') || f.startsWith(prefix));
    if (hit) fail(`${prefix} must not be published, but ${hit} is in the pack`);
  }
  for (const prefix of REQUIRED_PACK_PREFIXES) {
    if (!files.some((f) => f.startsWith(prefix))) {
      fail(`${prefix} is missing from the pack`);
    }
  }
}

/* ------------------------------------------------ 4. every tracked file */

/**
 * `git push` publishes the whole repository, not the npm pack. Files that never
 * ship to npm — this script, the workflow, the plugin manifests — become
 * world-readable the moment main is pushed, and there is no CI check on push by
 * design. This is the only thing standing in front of that.
 */
function scanTracked() {
  let listed;
  try {
    listed = execFileSync('git', ['ls-files', '-z'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    fail(`could not list tracked files (failing closed): ${String(e && e.message).split('\n')[0]}`);
    return 0;
  }

  const paths = listed.split('\0').filter(Boolean);
  let scanned = 0;

  for (const rel of paths) {
    const abs = path.resolve(ROOT, rel);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_SCAN_BYTES) continue;

    let content;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    scanned += 1;

    const lower = content.toLowerCase();
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (lower.includes(pattern.toLowerCase())) {
        fail(`tracked file ${rel} contains forbidden pattern "${pattern}" — a push would publish it`);
      }
    }
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (rel.toLowerCase().includes(pattern.toLowerCase())) {
        fail(`tracked path contains forbidden pattern "${pattern}": ${rel}`);
      }
    }
  }

  return scanned;
}

/* --------------------------------------------------------------------- main */

checkSkillsDir();
const trackedScanned = scanTracked();
const files = packedFiles();
if (files) {
  scanPack(files);
  checkPackShape(files);
}

if (failures.length) {
  process.stderr.write('check-publishable: REFUSING TO PUBLISH\n');
  for (const f of failures) process.stderr.write(`  - ${f}\n`);
  process.exit(1);
}

process.stdout.write(
  `check-publishable: ok (${files.length} files would be packed, ` +
    `${trackedScanned} tracked files scanned)\n`,
);
