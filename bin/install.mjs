#!/usr/bin/env node
/**
 * @cloud-press/skills installer
 *
 * Installs the CloudPress API skill for Claude Code, Cursor, Codex, opencode and
 * generic AGENTS.md-based agents.
 *
 * Zero dependencies. Node >= 18. ESM.
 *
 * Layout rule (do not change): every target receives the SAME tree, byte-identical,
 * rooted at a target-specific directory:
 *
 *     <root>/SKILL.md
 *     <root>/reference/*.md
 *
 * Tool-specific files (AGENTS.md block, .cursor/rules/*.mdc) are POINTERS only and
 * never contain reference content. Flattening or renaming the tree breaks every
 * cross-link inside it.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_TREE = path.join(PKG_ROOT, 'skills', 'cloudpress-api');

const SKILL_DIR_NAME = 'cloudpress-api';
const PROJECT_TREE_DIR = '.cloudpress';
const PLUGIN_KEY = 'cloudpress-api@cloud-press';

const BEGIN_MARKER = '<!-- BEGIN cloud-press/skills -->';
const END_MARKER = '<!-- END cloud-press/skills -->';

const KNOWN_TARGETS = ['claude', 'cursor', 'codex', 'opencode', 'agents'];

const EXIT_OK = 0;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;

/* ------------------------------------------------------------------ output */

const out = (s = '') => process.stdout.write(`${s}\n`);
const err = (s = '') => process.stderr.write(`${s}\n`);

function fail(message, code = EXIT_REFUSED) {
  err(`cloud-press: ${message}`);
  process.exit(code);
}

/* -------------------------------------------------------------------- args */

const HELP = `@cloud-press/skills — install the CloudPress API skill

Usage:
  npx @cloud-press/skills [options]

Options:
  --target=<tool>   Install for a specific tool; repeatable. Skips detection.
                    One of: ${KNOWN_TARGETS.join(', ')}
  --dir=<path>      Project directory to install into (default: current directory).
  --dry-run         Print every absolute path that would be written; write nothing.
  --yes             Do not prompt for confirmation.
  --help            Show this message.

Where things go:
  claude                      ~/.claude/skills/${SKILL_DIR_NAME}/   (GLOBAL, your home directory)
  cursor                      <project>/${PROJECT_TREE_DIR}/ + <project>/.cursor/rules/${SKILL_DIR_NAME}.mdc
  codex, opencode, agents     <project>/${PROJECT_TREE_DIR}/ + a block in <project>/AGENTS.md

Only the "claude" target writes outside the project directory.
`;

function parseArgs(argv) {
  const opts = { targets: [], dir: null, dryRun: false, yes: false, help: false };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const takeValue = (name) => {
      const eq = arg.indexOf('=');
      if (eq !== -1) return arg.slice(eq + 1);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) {
        fail(`${name} requires a value`, EXIT_USAGE);
      }
      i++;
      return next;
    };

    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--yes' || arg === '-y') {
      opts.yes = true;
    } else if (arg === '--target' || arg.startsWith('--target=')) {
      const value = takeValue('--target');
      for (const t of value.split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!KNOWN_TARGETS.includes(t)) {
          fail(`unknown target "${t}" (expected one of: ${KNOWN_TARGETS.join(', ')})`, EXIT_USAGE);
        }
        if (!opts.targets.includes(t)) opts.targets.push(t);
      }
    } else if (arg === '--dir' || arg.startsWith('--dir=')) {
      opts.dir = takeValue('--dir');
    } else {
      fail(`unknown option "${arg}" (try --help)`, EXIT_USAGE);
    }
  }

  return opts;
}

/* ------------------------------------------------------------------- paths */

function assertSafeSegment(segment) {
  if (segment === '..' || segment.includes('/') || segment.includes('\\') || segment === '') {
    fail(`refusing to build a path from unsafe segment "${segment}"`);
  }
}

/** Join a root with literal segments; never allows `..` to escape the root. */
function under(root, ...segments) {
  for (const s of segments) assertSafeSegment(s);
  const joined = path.join(root, ...segments);
  const rel = path.relative(root, joined);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    fail(`refusing to write outside ${root}`);
  }
  return joined;
}

function exists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- detection */

function detectTargets(home, projectDir) {
  const found = [];
  if (exists(path.join(home, '.claude'))) found.push('claude');
  if (exists(path.join(projectDir, '.cursor'))) found.push('cursor');
  if (exists(path.join(home, '.codex')) || exists(path.join(projectDir, 'AGENTS.md'))) {
    found.push('codex');
  }
  if (
    exists(path.join(projectDir, 'opencode.json')) ||
    exists(path.join(projectDir, '.opencode'))
  ) {
    found.push('opencode');
  }
  return found;
}

/**
 * Reads ~/.claude/plugins/installed_plugins.json and reports whether the
 * cloudpress-api@cloud-press plugin is already installed. That file is an
 * undocumented internal format, so anything unexpected is treated as "unknown"
 * rather than crashing.
 */
function pluginInstalled(home) {
  const file = path.join(home, '.claude', 'plugins', 'installed_plugins.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return false; // absent or unreadable — nothing to warn about
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    err(`cloud-press: warning: could not parse ${file}; not checking for an existing plugin install`);
    return false;
  }
  const plugins = data && typeof data === 'object' ? data.plugins : null;
  if (!plugins || typeof plugins !== 'object') return false;
  const entry = plugins[PLUGIN_KEY];
  if (!entry) return false;
  if (Array.isArray(entry) && entry.length === 0) return false;
  return true;
}

/* ------------------------------------------------------------------- content */

const TOPIC_TABLE = [
  ['Auth, errors, conventions, authorization model', 'SKILL.md'],
  ['Accounts, users, roles, API keys', 'reference/endpoints-accounts.md'],
  ['Sites, backups, exports, restores, SSO, transactional email', 'reference/endpoints-sites.md'],
  ['DNS zones and records; domains and registration', 'reference/endpoints-dns.md, reference/endpoints-domains.md'],
  ['Orders, carts, Mailspace mail hosting', 'reference/endpoints-orders.md'],
  ['cPanel hosting accounts', 'reference/endpoints-cpanel.md'],
  ['Mailboxes, app passwords, mail rules, deleted-mail recovery', 'reference/endpoints-mailboxes.md'],
  ['Mail aliases, groups, mailing lists, masked emails, delivery logs', 'reference/endpoints-mail-routing.md'],
  ['Mailspace domains, ownership verification, purge', 'reference/endpoints-mailspace.md'],
  ['CDN, cache, edge rules, logs; Shield (WAF, bots)', 'reference/endpoints-cdn.md, reference/endpoints-shield.md'],
  ['Async tasks and metrics', 'reference/endpoints-tasks.md'],
  ['MCP server and tool catalog', 'reference/mcp-server.md'],
  ['Billing webhooks', 'reference/webhooks.md'],
];

function pointerTable() {
  const rows = TOPIC_TABLE.map(([topic, files]) => {
    const cell = files
      .split(', ')
      .map((f) => `\`${PROJECT_TREE_DIR}/${f}\``)
      .join(', ');
    return `| ${topic} | ${cell} |`;
  });
  return ['| Topic | File |', '|---|---|', ...rows].join('\n');
}

function agentsBlock() {
  return [
    BEGIN_MARKER,
    '## CloudPress API',
    '',
    `The CloudPress REST API reference is in \`${PROJECT_TREE_DIR}/\`. Read the relevant file`,
    'before writing CloudPress integration code — do not guess endpoint shapes.',
    '',
    pointerTable(),
    END_MARKER,
  ].join('\n');
}

function cursorRule() {
  return [
    '---',
    'description: CloudPress REST API reference (sites, DNS, domains, orders, cPanel, Mailspace mail hosting, transactional email, CDN, Shield, webhooks, MCP)',
    'globs:',
    'alwaysApply: false',
    '---',
    '',
    '# CloudPress API',
    '',
    `The CloudPress REST API reference is in \`${PROJECT_TREE_DIR}/\`. Read the relevant file`,
    'before writing CloudPress integration code — do not guess endpoint shapes.',
    '',
    pointerTable(),
    '',
  ].join('\n');
}

/* --------------------------------------------------------------- plan build */

/**
 * Builds the ordered list of destinations. Deduped by resolved absolute path, so
 * codex/opencode/agents collapse onto one AGENTS.md and one .cloudpress tree.
 */
function buildPlan(targets, home, projectDir) {
  const byPath = new Map();

  const add = (kind, absPath, tool, scope) => {
    const key = path.resolve(absPath);
    const existing = byPath.get(key);
    if (existing) {
      if (existing.kind !== kind) {
        fail(`internal error: conflicting destination kinds for ${key}`);
      }
      if (!existing.tools.includes(tool)) existing.tools.push(tool);
      return;
    }
    byPath.set(key, { kind, path: key, tools: [tool], scope });
  };

  for (const target of targets) {
    if (target === 'claude') {
      add('tree', under(under(home, '.claude'), 'skills', SKILL_DIR_NAME), 'claude', 'global');
      continue;
    }
    add('tree', under(projectDir, PROJECT_TREE_DIR), target, 'project');
    if (target === 'cursor') {
      add(
        'cursor-rule',
        under(projectDir, '.cursor', 'rules', `${SKILL_DIR_NAME}.mdc`),
        'cursor',
        'project',
      );
    } else {
      add('agents-md', under(projectDir, 'AGENTS.md'), target, 'project');
    }
  }

  return [...byPath.values()];
}

function describeAction(dest) {
  if (dest.kind === 'tree') {
    return exists(dest.path) ? 'replace existing install' : 'create';
  }
  if (dest.kind === 'agents-md') {
    if (!exists(dest.path)) return 'create';
    const content = safeRead(dest.path);
    return content !== null && content.includes(BEGIN_MARKER)
      ? 'update the cloud-press block only'
      : 'append a cloud-press block; existing content untouched';
  }
  return exists(dest.path) ? 'overwrite' : 'create';
}

function safeRead(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------- safety */

/**
 * Refuses if any path we would create or write is a symlink. Symlinking a skill
 * directory out to a repo checkout is a common pattern; resolving or deleting
 * through one would destroy the link target.
 */
function symlinkRefusals(plan) {
  const refusals = [];
  const check = (p, label) => {
    const st = lstatOrNull(p);
    if (st && st.isSymbolicLink()) {
      refusals.push(`${label} ${p} is a symlink; refusing to write through it`);
      return true;
    }
    return false;
  };

  for (const dest of plan) {
    if (dest.kind === 'tree') {
      // Only inspect parent directories this installer would create itself
      // (~/.claude/skills). The project directory belongs to the user and may
      // legitimately be a symlink.
      if (dest.scope === 'global' && check(path.dirname(dest.path), 'parent directory')) continue;
      if (check(dest.path, 'destination')) continue;
      check(path.join(dest.path, 'reference'), 'destination');
      const skill = path.join(dest.path, 'SKILL.md');
      check(skill, 'destination');
      if (exists(dest.path) && !isDir(dest.path)) {
        refusals.push(`destination ${dest.path} exists and is not a directory`);
      }
    } else if (dest.kind === 'cursor-rule') {
      if (check(path.dirname(path.dirname(dest.path)), 'parent directory')) continue;
      if (check(path.dirname(dest.path), 'parent directory')) continue;
      check(dest.path, 'destination');
    } else {
      check(dest.path, 'destination');
      const content = safeRead(dest.path);
      if (content !== null) {
        const hasBegin = content.includes(BEGIN_MARKER);
        const hasEnd = content.includes(END_MARKER);
        if (hasBegin !== hasEnd) {
          refusals.push(
            `${dest.path} has an unmatched cloud-press marker; refusing to guess where the block ends`,
          );
        }
      }
    }
  }
  return refusals;
}

function verifySource() {
  if (!isDir(SOURCE_TREE)) {
    fail(`packaged skill tree not found at ${SOURCE_TREE}`);
  }
  if (!exists(path.join(SOURCE_TREE, 'SKILL.md'))) {
    fail(`packaged skill tree is incomplete: ${path.join(SOURCE_TREE, 'SKILL.md')} is missing`);
  }
  // Require reference/ to exist and be non-empty, but do NOT pin exact filenames.
  // The skill tree is hand-maintained, so that set legitimately changes when a
  // section is merged, split or renamed. Pinning it here would turn any such
  // change into a hard failure for every npm-path customer — discovered only
  // after publish. scripts/verify-skill.mjs is what keeps the set coherent.
  const refDir = path.join(SOURCE_TREE, 'reference');
  const present = isDir(refDir)
    ? fs.readdirSync(refDir).filter((f) => f.endsWith('.md'))
    : [];
  if (!present.length) {
    fail(`packaged skill tree is incomplete: ${refDir} is missing or contains no .md files`);
  }
}

/* -------------------------------------------------------------------- write */

function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyTree(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function writeTree(dest) {
  fs.mkdirSync(dest, { recursive: true });
  // Remove only what we own, so an unrelated file in the directory survives.
  fs.rmSync(path.join(dest, 'SKILL.md'), { force: true });
  fs.rmSync(path.join(dest, 'reference'), { recursive: true, force: true });
  copyTree(SOURCE_TREE, dest);
}

function writeAgentsMd(dest) {
  const block = agentsBlock();
  const existing = exists(dest) ? fs.readFileSync(dest, 'utf8') : null;

  if (existing === null) {
    fs.writeFileSync(dest, `${block}\n`, 'utf8');
    return;
  }

  const begin = existing.indexOf(BEGIN_MARKER);
  const end = existing.indexOf(END_MARKER);
  if (begin !== -1 && end !== -1 && end > begin) {
    const next = existing.slice(0, begin) + block + existing.slice(end + END_MARKER.length);
    fs.writeFileSync(dest, next, 'utf8');
    return;
  }

  let prefix = existing;
  if (prefix.trim() === '') {
    prefix = '';
  } else {
    if (!prefix.endsWith('\n')) prefix += '\n';
    prefix += '\n';
  }
  fs.writeFileSync(dest, `${prefix}${block}\n`, 'utf8');
}

function writeCursorRule(dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, cursorRule(), 'utf8');
}

/* ------------------------------------------------------------------ confirm */

async function confirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise((resolve) => rl.question(question, resolve));
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/* --------------------------------------------------------------------- main */

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    out(HELP);
    return EXIT_OK;
  }

  const home = os.homedir();
  if (!home) fail('could not determine your home directory');
  const projectDir = path.resolve(opts.dir ?? process.cwd());
  if (!isDir(projectDir)) fail(`project directory ${projectDir} does not exist`);

  verifySource();

  let targets;
  if (opts.targets.length) {
    targets = opts.targets;
  } else {
    targets = detectTargets(home, projectDir);
    if (!targets.length) {
      err('cloud-press: no supported tool detected in this project or your home directory.');
      err('cloud-press: use --target=<tool> to install anyway (see --help).');
      return EXIT_REFUSED;
    }
  }

  if (targets.includes('claude') && pluginInstalled(home)) {
    err(
      `cloud-press: warning: the ${PLUGIN_KEY} plugin is already installed in Claude Code; ` +
        'skipping the claude target so the plugin stays authoritative.',
    );
    err('cloud-press: remove it with /plugin uninstall if you want the standalone skill instead.');
    targets = targets.filter((t) => t !== 'claude');
    if (!targets.length) {
      // Success, not refusal: the plugin already provides the skill, so the
      // desired end state is satisfied. Exiting non-zero here would break
      // scripted `npx @cloud-press/skills` runs for plugin users.
      err('cloud-press: nothing left to install — the plugin already provides this skill.');
      return EXIT_OK;
    }
  }

  const plan = buildPlan(targets, home, projectDir);

  out('');
  out('CloudPress API skill installer');
  out('');
  out(`Targets: ${targets.join(', ')}${opts.targets.length ? ' (explicit)' : ' (detected)'}`);
  out(`Project directory: ${projectDir}`);
  out('');

  const global = plan.filter((d) => d.scope === 'global');
  const local = plan.filter((d) => d.scope === 'project');

  if (global.length) {
    out('GLOBAL — written to your home directory, affects every project:');
    for (const dest of global) {
      out(`  ${dest.path}${dest.kind === 'tree' ? '/' : ''}  (${dest.tools.join(', ')}) — ${describeAction(dest)}`);
    }
    out('');
  }
  if (local.length) {
    out(`PROJECT-LOCAL — written only inside ${projectDir}:`);
    for (const dest of local) {
      out(`  ${dest.path}${dest.kind === 'tree' ? '/' : ''}  (${dest.tools.join(', ')}) — ${describeAction(dest)}`);
    }
    out('');
  }

  const refusals = symlinkRefusals(plan);
  if (refusals.length) {
    for (const r of refusals) err(`cloud-press: ${r}`);
    return EXIT_REFUSED;
  }

  if (opts.dryRun) {
    out('Dry run: nothing was written.');
    return EXIT_OK;
  }

  if (!opts.yes) {
    if (!process.stdin.isTTY) {
      err('cloud-press: not a terminal and --yes was not given; refusing to install unattended.');
      return EXIT_REFUSED;
    }
    const ok = await confirm('Proceed? [y/N] ');
    if (!ok) {
      err('cloud-press: aborted; nothing was written.');
      return EXIT_REFUSED;
    }
    out('');
  }

  for (const dest of plan) {
    if (dest.kind === 'tree') writeTree(dest.path);
    else if (dest.kind === 'agents-md') writeAgentsMd(dest.path);
    else writeCursorRule(dest.path);
    out(`  wrote ${dest.path}${dest.kind === 'tree' ? '/' : ''}  (${dest.tools.join(', ')})`);
  }

  out('');
  out('Done.');
  return EXIT_OK;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    err(`cloud-press: ${e && e.message ? e.message : e}`);
    process.exit(EXIT_REFUSED);
  },
);
