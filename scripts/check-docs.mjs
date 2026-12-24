#!/usr/bin/env node
//
// Assert that the docs still describe the repo they are in.
//
// Two numbers in the docs are copies of facts that live in the source tree,
// and a copy drifts. Both already had: the README's file tree listed
// `ingest/plaid.js` twice, claimed a `samples/` directory that has never
// existed in any commit, and gave a test count that went stale the moment
// four tests were added. None of it was wrong when written. That is the
// point — nothing was watching, so nobody noticed.
//
// This checks the four things that can be checked mechanically:
//
//   1. every path in the README's tree exists
//   2. every source file is in the tree
//   3. nothing is in the tree twice
//   4. every test count, per file and in total, matches the tests there are
//
// It deliberately does not check prose. A doc can be out of date in ways no
// script can see; this one only covers the part that is really a list.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const problems = [];
const fail = (what, detail) => problems.push({ what, detail });

/** Files the tree is expected to account for, one line each. */
const SOURCE_DIRS = ['server', 'test', 'scripts'];

/**
 * public/ is one line in the tree on purpose — it is the front end, and
 * naming its five files there would say nothing the line doesn't. Listing it
 * here would demand five lines, so it stays out of scope.
 */
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  if (e.name.startsWith('.')) return [];
  const full = path.join(dir, e.name);
  return e.isDirectory() ? walk(full) : [rel(full)];
});

// Hand-rolled rather than readdirSync's `recursive`, whose entries changed
// shape across the Node versions this project supports.
const sourceFiles = SOURCE_DIRS.flatMap((dir) => walk(path.join(ROOT, dir)));

// ---------------------------------------------------------------- the tree

/**
 * Pull the file tree out of the README's Layout section.
 *
 * Entries sit at indent 0, 2 or 4; a description too long for one line
 * continues far to the right, and those continuations are not entries. That
 * is the whole grammar, which is why this is a parser and not a regex.
 */
function parseTree(markdown) {
  const section = markdown.split('\n## Layout\n')[1];
  if (!section) throw new Error('README.md has no "## Layout" section to check.');
  const block = section.split('```')[1];
  if (!block) throw new Error('The Layout section has no fenced tree in it.');

  const dirs = { 0: '' };
  const entries = [];
  for (const [i, line] of block.split('\n').entries()) {
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    if (indent > 4 || indent % 2) continue;          // a wrapped description
    const token = line.trim().split(/\s+/)[0];
    const parent = dirs[indent] ?? '';
    if (token.endsWith('/')) {
      dirs[indent + 2] = parent + token;
      entries.push({ path: parent + token, dir: true, line: i + 1 });
    } else if (/^[\w./-]+\.\w+$/.test(token)) {
      entries.push({ path: parent + token, dir: false, line: i + 1, text: line });
    }
  }
  return entries;
}

let tree = [];
try {
  tree = parseTree(read('README.md'));
} catch (err) {
  fail('The README tree could not be read', err.message);
}

const listed = tree.filter((e) => !e.dir).map((e) => e.path);

for (const e of tree) {
  const full = path.join(ROOT, e.path);
  const there = e.dir ? fs.existsSync(full) && fs.statSync(full).isDirectory() : fs.existsSync(full);
  if (!there) fail(`The tree lists ${e.path}, which is not in the repo`, `README.md, tree line ${e.line}`);
}

for (const p of listed) {
  if (listed.filter((q) => q === p).length > 1) {
    fail(`The tree lists ${p} more than once`, 'one line per file');
  }
}

const inScope = (p) => SOURCE_DIRS.includes(p.split('/')[0]);
for (const p of sourceFiles) {
  if (!listed.includes(p)) fail(`${p} is in the repo but not in the tree`, 'add a line for it');
}
for (const p of listed) {
  if (inScope(p) && !sourceFiles.includes(p)) fail(`${p} is listed but not a source file`, 'stale line');
}

// --------------------------------------------------------------- the counts

/**
 * Count the tests in a file without running it.
 *
 * Every suite here is a flat list of top-level `test('…')` calls, so this is
 * exact rather than approximate. If that ever stops being true the count
 * would quietly start lying, so the shapes that would break it are an error
 * in their own right.
 */
function countTests(file) {
  const src = read(file);
  const nested = src.match(/^\s*(?:describe|suite)\(|^\s+(?:await\s+)?t\.test\(/m);
  if (nested) {
    fail(`${file} uses ${nested[0].trim()}, which this check cannot count`,
         'count the tests by running them, or teach countTests the new shape');
    return null;
  }
  return (src.match(/^test\(/gm) ?? []).length;
}

const testFiles = sourceFiles.filter((p) => p.endsWith('.test.js')).sort();
const counts = new Map();
for (const f of testFiles) {
  const n = countTests(f);
  if (n !== null) counts.set(f, n);
}
const total = [...counts.values()].reduce((a, b) => a + b, 0);

for (const e of tree) {
  if (!e.text || !e.path.endsWith('.test.js')) continue;
  const quoted = e.text.trim().match(/^\S+\s+(\d+)/);
  if (!quoted) {
    fail(`The tree gives no test count for ${e.path}`, `README.md, tree line ${e.line}`);
    continue;
  }
  const real = counts.get(e.path);
  if (real !== undefined && Number(quoted[1]) !== real) {
    fail(`The tree says ${e.path} has ${quoted[1]} tests; it has ${real}`,
         `README.md, tree line ${e.line}`);
  }
}

/**
 * The total is quoted in five places. A per-file line in the tree starts with
 * `test/`, and is checked above, so those are skipped here.
 */
for (const doc of ['README.md', ...fs.readdirSync(path.join(ROOT, 'docs'))
  .filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)]) {
  for (const [i, line] of read(doc).split('\n').entries()) {
    if (/^test\//.test(line.trim())) continue;
    for (const m of line.matchAll(/\b(\d+) tests?\b/g)) {
      if (Number(m[1]) !== total) {
        fail(`${doc} says "${m[1]} tests"; there are ${total}`, `${doc}:${i + 1}`);
      }
    }
  }
}

// ----------------------------------------------------------------- the word

if (problems.length) {
  console.error(`\nThe docs no longer match the repo — ${problems.length} problem${problems.length > 1 ? 's' : ''}:\n`);
  for (const { what, detail } of problems) console.error(`  ${what}\n    ${detail}\n`);
  process.exit(1);
}

console.log(`docs match the repo: ${listed.length} files in the README tree, `
  + `${testFiles.length} suites, ${total} tests, counted the same in both places.`);
