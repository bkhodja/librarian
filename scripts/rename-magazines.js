#!/usr/bin/env node
/**
 * Give every magazine issue the same kind of file name:
 *
 *   <Magazine> <YYYY-MM-DD>.pdf
 *   The Wall Street Journal 2026-12-02.pdf
 *   Wired 2027-01-31.pdf        (a monthly: the last day of its month)
 *
 * The magazine and the date are the ones the library already shows
 * (server/services/magazines.js). Files stay in the folder they are in.
 *
 * Nothing is renamed without --apply; the default prints the plan.
 *
 *   node scripts/rename-magazines.js                 the plan, in short
 *   node scripts/rename-magazines.js --all           every rename in the plan
 *   node scripts/rename-magazines.js --apply         rename, and write an undo log
 *   node scripts/rename-magazines.js --undo <log>    put the old names back
 *   ... --only "The Economist"                       only folders starting so
 *
 * Left alone: an issue whose name gives no month (a date could only be
 * guessed, and a special edition's name is all that says what it is).
 *
 * The library row is pointed at the new name before the file moves, so the
 * running server's watcher sees a file it already knows, and reading
 * progress, tags and text stay with the issue.
 */
const fs = require('fs');
const path = require('path');
const { db } = require('../server/database/init');
const { groupMagazines, issueDate } = require('../server/services/magazines');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const SHOW_ALL = args.includes('--all');
const UNDO = args.includes('--undo') ? args[args.indexOf('--undo') + 1] : null;
const ONLY = args.includes('--only') ? args[args.indexOf('--only') + 1].toLowerCase() : null;

const pad = (n) => String(n).padStart(2, '0');

/** Characters a file name cannot or should not hold. */
function safe(name) {
  return name.replace(/[/\\:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
}

function buildPlan() {
  const rows = db.prepare(
    "SELECT id, title, series, file_path, date_added FROM books WHERE kind = 'magazine' ORDER BY file_path"
  ).all();
  const folders = groupMagazines(rows);

  const plan = { rename: [], same: [], noMonth: [], missing: [] };
  const taken = new Set(rows.map((r) => r.file_path.toLowerCase()));

  for (const row of rows) {
    const ext = path.extname(row.file_path);
    const file = path.basename(row.file_path, ext);
    // The date the library shows for the issue; a guessed one is no name.
    const d = issueDate(row);
    if (d.estimated || !d.month) {
      plan.noMonth.push(row);
      continue;
    }

    // The official name and a full date, nothing else. An issue dated only
    // to a month takes the month's last day.
    const magazine = folders.get(row.id).name;
    const day = d.day || new Date(d.year, d.month, 0).getDate();
    const base = safe(`${magazine} ${d.year}-${pad(d.month)}-${pad(day)}`);
    const dir = path.dirname(row.file_path);

    if (path.join(dir, base + ext.toLowerCase()) === row.file_path) {
      plan.same.push(row);
      continue;
    }
    if (!fs.existsSync(row.file_path)) {
      plan.missing.push(row);
      continue;
    }

    // Two files for one issue in one folder: the second gets " 2".
    taken.delete(row.file_path.toLowerCase());
    let target = path.join(dir, base + ext.toLowerCase());
    for (let n = 2; taken.has(target.toLowerCase()); n++) {
      target = path.join(dir, `${base} ${n}${ext.toLowerCase()}`);
    }
    taken.add(target.toLowerCase());
    if (target === row.file_path) {
      plan.same.push(row);
      continue;
    }
    plan.rename.push({ id: row.id, from: row.file_path, to: target });
  }
  return plan;
}

function move(id, from, to) {
  // Row first: the watcher then meets a path it already has. Put it back if
  // the file will not move.
  const update = db.prepare('UPDATE books SET file_path = ? WHERE id = ? AND file_path = ?');
  if (update.run(to, id, from).changes !== 1) throw new Error('the library row has changed');
  try {
    if (fs.existsSync(to)) throw new Error('a file with the new name already exists');
    fs.renameSync(from, to);
  } catch (error) {
    update.run(from, id, to);
    throw error;
  }
}

function run(moves, logPath) {
  let done = 0;
  const failed = [];
  const log = logPath ? fs.openSync(logPath, 'a') : null;
  for (const { id, from, to } of moves) {
    try {
      move(id, from, to);
      if (log) fs.writeSync(log, JSON.stringify({ id, from, to }) + '\n');
      done++;
    } catch (error) {
      failed.push({ from, error: error.message });
    }
  }
  if (log) fs.closeSync(log);
  return { done, failed };
}

const rel = (p) => p.replace(/^.*\/Magazines\//, '');

if (UNDO) {
  const moves = fs.readFileSync(UNDO, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .reverse().map(({ id, from, to }) => ({ id, from: to, to: from }));
  const { done, failed } = run(moves, null);
  console.log(`Put back ${done} of ${moves.length} names.`);
  failed.forEach((f) => console.log(`  not put back: ${rel(f.from)} (${f.error})`));
  process.exit(failed.length ? 1 : 0);
}

const plan = buildPlan();
if (ONLY) plan.rename = plan.rename.filter((m) => rel(m.from).toLowerCase().startsWith(ONLY));
console.log(`\n${plan.rename.length} to rename, ${plan.same.length} already named this way, ` +
  `${plan.noMonth.length} left alone (no month in the name), ${plan.missing.length} missing on disk.\n`);

if (!APPLY) {
  const shown = SHOW_ALL ? plan.rename : plan.rename.filter((_, i) => i % Math.ceil(plan.rename.length / 40) === 0);
  for (const { from, to } of shown) console.log(`  ${rel(from)}\n    -> ${path.basename(to)}`);
  if (!SHOW_ALL) console.log(`\n  (${shown.length} of ${plan.rename.length} shown; --all lists every one)`);
  console.log('\nLeft alone:');
  plan.noMonth.slice(0, SHOW_ALL ? Infinity : 15).forEach((r) => console.log(`  ${rel(r.file_path)}`));
  console.log('\nNothing was renamed. Run with --apply to rename.');
  process.exit(0);
}

const logPath = path.join(__dirname, '..', 'data', `magazine-renames-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
const { done, failed } = run(plan.rename, logPath);
console.log(`Renamed ${done} of ${plan.rename.length}.`);
failed.forEach((f) => console.log(`  not renamed: ${rel(f.from)} (${f.error})`));
console.log(`Undo with: node scripts/rename-magazines.js --undo ${path.relative(process.cwd(), logPath)}`);
process.exit(failed.length ? 1 : 0);
