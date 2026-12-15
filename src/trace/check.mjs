// Traceability checker — validates the FR-### -> T-### -> commit-trailer -> test chain.
//
// VAL-1419 Principle II, to the id format locked by Kira-prime on 2026-12-15:
//   requirements  FR-###      in an approved spec
//   tasks         T-###       in tasks.md, each carrying >=1 requirement on its line
//   commit trailer  literal   "Task: T-###"  (a whole line of the commit message)
//   test tag      a comment line carrying "R: FR-###"  (the collector extracts the ids)
//   spec area     frontmatter "paths:" — path prefixes the spec owns
//
// Pure (no I/O): the CI collector (scripts/trace/collect.mjs) gathers
// specs / commits / testTags / changedFiles and passes them in; the unit tests
// pass fixtures. The failure classes mirror the constitution and the brief:
//
//   1. unapproved-spec          the spec carries no human APPROVED marker
//   2. open-clarification       an open [NEEDS CLARIFICATION] marker blocks approval
//   2. open-decision            an open entry in open-decisions.md blocks approval
//   3. commit-without-task      a commit carries no "Task: T-###" trailer
//   3. commit-task-unknown      the trailer names a task that is not in tasks.md
//   4. task-without-requirement a task maps to no requirement
//   5. requirement-without-test a requirement has no tagged test
//   6. orphan-test              a test is tagged to a requirement no spec defines
//
// And two things that are NOT failures: a PR touching a spec'd area without
// touching that spec is FLAGGED for a human decision (brief research item 9),
// and a trailer-less commit touching only documentation outside every spec's
// paths is FLAGGED, not failed (FR-015, Kira-prime 2026-12-15).
//
// The trace report is DERIVED from the parsed ids (grep of spec/tasks/commits/
// tests), never hand-typed (brief research item 8).

const REQUIREMENT_RE = /\bFR-\d+\b/g;
const TASK_RE = /\bT-\d+\b/;
// The APPROVED marker must be a line's value, not a mention inside prose: the
// discovery engine's own DRAFT line reads "handoff refused until a human writes
// the APPROVED marker", and a loose /\bAPPROVED\b/ grep goes false-green on it.
const APPROVED_RE = /^\s*(?:Status:\s*)?APPROVED\b/m;
const CLARIFICATION_RE = /\[NEEDS CLARIFICATION/;
const OPEN_DECISION_RE = /status:?\s*(open|pending|blocked|unresolved)\b/i;
// A spec may DESCRIBE the marker (`` `[NEEDS CLARIFICATION: ...]` `` in a
// backtick code span) without carrying an open one. Code spans and fenced
// blocks are stripped before the marker check; a real marker is prose.
const stripCode = (t) => String(t).replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');

/** Task lines: id + the requirement ids carried on the same line. */
export function parseTasks(tasksText) {
  const tasks = [];
  for (const line of String(tasksText ?? '').split('\n')) {
    const idMatch = line.match(TASK_RE);
    if (!idMatch) continue;
    const requirements = [...new Set(line.match(REQUIREMENT_RE) || [])];
    tasks.push({ id: idMatch[0], requirements });
  }
  return tasks;
}

/** Requirement ids defined in a spec (FR-### tokens, in order of first sight). */
export function extractRequirements(specText) {
  return [...new Set(String(specText ?? '').match(REQUIREMENT_RE) || [])];
}

/** Requirement ids DEFINED by a spec: FR-### on a requirement-definition line
 *  (`- **FR-001**: ...`, `FR-001: ...`), not mere mentions. Two specs defining
 *  the same id is a duplicate-requirement failure (Kira-prime, 2026-12-15). */
const DEFINITION_LINE_RE = /^\s*[-*]*\s*\*{0,2}(FR-\d+)\*{0,2}\s*:/gm;
export function extractDefinitions(specText) {
  return [...new Set([...String(specText ?? '').matchAll(DEFINITION_LINE_RE)].map((m) => m[1]))];
}

/** Declared areas from the spec's frontmatter "paths:" list. */
export function parseAreas(specText) {
  const text = String(specText ?? '');
  const fm = text.match(/^---\n([\s\S]*?)\n---/);
  if (!fm) return [];
  const areas = [];
  let inPaths = false;
  for (const line of fm[1].split('\n')) {
    if (/^paths:\s*$/.test(line)) { inPaths = true; continue; }
    if (inPaths) {
      const m = line.match(/^\s+-\s+(\S+)/);
      if (m) { areas.push(m[1]); continue; }
      if (line.trim() !== '') inPaths = false; // left the list
    }
  }
  return areas;
}

// FR-016 in spec-driven-delivery (Cyber fix, 2026-12-15), ported here as
// FR-015 (Kira-prime, 2026-12-15): documentation is an EXTENSION
// (.md .adoc .txt .rst), wherever it lives. A file under docs/ without a
// documentation extension (docs/notes.js) is code, not documentation.
const DOC_FILE_RE = /\.(md|adoc|txt|rst)$/i;
const isDocFile = (f) => DOC_FILE_RE.test(f);
// FR-015: a commit whose every changed file is documentation outside every
// spec's declared paths is flagged for a human decision, not failed
// (Kira-prime, 2026-12-15). Ported from spec-driven-delivery's FR-016.
const isDocsOnlyCommit = (c, allAreas) =>
  Array.isArray(c.files) && c.files.length > 0 &&
  c.files.every((f) => isDocFile(f) && !allAreas.some((a) => f.startsWith(a)));

/**
 * @param {object} input
 * @param {Array<{specText: string, tasksText?: string, decisionsText?: string,
 *               areas?: string[], specFile?: string, name?: string}>} input.specs
 * @param {Array<{sha: string, taskTrailer: string|null, files?: string[]}>} input.commits
 * @param {string[]} input.testTags          requirement ids carried by test tags
 * @param {string[]} input.changedFiles      repo-relative paths the PR touches
 * @returns {{ok: boolean, failures: Array<{rule: string, message: string}>,
 *            flags: Array<{spec: string, files: string[]}>, report: string,
 *            requirements: string[], tasks: object[]}}
 */
export function checkTraceability({ specs, commits = [], testTags = [], changedFiles = [] }) {
  const failures = [];
  const flags = [];
  const allRequirements = new Set();
  const allTasks = new Map(); // task id -> { requirements, specName }
  const tagSet = new Set(testTags);
  const changed = new Set(changedFiles);

  const norm = specs.map((s, i) => ({
    name: s.name || s.specFile || `spec#${i + 1}`,
    specText: String(s.specText ?? ''),
    tasksText: String(s.tasksText ?? ''),
    decisionsText: String(s.decisionsText ?? ''),
    areas: s.areas || parseAreas(s.specText),
    specFile: s.specFile || null,
  }));

  // -- bootstrap: with no spec in the repo there is nothing to trace against yet.
  // The traceability system activates with the first spec; until then the check
  // reports that fact and does not fail (a PR predating the first spec cannot
  // carry a trailer that maps nowhere).
  if (norm.length === 0) {
    return {
      ok: true,
      failures: [],
      flags: [],
      report: 'TRACE REPORT — no spec exists yet; traceability activates with the first spec. (Bootstrap exemption — see specs/001-traceability.)',
      requirements: [],
      tasks: [],
    };
  }

  // -- per-spec rules ------------------------------------------------------------
  for (const s of norm) {
    const requirements = extractRequirements(s.specText);
    for (const r of requirements) allRequirements.add(r);

    if (!APPROVED_RE.test(s.specText)) {
      failures.push({ rule: 'unapproved-spec', message: `${s.name}: spec carries no APPROVED marker.` });
    }
    if (CLARIFICATION_RE.test(stripCode(s.specText))) {
      failures.push({ rule: 'open-clarification', message: `${s.name}: an open [NEEDS CLARIFICATION] marker blocks approval.` });
    }
    for (const line of s.decisionsText.split('\n')) {
      if (OPEN_DECISION_RE.test(line)) {
        failures.push({ rule: 'open-decision', message: `${s.name}: open decision blocks approval — ${line.trim().slice(0, 120)}` });
        break; // one failure per spec is enough; the report lists them all
      }
    }

    const tasks = parseTasks(s.tasksText);
    for (const t of tasks) {
      allTasks.set(t.id, { requirements: t.requirements, specName: s.name });
      if (t.requirements.length === 0) {
        failures.push({ rule: 'task-without-requirement', message: `${s.name}: task ${t.id} maps to no requirement.` });
      }
    }
    for (const r of requirements) {
      if (!tagSet.has(r)) {
        failures.push({ rule: 'requirement-without-test', message: `${s.name}: requirement ${r} has no test.` });
      }
    }
  }

  // -- orphan tests: a tag naming a requirement no spec defines -------------------
  for (const tag of tagSet) {
    if (!allRequirements.has(tag)) {
      failures.push({ rule: 'orphan-test', message: `Test tagged ${tag}, which no spec defines.` });
    }
  }

  // -- duplicate requirements: the same FR id DEFINED in two specs -------------------
  // Id blocks keep this from happening by convention (spec 001 owns FR-0xx,
  // spec 002 FR-1xx — Kira-prime 2026-12-15); this is the guard when the
  // convention is broken.
  const definitionsBy = new Map(); // FR -> [spec names defining it]
  for (const s of norm) {
    for (const d of extractDefinitions(s.specText)) {
      if (!definitionsBy.has(d)) definitionsBy.set(d, []);
      definitionsBy.get(d).push(s.name);
    }
  }
  for (const [fr, names] of definitionsBy) {
    if (names.length > 1) {
      failures.push({ rule: 'duplicate-requirement', message: `${fr} is defined in ${names.length} specs: ${names.join(', ')}.` });
    }
  }

  // -- commit trailers ---------------------------------------------------------------
  // FR-015 (ported from spec-driven-delivery's FR-016, Kira-prime 2026-12-15):
  // a commit that would trip a trailer rule but touches only documentation
  // outside every spec's declared paths is flagged for a human decision, not
  // failed. A marketing line is not a requirement; the flag is where a human
  // records that decision.
  const allAreas = [...new Set(norm.flatMap((s) => s.areas))];
  for (const c of commits) {
    // Which trailer rule (if any) would this commit trip?
    let trailerRule = null;
    let trailerMessage = '';
    if (!c.taskTrailer) {
      trailerRule = 'commit-without-task';
      trailerMessage = `Commit ${c.sha} has no "Task: T-###" trailer.`;
    } else if (!allTasks.has(c.taskTrailer)) {
      trailerRule = 'commit-task-unknown';
      trailerMessage = `Commit ${c.sha} references ${c.taskTrailer}, which is not in any tasks.md.`;
    } else if (allTasks.get(c.taskTrailer).requirements.length === 0) {
      // Orphans in the other direction, at the commit: the trailer names a real
      // task, but that task maps to no requirement — the commit traces to nothing.
      trailerRule = 'commit-without-requirement';
      trailerMessage = `Commit ${c.sha} traces to ${c.taskTrailer}, which maps to no requirement.`;
    }
    if (!trailerRule) continue; // the chain holds for this commit
    if (isDocsOnlyCommit(c, allAreas)) {
      flags.push({ kind: 'docs', commit: c.sha, files: c.files });
      continue;
    }
    failures.push({ rule: trailerRule, message: trailerMessage });
  }

  // -- the flag rule: a spec'd area touched without its spec — a comment, not a fail --
  for (const s of norm) {
    if (s.areas.length === 0) continue;
    const specTouched = s.specFile !== null && changed.has(s.specFile);
    if (specTouched) continue;
    const hit = changedFiles.filter((f) => s.areas.some((a) => f.startsWith(a)));
    if (hit.length > 0) {
      flags.push({ spec: s.name, files: hit });
    }
  }

  // -- the derived report: built from the parsed ids, never typed ----------------------
  const report = buildReport(norm, commits, tagSet);

  return {
    ok: failures.length === 0,
    failures,
    flags,
    report,
    requirements: [...allRequirements],
    tasks: [...allTasks.entries()].map(([id, v]) => ({ id, ...v })),
  };
}

function buildReport(specs, commits, tagSet) {
  const lines = ['TRACE REPORT — derived by grep of ids across spec / tasks / commits / tests (never typed).'];
  for (const s of specs) {
    const tasks = parseTasks(s.tasksText);
    const requirements = extractRequirements(s.specText);
    lines.push(`${s.name} [${APPROVED_RE.test(s.specText) ? 'APPROVED' : 'UNAPPROVED'}]`);
    for (const r of requirements) {
      const tasksFor = tasks.filter((t) => t.requirements.includes(r)).map((t) => t.id);
      const commitsFor = commits.filter((c) => c.taskTrailer && tasksFor.includes(c.taskTrailer)).map((c) => c.sha);
      const tested = tagSet.has(r) ? 'yes' : 'NO';
      lines.push(`  ${r} -> tasks: ${tasksFor.length ? tasksFor.join(', ') : 'NONE'} -> commits: ${commitsFor.length ? commitsFor.join(', ') : 'NONE'} -> tested: ${tested}`);
    }
  }
  return lines.join('\n');
}
