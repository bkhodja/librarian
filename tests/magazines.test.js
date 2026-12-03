const { identify, groupMagazines, parseIssueDate, issueDate } = require('../server/services/magazines');

const M = '/Volumes/Storage/Magazines';
let nextId = 1;
const issue = (series, file = 'x.pdf') => ({
  id: nextId++,
  series,
  file_path: series ? `${M}/${series}/${file}` : `${M}/${file}`,
  title: file.replace(/\.pdf$/, '')
});

function folders(rows) {
  const grouped = groupMagazines(rows);
  const out = {};
  for (const row of rows) {
    const { name } = grouped.get(row.id);
    out[name] = (out[name] || 0) + 1;
  }
  return out;
}

describe('one folder per magazine', () => {
  test('editions of a magazine share a folder, named without the edition', () => {
    expect(folders([
      issue('The Economist'), issue('The Economist UK'), issue('The Economist US'),
      issue('The Economist USA'), issue('The.Economist.USA.TruePDF'),
      issue('The Economist (Web Edition)')
    ])).toEqual({ 'The Economist': 6 });

    expect(folders([
      issue('Maxim'), issue('Maxim Australia'), issue('Maxim India'), issue('Maxim SA'), issue('Maxim USA')
    ])).toEqual({ Maxim: 5 });

    expect(folders([issue('FHM South Africa'), issue('FHM US'), issue('Playboy New Zealand')]))
      .toEqual({ FHM: 2, 'Playboy New Zealand': 1 });
  });

  test('abbreviations and misspellings join the full name', () => {
    expect(folders([
      issue('FT Asia'), issue('FT ME'), issue('Financial Times Europe'), issue('Financial Times'),
      issue(null, 'FT UK.pdf')
    ])).toEqual({ 'Financial Times': 5 });

    expect(folders([issue('NYT'), issue('NYT International'), issue('The New York Times')]))
      .toEqual({ 'The New York Times': 3 });
    expect(folders([issue('LA Times'), issue('Los Angeles Times')])).toEqual({ 'Los Angeles Times': 2 });
    expect(folders([issue('Daily Newa'), issue('Daily News'), issue('Daily News')])).toEqual({ 'Daily News': 3 });
    expect(folders([issue('Neue Zuercher Zeitung'), issue('Neue Zürcher Zeitung')]))
      .toEqual({ 'Neue Zürcher Zeitung': 2 });
  });

  test('scene-style names are read as words', () => {
    expect(identify('Amateur.Gardening.TruePDF').clean).toBe('Amateur Gardening');
    expect(folders([issue('Total.Film'), issue('Total.Film.TruePDF')])).toEqual({ 'Total Film': 2 });
    expect(folders([issue("Men's Health South Africa"), issue('Mens.Health.South.Africa.TruePDF')]))
      .toEqual({ "Men's Health": 2 });
  });

  test('a folder made of one name keeps its edition', () => {
    expect(folders([issue('Gardening Australia')])).toEqual({ 'Gardening Australia': 1 });
    expect(folders([issue('People USA'), issue('People.USA.TruePDF')])).toEqual({ 'People USA': 2 });
  });

  test('different magazines stay apart', () => {
    const result = folders([
      issue('The Guardian'), issue('Guardian G2'), issue('Guardian Journal'),
      issue('The Week UK'), issue('The Week Junior USA'),
      issue('USA Today'), issue('Us.Weekly.TruePDF'),
      issue('Elle Canada'), issue('Elle Decoration UK')
    ]);
    expect(Object.keys(result).sort()).toEqual([
      'Elle Canada', 'Elle Decoration UK', 'Guardian G2', 'Guardian Journal',
      'The Guardian', 'The Week Junior USA', 'The Week UK', 'USA Today', 'Us Weekly'
    ]);
  });

  test('a month at the end of a folder name is not part of the magazine', () => {
    expect(identify('Interni.Italia.Ottobre.TruePDF').base).toBe('Interni Italia');
    expect(folders([issue('B.Z')])).toEqual({ 'B.Z.': 1 });
  });

  test('"The" does not split a magazine', () => {
    expect(folders([issue('Boston Globe'), issue('The Boston Globe'), issue('The Boston Globe')]))
      .toEqual({ 'The Boston Globe': 3 });
  });
});

describe('issue dates', () => {
  const sortOf = (title, added = '2026-11-06 10:00:00', file = '') =>
    issueDate({ title, file_path: file, date_added: added }).sort;

  test('the formats the files arrive in', () => {
    expect(sortOf('The New Yorker - October 12, 2026')).toBe(20261012);
    expect(sortOf('The New Yorker 07.20.2026')).toBe(20260720);
    expect(sortOf('The New Yorker 08.3.20260')).toBe(20260803);
    expect(sortOf('Food & Wine USA 08.2026')).toBe(20260800);
    expect(sortOf('The Economist UK Edition 17th23rd October, 2026')).toBe(20261017);
    expect(sortOf('The Economist - 7 -13 November, 2026')).toBe(20261107);
    expect(sortOf('FT Asia 2026-12-01')).toBe(20261201);
    expect(sortOf('Daily-Mail-11-nov-2026')).toBe(20261111);
    expect(sortOf('New Scientist US No 3617, October 1723, 2026')).toBe(20261017);
    expect(sortOf('Maxim USA - July 2019')).toBe(20190700);
    expect(sortOf('The Local Palate - Winter 2026 2027')).toBe(20261200);
    expect(sortOf('Vogue No. 1073 - Décembre 2026 - Janvier 2027')).toBe(20261200);
    expect(sortOf('BBC Top Gear UK 2026-12')).toBe(20261200);
    expect(sortOf('B.Z. - 10. November 2026')).toBe(20261110);
    expect(sortOf('1.October.2016')).toBe(20161001);
    expect(sortOf('Maxim Australia - August 2019')).toBe(20190800);
    expect(sortOf('Air Fryer Cookbook Issue 23, Christmas 2026')).toBe(20261200);
  });

  test('digits run together, superscript or not, day first', () => {
    expect(sortOf('FT Asia ⁰⁵¹¹²⁰²⁶', '2026-11-05 12:00:00')).toBe(20261105);
    expect(sortOf('FT Asia ¹¹¹¹²⁰²⁶', '2026-11-11 12:00:00')).toBe(20261111);
    expect(sortOf('New York Post 051126')).toBe(20261105);
  });

  test('day and month in either order: the reading nearer the arrival wins', () => {
    expect(sortOf('Daily News Thu, 11 05 26', '2026-11-06 10:00:00')).toBe(20261105);
    expect(sortOf('Newsweek 06.11.26 int', '2026-11-07 10:00:00')).toBe(20261106);
    expect(sortOf('Time 09.11.26', '2026-11-10 10:00:00')).toBe(20261109);
    expect(sortOf('Chicago-Tribune-05-11-2026', '2026-11-06 10:00:00')).toBe(20261105);
    expect(sortOf('The New York Times International Edition 2026 11 30')).toBe(20261130);
    // Nothing to go by: month first.
    expect(parseIssueDate('The New Yorker 07.06.2026')).toMatchObject({ year: 2026, month: 7, day: 6 });
  });

  test('a date with no year takes the year the file arrived', () => {
    expect(sortOf('NYT 0511', '2026-11-06 01:00:00')).toBe(20261105);
    expect(sortOf('NYT 3012', '2027-01-02 01:00:00')).toBe(20261230);
  });

  test('the file name fills in for a title that says nothing', () => {
    expect(sortOf('(anonymous)', '2026-11-06 10:00:00', `${M}/Cell/Cell-22.September.2016.pdf`)).toBe(20160922);
  });

  test('no date at all falls back to the arrival day, and says so', () => {
    const d = issueDate({ title: 'National Geographic Kids UK Issue 257', file_path: '', date_added: '2026-11-06 10:00:00' });
    expect(d).toMatchObject({ sort: 20261106, issue: 257, estimated: true, label: '' });
  });

  test('a year is not mistaken for a day and month', () => {
    expect(parseIssueDate('Coding Tricks and Tips 2026')).toMatchObject({ year: 2026, month: 0, day: 0 });
  });
});
