import React from 'react';

/**
 * One magazine, as a folder: every edition's issues are inside.
 *
 * The picture is the magazine's own logo, taken from where it is always
 * printed: the masthead across the top of the latest cover. Nothing is
 * fetched or stored, and it follows a redesign by itself.
 */
function MagazineFolder({ folder, onOpen }) {
  const { name, count, latest } = folder;
  const cover = latest?.thumbnail_url || null;

  return (
    <button
      type="button"
      onClick={onOpen}
      title={`${name}: ${count} ${count === 1 ? 'issue' : 'issues'}`}
      className="group relative mt-2 flex flex-col rounded-lg border border-hairline bg-surface text-left shadow-card transition duration-200 ease-out hover:-translate-y-0.5 hover:shadow-card-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {/* The folder's tab */}
      <span
        aria-hidden="true"
        className="absolute -top-2 left-3 h-2.5 w-14 rounded-t-md border border-b-0 border-hairline bg-surface"
      />

      {/* Masthead */}
      <div className="relative aspect-[5/2] w-full overflow-hidden rounded-t-lg bg-surface-sunken">
        {cover ? (
          <img
            src={cover}
            alt=""
            loading="lazy"
            className="absolute inset-0 h-full w-full object-cover object-top"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center px-3 text-center text-sm font-semibold text-ink-muted">
            {name}
          </div>
        )}
      </div>

      <div className="flex min-h-[3.75rem] flex-col justify-between gap-1 px-3 py-2.5">
        <h3 className="line-clamp-2 text-[0.8125rem] font-semibold leading-snug text-ink">
          {name}
        </h3>
        <div className="flex items-baseline justify-between gap-2 text-2xs text-ink-faint">
          <span className="tabular-nums">
            {count} {count === 1 ? 'issue' : 'issues'}
          </span>
          {latest?.issue_label && (
            <span className="shrink-0 tabular-nums" title="Latest issue">
              {latest.issue_label}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

/** Newest first. Issues with no date in the name sort by their number. */
export function compareIssues(a, b) {
  if (a.issue_estimated && b.issue_estimated && a.issue_number && b.issue_number) {
    return b.issue_number - a.issue_number;
  }
  return (
    (b.issue_sort || 0) - (a.issue_sort || 0) ||
    (b.issue_number || 0) - (a.issue_number || 0) ||
    (a.title || '').localeCompare(b.title || '')
  );
}

/** Issues grouped into folders, each knowing its latest issue. */
export function foldersFrom(issues) {
  const byKey = new Map();
  for (const issue of issues) {
    const key = issue.magazine_key || issue.magazine || issue.series || 'unknown';
    let folder = byKey.get(key);
    if (!folder) {
      folder = { key, name: issue.magazine || issue.series || 'Magazine', count: 0, latest: null, latestWithCover: null };
      byKey.set(key, folder);
    }
    folder.count++;
    if (!folder.latest || compareIssues(issue, folder.latest) < 0) folder.latest = issue;
    if (issue.thumbnail_url && (!folder.latestWithCover || compareIssues(issue, folder.latestWithCover) < 0)) {
      folder.latestWithCover = issue;
    }
  }
  // The logo comes from the latest issue that has a cover; the date shown is
  // the latest issue's either way.
  return [...byKey.values()].map((folder) => ({
    ...folder,
    latest: folder.latest.thumbnail_url || !folder.latestWithCover
      ? folder.latest
      : { ...folder.latest, thumbnail_url: folder.latestWithCover.thumbnail_url }
  }));
}

export default MagazineFolder;
