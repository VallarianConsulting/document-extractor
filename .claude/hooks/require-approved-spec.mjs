#!/usr/bin/env node
// PreToolUse hook (spec 004): blocks Edit / Write / MultiEdit / NotebookEdit on files
// under src/ while the active spec is not approved.
//
// Contract (Claude Code hooks): the event JSON arrives on stdin. A block is exit 0 with
//   {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny",
//     "permissionDecisionReason":"..."}}
// on stdout. An allow is exit 0 and NO output (no decision: Claude Code's normal
// permission flow stays in charge; this hook never grants permission). Unreadable input
// is exit 2 with the reason on stderr (a blocking error), so a broken hook fails closed.
//
// Active spec (first that resolves): $SPECIFY_FEATURE, .specify/feature.json
// "feature_directory", then a branch named NNN-slug (optionally behind one "prefix/")
// mapped to specs/NNN-*. Approved: the same rules as the trace gate (specs/001-traceability):
// an APPROVED marker line, no open [NEEDS CLARIFICATION] outside code spans, and no open
// entry in open-decisions.md.
//
// Not covered: writes made through the Bash tool (sed -i, redirection). The matcher in
// .claude/settings.json is the four edit tools.

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, relative, join, isAbsolute, sep } from 'node:path';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const PROTECTED = 'src';

// The trace gate's rules (src/trace/check.mjs), restated here so the hook has no dependency on it.
const APPROVED_RE = /^\s*(?:Status:\s*)?APPROVED\b/m;
const CLARIFICATION_RE = /\[NEEDS CLARIFICATION/;
const OPEN_DECISION_RE = /status:?\s*(open|pending|blocked|unresolved)\b/i;
const stripCode = (t) => t.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');

const fail = (msg) => {
  process.stderr.write(`require-approved-spec: ${msg}\n`);
  process.exit(2);
};
const deny = (reason) => {
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })}\n`);
  process.exit(0);
};
const allow = () => process.exit(0);

const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);

/** Current branch name from .git/HEAD (also follows a worktree's `gitdir:` file), or ''. */
function branchName(root) {
  let git = join(root, '.git');
  try {
    if (statSync(git).isFile()) {
      const m = readFileSync(git, 'utf8').match(/^gitdir:\s*(.+)$/m);
      if (!m) return '';
      git = resolve(root, m[1].trim());
    }
    const head = read(join(git, 'HEAD')) ?? '';
    return head.match(/^ref:\s*refs\/heads\/(.+)$/m)?.[1].trim() ?? '';
  } catch {
    return '';
  }
}

/** The active spec directory name (e.g. "003-issue-sync"), and which rule found it; or null. */
export function resolveActiveSpec(root, env = process.env) {
  const norm = (v) => String(v).trim().replace(/^\.?\/?specs\//, '').replace(/\/+$/, '');
  if (env.SPECIFY_FEATURE && env.SPECIFY_FEATURE.trim()) return { dir: norm(env.SPECIFY_FEATURE), via: 'SPECIFY_FEATURE' };
  const fj = read(join(root, '.specify/feature.json'));
  if (fj) {
    try {
      const fd = JSON.parse(fj).feature_directory;
      if (fd) return { dir: norm(fd), via: '.specify/feature.json' };
    } catch { /* unreadable feature.json: fall through to the branch */ }
  }
  const m = branchName(root).match(/^(?:[\w.-]+\/)?(\d{3,})-[\w.-]+$/);
  if (m) {
    const specs = join(root, 'specs');
    const hits = existsSync(specs) ? readdirSync(specs).filter((d) => d.startsWith(`${m[1]}-`)) : [];
    if (hits.length === 1) return { dir: hits[0], via: `branch ${branchName(root)}` };
  }
  return null;
}

/** Why the spec is not approved: an array of reasons, empty when approved. */
export function approvalProblems(root, dir) {
  const spec = read(join(root, 'specs', dir, 'spec.md'));
  if (spec === null) return [`specs/${dir}/spec.md does not exist`];
  const problems = [];
  if (!APPROVED_RE.test(spec)) problems.push('it carries no APPROVED marker line (`Status: APPROVED`, written by a human)');
  if (CLARIFICATION_RE.test(stripCode(spec))) problems.push('it has an open [NEEDS CLARIFICATION] marker');
  const decisions = read(join(root, 'specs', dir, 'open-decisions.md')) ?? '';
  if (decisions.split('\n').some((l) => OPEN_DECISION_RE.test(l))) problems.push('open-decisions.md has an open decision');
  return problems;
}

function main() {
  let event;
  try {
    event = JSON.parse(readFileSync(0, 'utf8'));
  } catch (e) {
    fail(`cannot read the hook input as JSON (${e.message})`);
  }
  if (!event || typeof event !== 'object' || Array.isArray(event) || typeof event.tool_name !== 'string') {
    fail('hook input is not a JSON object with a tool_name');
  }
  if (!EDIT_TOOLS.has(event.tool_name)) allow();

  const root = resolve(process.env.CLAUDE_PROJECT_DIR || event.cwd || process.cwd());
  const input = event.tool_input || {};
  const target = input.file_path || input.notebook_path || input.path;
  if (typeof target !== 'string' || !target) allow(); // nothing to judge; the tool will fail on its own
  const abs = isAbsolute(target) ? resolve(target) : resolve(event.cwd || root, target);
  const rel = relative(root, abs);
  const inside = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  if (!inside || rel.split(sep)[0] !== PROTECTED) allow();

  const how = 'Set it with the SPECIFY_FEATURE environment variable, a .specify/feature.json {"feature_directory": "specs/NNN-slug"}, or by working on a branch named NNN-slug.';
  const active = resolveActiveSpec(root);
  if (!active) {
    deny(`Blocked: ${rel} is under src/ and there is no active spec. No implementation without an approved spec. ${how}`);
  }
  const problems = approvalProblems(root, active.dir);
  if (problems.length) {
    deny(`Blocked: ${rel} is under src/ but the active spec specs/${active.dir}/spec.md (from ${active.via}) is not approved: ${problems.join('; ')}. A human approves a spec; implementation starts after.`);
  }
  allow();
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('require-approved-spec.mjs')) main();
