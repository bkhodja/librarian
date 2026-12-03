const path = require('path');

/**
 * Which magazine an issue belongs to, and when it came out.
 *
 * On disk every download makes its own folder, named by whoever uploaded it:
 * "The Economist UK", "The.Economist.USA.TruePDF", "The Economist (Web
 * Edition)", "FT Asia", "Financial Times Europe". The library shows one folder
 * per magazine whatever the edition, so the folder name is reduced to a key
 * ("economist", "financial times") and every issue with that key is grouped.
 * Nothing on disk is moved.
 */

// Editions, as they appear at the end of a folder name.
const REGIONS = [
  'south africa', 'new zealand', 'hong kong', 'middle east',
  'uk', 'us', 'usa', 'au', 'eu', 'me', 'sa',
  'australia', 'australian', 'europe', 'asia', 'international', 'india',
  'singapore', 'canada', 'philippines'
];

// Names that are the same magazine but do not reduce to the same key by
// themselves: abbreviations, misspellings, a transliterated umlaut.
const ALIASES = {
  ft: 'financial times',
  nyt: 'new york times',
  wsj: 'wall street journal',
  'la times': 'los angeles times',
  'ny daily news': 'new york daily news',
  'daily newa': 'daily news',
  'dauly news sun': 'daily news',
  'neue zuercher zeitung': 'neue zurcher zeitung',
  'suddeutsche zeitung vom': 'suddeutsche zeitung',
  'frankfurter allgemeine zeitung faz': 'frankfurter allgemeine zeitung',
  'spectator world': 'spectator',
  'chemical and engineering': 'chemical and engineering news',
  'australian diabetic living': 'diabetic living',
  'australian healthy food guide': 'healthy food guide'
};

// What to call a folder whose key came from an abbreviation.
const DISPLAY = {
  'b z': 'B.Z.',
  'boston globe': 'The Boston Globe',
  'financial times': 'Financial Times',
  'new york times': 'The New York Times',
  'wall street journal': 'The Wall Street Journal',
  'los angeles times': 'Los Angeles Times',
  'new york daily news': 'New York Daily News',
  'neue zurcher zeitung': 'Neue Zürcher Zeitung',
  'suddeutsche zeitung': 'Süddeutsche Zeitung',
  'frankfurter allgemeine zeitung': 'Frankfurter Allgemeine Zeitung'
};

/** "Amateur.Gardening.TruePDF" -> "Amateur Gardening"; the edition stays. */
function cleanName(raw = '') {
  let name = String(raw).normalize('NFC');
  // Dots and underscores stand in for spaces in scene-style names.
  if (!/\s/.test(name) || /_/.test(name)) name = name.replace(/[._]+/g, ' ');
  name = name
    .replace(/\btrue\s*pdf\b/gi, ' ')
    .replace(/\([^)]*\)/g, ' ') // "(Web Edition)"
    .replace(/\s+/g, ' ')
    .trim()
    // "Interni Italia Ottobre": the month of the issue, not part of the name.
    .replace(/(\S+ \S+) (?:ottobre|octobre|novembre|dicembre|settembre|septembre)$/i, '$1');
  return name;
}

function fold(text) {
  return text
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // Zürcher -> Zurcher
    .toLowerCase()
    .replace(/['’`]/g, '') // Men's -> mens
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}+]+/gu, ' ')
    .trim();
}

/** Drop a trailing edition ("UK", "South Africa") or the word "Magazine". */
function stripTail(words) {
  let changed = true;
  while (changed && words.length > 1) {
    changed = false;
    for (const region of REGIONS) {
      const tail = region.split(' ');
      if (words.length > tail.length &&
          tail.every((w, i) => fold(words[words.length - tail.length + i]) === w)) {
        words = words.slice(0, -tail.length);
        changed = true;
        break;
      }
    }
    const last = fold(words[words.length - 1]);
    if (words.length > 1 && (last === 'magazine' || last === 'edition')) {
      words = words.slice(0, -1);
      changed = true;
    }
  }
  return words;
}

/**
 * { key, base, clean } for a folder or file name. `clean` keeps the edition
 * ("The Economist UK"), `base` drops it ("The Economist"), `key` is what
 * issues are grouped by ("economist").
 */
function identify(raw) {
  const clean = cleanName(raw);
  const baseWords = stripTail(clean.split(' ').filter(Boolean));
  const base = baseWords.join(' ');
  let key = fold(base).replace(/^the\s+/, '');
  // An abbreviation can carry its own edition: "FT Asia" -> "ft".
  if (ALIASES[key]) key = ALIASES[key];
  return { key: key || fold(clean) || 'unknown', base: base || clean, clean };
}

/** The name an issue's magazine goes by on disk: its folder, else its file. */
function sourceName(row) {
  if (row.series) return row.series;
  const file = path.basename(row.file_path || '', path.extname(row.file_path || ''));
  // A loose file is named for the issue; drop the date to get the magazine.
  return file
    .replace(/[⁰¹²³⁴-⁹]+/g, ' ')
    .replace(/\b\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}\b|\b(?:19|20)\d\d(?:-\d\d){0,2}\b|\b\d{4,8}\b/g, ' ')
    .replace(/[\s\-–,]+$/g, '')
    .trim() || file || row.title || 'Unknown';
}

/**
 * Group magazine rows ({ id, series, file_path, title }) into folders.
 * Returns Map(id -> { key, name }).
 *
 * A folder made of one name keeps it whole ("Gardening Australia"); one that
 * merges editions takes the name without them ("Maxim").
 */
function groupMagazines(rows) {
  const groups = new Map();
  const byId = new Map();

  for (const row of rows) {
    const id = identify(sourceName(row));
    let group = groups.get(id.key);
    if (!group) groups.set(id.key, (group = { clean: new Map(), base: new Map() }));
    group.clean.set(id.clean, (group.clean.get(id.clean) || 0) + 1);
    group.base.set(id.base, (group.base.get(id.base) || 0) + 1);
    byId.set(row.id, id.key);
  }

  const names = new Map();
  for (const [key, group] of groups) {
    let name = DISPLAY[key];
    if (!name) {
      const variants = group.clean.size === 1 ? group.clean : group.base;
      // The commonest spelling; the longer one on a tie ("The Boston Globe").
      name = [...variants].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0][0];
    }
    names.set(key, name);
  }

  const result = new Map();
  for (const [id, key] of byId) result.set(id, { key, name: names.get(key) });
  return result;
}

// ---------------------------------------------------------------------------
// Issue dates
// ---------------------------------------------------------------------------

const SUPERSCRIPTS = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
const MONTH_WORD = /(?<![\p{L}])(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|januar|februar|märz|maerz|mai|juni|juli|oktober|dezember|ottobre|janvier|février|fevrier|mars|avril|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre)(?![\p{L}])/iu;
const MONTH_PREFIX = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// German, Italian and French names whose first three letters are not the English ones.
const MONTH_FOREIGN = {
  marz: 3, maerz: 3, mai: 5, juni: 6, juli: 7, oktober: 10, dezember: 12, ottobre: 10,
  fevrier: 2, avril: 4, juin: 6, juillet: 7, aout: 8
};
const SEASONS = { spring: 3, summer: 6, fall: 9, autumn: 9, winter: 12, christmas: 12 };

function monthNumber(word) {
  const plain = word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return MONTH_FOREIGN[plain] || MONTH_PREFIX.indexOf(plain.slice(0, 3)) + 1;
}

const validDay = (d) => d >= 1 && d <= 31;
const validMonth = (m) => m >= 1 && m <= 12;

/**
 * The date in an issue's title or file name: { year, month, day, issue },
 * zero where it does not say. Titles come from whoever named the file:
 * "October 12, 2026", "07.20.2026", "08.2026", "17th23rd October, 2026",
 * "2026-12-01", "⁰⁵¹¹²⁰²⁶" and "051126" (day, month, year), "0511" (day and
 * month only), "1.October.2016", "Issue 257".
 */
function parseIssueDate(text = '', near = null) {
  const s = String(text).replace(/[⁰¹²³⁴-⁹]/g, (c) => SUPERSCRIPTS[c]).replace(/_/g, ' ');
  let year = 0;
  let month = 0;
  let day = 0;
  let m;

  // Two numbers and a year say nothing about which is the month: the same
  // uploaders write "07.20.2026", "06.11.26" for 6 November and "11 05 26"
  // for 5 November. When both readings are dates, take the one nearer the
  // day the file arrived; with nothing to go by, the month comes first.
  const setFromPair = (a, b, y, monthFirst = true) => {
    const readings = [[a, b], [b, a]]
      .filter(([mo, d]) => validMonth(mo) && validDay(d));
    if (readings.length === 0) return false;
    let pick = readings.find(([mo]) => mo === (monthFirst ? a : b)) || readings[0];
    if (readings.length === 2 && a !== b && near) {
      const distance = ([mo, d]) => Math.abs(Date.UTC(y, mo - 1, d) - near.getTime());
      pick = distance(readings[0]) <= distance(readings[1]) ? readings[0] : readings[1];
    }
    [month, day, year] = [pick[0], pick[1], y];
    return true;
  };
  const fullYear = (y) => (y < 100 ? 2000 + y : y);

  // 2026-08-01, "2026 11 30" (underscores in the file name), 2026-12
  if ((m = s.match(/(?<!\d)((?:19|20)\d\d)[-. ](\d\d)[-. ](\d\d)(?!\d)/)) && validMonth(+m[2]) && validDay(+m[3])) {
    [year, month, day] = [+m[1], +m[2], +m[3]];
  } else if ((m = s.match(/(?<!\d)((?:19|20)\d\d)-(\d\d)(?!\d)/)) && validMonth(+m[2])) {
    [year, month] = [+m[1], +m[2]];
  }
  // 07.20.2026, 06.11.26, "11 05 26", 05-11-2026, and 08.3.20260 with its
  // stray digit after the year
  if (!year && (m = s.match(/(?<!\d)(\d{1,2})[./ -](\d{1,2})[./ -]((?:19|20)\d\d|\d\d)(?!\d\d)/))) {
    setFromPair(+m[1], +m[2], fullYear(+m[3]));
  }
  // 08.2026
  if (!year && (m = s.match(/(?<!\d)(\d{1,2})[./]((?:19|20)\d\d)(?!\d)/)) && validMonth(+m[1])) {
    [month, year] = [+m[1], +m[2]];
  }
  // 05112026 and 051126 — run together, day first
  if (!year && (m = s.match(/(?<!\d)(\d\d)(\d\d)((?:19|20)\d\d|\d\d)(?!\d)/))) {
    setFromPair(+m[1], +m[2], fullYear(+m[3]), false);
  }

  if (!year) {
    const years = (s.match(/(?<!\d)(?:19|20)\d\d(?!\d)/g) || []).map(Number);
    if (years.length) {
      year = years[years.length - 1];
      // "Winter 2026 2027", "Décembre 2026 - Janvier 2027": an issue that
      // straddles the new year belongs to the year it came out in.
      if (years.length > 1 && year === years[years.length - 2] + 1) year -= 1;
    }
  }

  if (!month) {
    const word = s.match(MONTH_WORD);
    if (word) {
      month = monthNumber(word[1]);
      // "October 12", "12 October", "10. November"
      // "October 1723" is the 17th to the 23rd.
      const after = s.slice(word.index + word[0].length).match(/^[\s.\-]+(?!(?:19|20)\d\d)(\d{1,2})(?:\d\d)?(?!\d)/);
      // A range gives the first day: "7 -13 November", "17th23rd October".
      const before = s.slice(0, word.index).match(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)?(?:\s*[-–]\s*\d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th))?[\s.\-]*$/);
      day = +(before?.[1] || after?.[1] || 0);
      if (!validDay(day)) day = 0;
    } else {
      const season = s.match(/\b(spring|summer|fall|autumn|winter|christmas)\b/i);
      if (season) month = SEASONS[season[1].toLowerCase()];
    }
  }

  // 0511 — day and month, no year anywhere
  if (!year && !month && (m = s.match(/(?<!\d)(\d\d)(\d\d)(?!\d)/)) && validDay(+m[1]) && validMonth(+m[2])) {
    [day, month] = [+m[1], +m[2]];
  }

  const issue = +(s.match(/\b(?:issue|no\.?|nr\.?|#)\s*(\d+)/i)?.[1] || 0);
  return {
    year,
    month: validMonth(month) ? month : 0,
    day: validDay(day) ? day : 0,
    issue
  };
}

/**
 * When an issue came out, for sorting and for the card.
 * `sort` is yyyymmdd (zeros for what is unknown), `label` is what to show.
 * A title with no date at all falls back to the day the file arrived.
 */
function issueDate(row) {
  const file = path.basename(row.file_path || '', path.extname(row.file_path || ''));
  const added = row.date_added ? new Date(String(row.date_added).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(row.date_added) ? '' : 'Z')) : null;
  const addedOk = Boolean(added) && !Number.isNaN(added.getTime());
  const near = addedOk ? added : null;

  // Whichever of the title and the file name says more: the file is often
  // the fuller ("1.October.2016" against a title left as "(anonymous)").
  const fromTitle = parseIssueDate(row.title, near);
  const fromFile = parseIssueDate(file, near);
  const detail = (x) => (x.year ? 4 : 0) + (x.month ? 2 : 0) + (x.day ? 1 : 0);
  const best = detail(fromFile) > detail(fromTitle) ? fromFile : fromTitle;
  const d = { ...best, issue: fromTitle.issue || fromFile.issue };

  // "NYT 0511": the year is the one in which that day last came round before
  // the file arrived.
  if (!d.year && d.month && addedOk) {
    d.year = added.getUTCFullYear();
    if (d.month > added.getUTCMonth() + 2) d.year -= 1;
  }

  if (!d.year) {
    if (!addedOk) return { sort: 0, issue: d.issue, label: '', estimated: true, year: 0, month: 0, day: 0 };
    return {
      year: 0,
      month: 0,
      day: 0,
      sort: added.getUTCFullYear() * 10000 + (added.getUTCMonth() + 1) * 100 + added.getUTCDate(),
      issue: d.issue,
      label: '',
      estimated: true
    };
  }

  const monthName = d.month ? MONTH_PREFIX[d.month - 1].replace(/^./, (c) => c.toUpperCase()) : '';
  const label = d.day ? `${d.day} ${monthName} ${d.year}` : monthName ? `${monthName} ${d.year}` : String(d.year);
  return {
    sort: d.year * 10000 + d.month * 100 + d.day,
    issue: d.issue,
    label,
    estimated: false,
    year: d.year,
    month: d.month,
    day: d.day
  };
}

module.exports = { cleanName, identify, groupMagazines, parseIssueDate, issueDate };
