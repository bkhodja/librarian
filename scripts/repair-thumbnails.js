#!/usr/bin/env node
/**
 * Redraw the covers that are only stand-ins.
 *
 * When no renderer can open a PDF the library draws a grey "PDF" page and
 * records it like a real cover, so the file is not retried on every sweep.
 * Some of those failures were passing (a job cut off by a restart) and some
 * are files Ghostscript refuses but macOS reads. This finds every stand-in
 * and tries again with both renderers.
 *
 *   node scripts/repair-thumbnails.js            redraw
 *   node scripts/repair-thumbnails.js --dry-run  only list them
 */
const fs = require('fs');
const path = require('path');
const { db } = require('../server/database/init');
const thumbnails = require('../server/services/thumbnailGeneratorPdf2pic');

const DRY = process.argv.includes('--dry-run');

(async () => {
  const books = db.prepare(
    "SELECT id, title, file_path FROM books WHERE thumbnail_path LIKE '/thumbnails/book_%' AND lower(file_path) LIKE '%.pdf'"
  ).all();

  const standIns = [];
  for (const book of books) {
    if (await thumbnails.isPlaceholder(book.id)) standIns.push(book);
  }
  console.log(`${standIns.length} of ${books.length} PDF covers are stand-ins.`);

  let fixed = 0;
  const still = [];
  for (const book of standIns) {
    if (DRY) { console.log(`  ${book.id}  ${path.basename(book.file_path)}`); continue; }
    if (!fs.existsSync(book.file_path)) { still.push([book, 'file not found']); continue; }
    const result = await thumbnails.generateThumbnail(book.file_path, book.id);
    if (result.success && !result.isPlaceholder) fixed++;
    else still.push([book, result.error || 'no renderer could open it']);
  }

  if (!DRY) {
    console.log(`\nRedrawn: ${fixed}. Still a stand-in: ${still.length}.`);
    for (const [book, why] of still) console.log(`  ${book.id}  ${path.basename(book.file_path)}  (${why})`);
  }
  process.exit(0);
})();
