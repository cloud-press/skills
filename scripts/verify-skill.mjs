#!/usr/bin/env node
/**
 * Structural check for skills/cloudpress-api/.
 *
 * The skill is hand-maintained: `update-skill` edits SKILL.md and reference/*.md
 * directly. That makes the *content* an agent's judgment call — accuracy against
 * the API, whether a sentence leaks an internal detail, which file a new section
 * belongs in. None of that is checkable here and this script does not try.
 *
 * What it does check is bookkeeping, where a script is more reliable than a
 * careful reader: that the routing table matches what is on disk, and that every
 * cross-file link resolves. Those fail *silently*. A broken anchor does not
 * error — the agent simply never opens the file it needed and answers from what
 * it already has, which reaches the customer as a confident wrong answer with no
 * signal anywhere. Checking 11 files of links by reading them is exactly the task
 * where confidence and accuracy come apart.
 *
 * Run it before committing any edit to the skill tree. Exits non-zero on any
 * failure, listing all of them.
 *
 * Zero dependencies. Node >= 18. ESM.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_ROOT = path.join(ROOT, 'skills', 'cloudpress-api');
const ROUTER = 'SKILL.md';
const REFERENCE_DIR = 'reference';

// The description is what gates activation. Over the limit, the skill silently
// stops being offered — there is no error and no log line anywhere.
const DESCRIPTION_LIMIT = 1024;

const BACKLINK_PREFIX = '> Reference file for the **cloudpress-api** skill.';

const problems = [];
const fail = (msg) => problems.push(msg);

/* ------------------------------------------------------------------ helpers */

/**
 * GitHub-style heading slug. Kept byte-identical to the anchors GitHub and the
 * markdown readers generate; a divergence here would report false failures on a
 * correct tree, which is the fastest way to get a check ignored.
 */
function slugify(text) {
  return text
    .replace(/`/g, '')
    .replace(/\*/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

function readFiles() {
  const files = new Map(); // relative path -> text

  const routerAbs = path.join(SKILL_ROOT, ROUTER);
  if (!fs.existsSync(routerAbs)) {
    fail(`${ROUTER} is missing from ${path.relative(ROOT, SKILL_ROOT)}`);
    return files;
  }
  files.set(ROUTER, fs.readFileSync(routerAbs, 'utf8'));

  const refAbs = path.join(SKILL_ROOT, REFERENCE_DIR);
  if (!fs.existsSync(refAbs)) {
    fail(`${REFERENCE_DIR}/ is missing`);
    return files;
  }
  for (const name of fs.readdirSync(refAbs).sort()) {
    if (!name.endsWith('.md')) continue;
    files.set(`${REFERENCE_DIR}/${name}`, fs.readFileSync(path.join(refAbs, name), 'utf8'));
  }
  if (files.size === 1) fail(`${REFERENCE_DIR}/ contains no .md files`);

  return files;
}

/**
 * Heading slugs per file. Duplicates are only a problem *within* a file — that
 * is the scope in which an anchor has to be unambiguous. Across files they are
 * expected and fine: "Tasks" is both an async-patterns subsection in the router
 * and an endpoint section in a reference file.
 */
function headingIndex(files) {
  const index = new Map();
  for (const [rel, text] of files) {
    const slugs = new Set();
    let inFence = false;
    for (const line of text.split('\n')) {
      if (/^\s*```/.test(line)) inFence = !inFence;
      if (inFence) continue;
      const m = line.match(/^(#{1,6})\s+(.*?)\s*$/);
      if (!m) continue;
      const slug = slugify(m[2]);
      if (slugs.has(slug)) {
        fail(`${rel}: duplicate heading slug "${slug}" — anchors to it are ambiguous`);
      }
      slugs.add(slug);
    }
    index.set(rel, slugs);
  }
  return index;
}

/* ------------------------------------------------------------ 1. frontmatter */

function checkFrontmatter(text) {
  const lines = text.split('\n');
  if (lines[0]?.trim() !== '---') {
    fail(`${ROUTER}: does not begin with a YAML frontmatter opener`);
    return;
  }
  const end = lines.slice(1).findIndex((l) => l.trim() === '---');
  if (end === -1) {
    fail(`${ROUTER}: frontmatter is never terminated — the closing \`---\` is missing`);
    return;
  }

  const block = lines.slice(1, end + 1);
  if (!block.some((l) => /^name:\s*\S/.test(l))) fail(`${ROUTER}: frontmatter has no \`name\``);

  const start = block.findIndex((l) => /^description:/.test(l));
  if (start === -1) {
    fail(`${ROUTER}: frontmatter has no \`description\` — without it the skill never activates`);
    return;
  }

  // Supports both `description: text` and a folded block (`>-`). Folded lines
  // join with single spaces, which is what the loader sees and what the limit
  // is measured against.
  const first = block[start].replace(/^description:\s*/, '');
  let value;
  if (/^[>|][-+]?$/.test(first.trim())) {
    const body = [];
    for (const line of block.slice(start + 1)) {
      if (!/^\s/.test(line) || !line.trim()) break;
      body.push(line.trim());
    }
    value = body.join(' ');
  } else {
    value = first.trim();
  }

  const length = value.length;
  if (length === 0) {
    fail(`${ROUTER}: \`description\` is empty`);
  } else if (length > DESCRIPTION_LIMIT) {
    fail(
      `${ROUTER}: \`description\` is ${length} characters, over the ${DESCRIPTION_LIMIT} limit — ` +
        `activation breaks silently, so trim it by ${length - DESCRIPTION_LIMIT}`,
    );
  }
  return length;
}

/* --------------------------------------------------------- 2. routing table */

/**
 * The router carries a markdown table mapping topics to reference files. It is
 * how an agent decides which file to open, so a file missing from it is
 * effectively unpublished, and a row pointing at a deleted file sends the agent
 * to nothing.
 */
function checkRoutingTable(routerText, files) {
  const listed = new Set();
  for (const line of routerText.split('\n')) {
    if (!line.startsWith('|')) continue;
    for (const m of line.matchAll(/reference\/([A-Za-z0-9._-]+\.md)/g)) {
      listed.add(`${REFERENCE_DIR}/${m[1]}`);
    }
  }

  if (!listed.size) {
    fail(`${ROUTER}: no routing table rows link to ${REFERENCE_DIR}/*.md`);
    return;
  }

  const onDisk = new Set([...files.keys()].filter((f) => f.startsWith(`${REFERENCE_DIR}/`)));

  for (const rel of onDisk) {
    if (!listed.has(rel)) {
      fail(
        `${rel} exists but no routing-table row in ${ROUTER} points at it — ` +
          `an agent has no way to know it is there`,
      );
    }
  }
  for (const rel of listed) {
    if (!onDisk.has(rel)) {
      fail(`${ROUTER}: routing table lists ${rel}, which does not exist`);
    }
  }
}

/* ------------------------------------------------- 2b. installer topic table */

/**
 * bin/install.mjs carries a SECOND routing table. It is rendered into the
 * AGENTS.md block and the Cursor rule, so it is the routing table for every
 * non-Claude consumer of this skill — and it hard-codes the reference filenames.
 *
 * Nothing else connects the two. Add a reference file, add its router row, and
 * this check is the only thing standing between you and shipping a file that
 * Cursor and Codex users can never be told about; rename one and their pointer
 * table names a file that no longer exists.
 */
function checkInstallerTable(files) {
  const installerPath = path.join(ROOT, 'bin', 'install.mjs');
  let source;
  try {
    source = fs.readFileSync(installerPath, 'utf8');
  } catch {
    fail('bin/install.mjs is missing or unreadable — cannot check its topic table');
    return;
  }

  const block = source.match(/const TOPIC_TABLE\s*=\s*\[([\s\S]*?)\n\];/);
  if (!block) {
    fail('bin/install.mjs: could not locate the TOPIC_TABLE literal — this check needs updating');
    return;
  }

  const listed = new Set(
    [...block[1].matchAll(/reference\/([A-Za-z0-9._-]+\.md)/g)].map((m) => `${REFERENCE_DIR}/${m[1]}`),
  );
  const onDisk = new Set([...files.keys()].filter((f) => f.startsWith(`${REFERENCE_DIR}/`)));

  for (const rel of onDisk) {
    if (!listed.has(rel)) {
      fail(
        `${rel} is missing from TOPIC_TABLE in bin/install.mjs — Cursor, Codex and ` +
          `AGENTS.md users would never be pointed at it`,
      );
    }
  }
  for (const rel of listed) {
    if (!onDisk.has(rel)) {
      fail(`bin/install.mjs: TOPIC_TABLE names ${rel}, which does not exist`);
    }
  }
}

/* ------------------------------------------------------------- 3. backlinks */

function checkBacklinks(files) {
  for (const [rel, text] of files) {
    if (!rel.startsWith(`${REFERENCE_DIR}/`)) continue;
    if (!text.includes(BACKLINK_PREFIX)) {
      fail(
        `${rel}: missing the backlink header — a reader that opens this file directly ` +
          `has no pointer back to the auth, scope and error material in ${ROUTER}`,
      );
    }
  }
}

/* ----------------------------------------------------------------- 4. links */

function checkLinks(files, headings) {
  let checked = 0;

  for (const [rel, text] of files) {
    const dir = path.posix.dirname(rel);
    let inFence = false;

    for (const [lineNo, line] of text.split('\n').entries()) {
      if (/^\s*```/.test(line)) inFence = !inFence;
      if (inFence) continue;

      for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
        const href = m[1];
        if (/^(https?:|mailto:|#\/)/.test(href)) continue;

        const [rawTarget, anchor] = href.split('#');
        let targetRel;
        if (rawTarget === '') {
          targetRel = rel; // same-file anchor
        } else {
          if (!/\.md$/.test(rawTarget)) continue; // not a skill-tree link
          targetRel = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, rawTarget));
        }

        checked += 1;

        if (!files.has(targetRel)) {
          fail(`${rel}:${lineNo + 1}: link target does not exist: ${href}`);
          continue;
        }
        if (anchor && !headings.get(targetRel)?.has(anchor)) {
          fail(
            `${rel}:${lineNo + 1}: link anchor does not resolve: ${href} — ` +
              `${targetRel} has no heading with slug "${anchor}"`,
          );
        }
      }
    }
  }

  return checked;
}

/* --------------------------------------------------- 5. API snapshot stamp */

// The trailing `[0-9]` matters: the changelog sentence ends "…release 2026.07.01."
// and a greedy `[0-9.]*` swallows the full stop, so the two stamps compare unequal
// while reading identically in the failure message.
const STAMP = /platform release\s+\*{0,2}([0-9][0-9.]*[0-9])\*{0,2}/i;

/**
 * The version is a publish date, so the stamp is the only thing recording which
 * API state the content reflects. It is also the easiest of the four bump sites
 * to forget, and a stale stamp is worse than none — it is a specific claim.
 */
function checkStamp(routerText) {
  const inSkill = routerText.match(STAMP);
  if (!inSkill) {
    fail(
      `${ROUTER}: no "platform release <version>" stamp — the skill would not record ` +
        `which API state it was verified against`,
    );
    return null;
  }

  const changelogPath = path.join(ROOT, 'CHANGELOG.md');
  if (!fs.existsSync(changelogPath)) return inSkill[1];

  // Compare against the newest changelog entry only. Older entries legitimately
  // name older platform releases.
  const changelog = fs.readFileSync(changelogPath, 'utf8');
  const first = changelog.search(/^##\s+\[/m);
  if (first === -1) return inSkill[1];
  const secondRel = changelog.slice(first + 1).search(/^##\s+\[/m);
  const newest = changelog.slice(first, secondRel === -1 ? undefined : first + 1 + secondRel);

  const inChangelog = newest.match(STAMP);
  if (!inChangelog) {
    // Without this, the cross-check below passes by simply not applying — which
    // reads as "the two agree" when nothing was compared.
    fail(
      `the newest CHANGELOG.md entry names no platform release — every entry must state ` +
        `which API state it ships, or the stamp cross-check silently checks nothing`,
    );
  } else if (inChangelog[1] !== inSkill[1]) {
    fail(
      `${ROUTER} is stamped platform release ${inSkill[1]} but the newest CHANGELOG.md entry ` +
        `says ${inChangelog[1]} — one of the two was not updated`,
    );
  }
  return inSkill[1];
}

/* ------------------------------------------------------------------- main */

const files = readFiles();

let summary = null;
if (files.has(ROUTER)) {
  const routerText = files.get(ROUTER);
  const headings = headingIndex(files);
  const descriptionLength = checkFrontmatter(routerText);
  checkRoutingTable(routerText, files);
  checkInstallerTable(files);
  checkBacklinks(files);
  const linksChecked = checkLinks(files, headings);
  const stamp = checkStamp(routerText);
  summary = { descriptionLength, linksChecked, stamp };
}

if (problems.length) {
  process.stderr.write('verify-skill: FAILED\n');
  for (const p of problems) process.stderr.write(`  - ${p}\n`);
  process.exit(1);
}

process.stdout.write(
  `verify-skill: ok — ${files.size} files, ${summary.linksChecked} links resolved, ` +
    `description ${summary.descriptionLength}/${DESCRIPTION_LIMIT}, ` +
    `stamped platform release ${summary.stamp}\n`,
);
