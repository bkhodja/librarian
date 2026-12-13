import React, { useEffect, useId, useMemo, useRef, useState } from 'react';

// Rows drawn at once. A library has thousands of authors; nobody scrolls that
// far, and typing two letters brings the list under this.
const MAX_ROWS = 100;

/**
 * The options a typed query matches, best first: those that start with it,
 * then those where a word starts with it, then those that merely contain it.
 * Within each group the given order is kept.
 */
export function matchOptions(options, query) {
  const q = query.trim().toLowerCase();
  if (!q) return options;

  const starts = [];
  const wordStarts = [];
  const contains = [];
  for (const option of options) {
    const label = String(option.label).toLowerCase();
    const at = label.indexOf(q);
    if (at === -1) continue;
    if (at === 0) starts.push(option);
    else if (new RegExp(`(^|[^\\p{L}\\p{N}])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(label)) wordStarts.push(option);
    else contains.push(option);
  }
  return [...starts, ...wordStarts, ...contains];
}

/**
 * A text box with a list under it that narrows as you type.
 *
 * Two uses:
 *
 * - Choosing one of `options` (the filter bar). `value` is an option's value,
 *   or '' for none; the box shows that option's label. Typing only searches —
 *   nothing changes until an option is picked, and leaving the box puts the
 *   current choice back. Emptying the box clears the choice.
 *
 * - `freeText`: writing something new with the existing values offered as
 *   completions (adding a tag). `value` is the text itself and `onChange`
 *   follows every keystroke. Enter, or picking a suggestion, calls
 *   `onSubmit` with the final text.
 *
 * The selection is held by value, so options arriving or leaving while the
 * list is open (the background tagger adds tags all the time) cannot move it.
 */
function Combobox({
  value,
  onChange,
  options,
  placeholder,
  title,
  className = '',
  inputClassName = '',
  freeText = false,
  onSubmit
}) {
  const listId = useId();
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const [open, setOpen] = useState(false);
  // What is being typed while choosing; null when the box shows the choice.
  const [draft, setDraft] = useState(null);
  const [active, setActive] = useState(-1);

  const selected = useMemo(
    () => (freeText ? null : options.find((o) => o.value === value)),
    [freeText, options, value]
  );

  const query = freeText ? value : draft ?? '';
  const shownText = freeText ? value : draft ?? (selected ? selected.label : value);

  const rows = useMemo(() => {
    const matched = matchOptions(options, query);
    // With nothing typed the list leads with the way back to "everything".
    if (!freeText && !query.trim()) return [{ value: '', label: placeholder, reset: true }, ...matched];
    return matched;
  }, [options, query, freeText, placeholder]);

  const visible = rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS) : rows;
  const hidden = rows.length - visible.length;

  // Enter takes the top match when choosing. When writing free text it takes
  // what was typed, unless the arrows have moved onto a suggestion.
  const startIndex = () => {
    if (freeText) return -1;
    if (!query.trim()) return Math.max(0, visible.findIndex((r) => r.value === value));
    return visible.length ? 0 : -1;
  };

  useEffect(() => {
    if (open) setActive(startIndex());
    // Only a new query or opening the list resets the highlight; options
    // refreshing in the background must not pull it away from the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query]);

  useEffect(() => {
    if (!open || active < 0) return;
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  // Whenever the box goes back to showing the choice while still focused
  // (after a pick, or Escape), select it so the next keystroke starts a new
  // search instead of being appended to the old label.
  const showingChoice = !freeText && draft === null;
  useEffect(() => {
    if (showingChoice && document.activeElement === inputRef.current) inputRef.current.select();
  }, [showingChoice, value]);

  const close = () => {
    setOpen(false);
    setDraft(null);
  };

  const pick = (row) => {
    if (freeText) {
      onChange(row.value);
      onSubmit?.(row.value);
    } else {
      onChange(row.value);
    }
    close();
  };

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (!visible.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => {
        const next = i + step;
        if (next >= visible.length) return freeText ? -1 : 0;
        if (next < (freeText ? -1 : 0)) return visible.length - 1;
        return next;
      });
    } else if (e.key === 'Enter') {
      if (open && active >= 0 && visible[active]) {
        e.preventDefault();
        pick(visible[active]);
      } else if (freeText) {
        e.preventDefault();
        onSubmit?.(value);
        close();
      } else if (draft !== null && !draft.trim()) {
        // The box was emptied: that is "no filter".
        e.preventDefault();
        if (value) onChange('');
        close();
      }
    } else if (e.key === 'Escape') {
      if (open) {
        // Keep it from also closing the dialog the box sits in.
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    }
  };

  const handleBlur = () => {
    if (!freeText && draft !== null && !draft.trim() && value) onChange('');
    close();
  };

  return (
    <div className={`relative ${className}`}>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        aria-label={title || placeholder}
        title={title}
        className={`w-full ${!freeText && value ? 'pr-6' : ''} ${inputClassName}`}
        value={shownText}
        placeholder={placeholder}
        // Browsers restore and autofill text boxes across reloads, which
        // would put the library behind a filter nobody set.
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => {
          if (freeText) onChange(e.target.value);
          else setDraft(e.target.value);
          setOpen(true);
        }}
        onFocus={(e) => {
          if (!freeText) e.target.select();
          setOpen(true);
        }}
        onMouseDown={(e) => {
          // A click that gives focus would otherwise place the caret on
          // mouseup and undo the select-all, leaving the old choice in the
          // way of what is typed next.
          if (!freeText && draft === null) {
            e.preventDefault();
            e.currentTarget.focus();
            e.currentTarget.select();
          }
          setOpen(true);
        }}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      />

      {!freeText && value && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Clear ${title || placeholder}`}
          className="absolute inset-y-0 right-0 flex w-6 items-center justify-center text-ink-faint hover:text-ink"
          // mousedown, so the box does not blur and reopen around the click.
          onMouseDown={(e) => {
            e.preventDefault();
            onChange('');
            close();
          }}
        >
          ×
        </button>
      )}

      {open && (visible.length > 0 || !freeText) && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          className="absolute left-0 top-full z-50 mt-1 max-h-72 w-max min-w-full max-w-xs overflow-y-auto rounded-md border border-hairline bg-surface py-1 text-xs shadow-card-hover"
          // Clicking in the list (or its scrollbar) must not blur the box.
          onMouseDown={(e) => e.preventDefault()}
        >
          {visible.length === 0 && (
            <li className="px-2.5 py-1.5 text-ink-faint">No match</li>
          )}
          {visible.map((row, index) => (
            <li
              key={row.reset ? '\u0000reset' : row.value}
              id={`${listId}-${index}`}
              data-index={index}
              role="option"
              aria-selected={!freeText && row.value === value}
              className={`flex cursor-pointer items-baseline justify-between gap-3 px-2.5 py-1.5 ${
                index === active ? 'bg-accent-soft text-accent-ink' : 'text-ink'
              } ${!freeText && row.value === value && !row.reset ? 'font-semibold' : ''} ${row.reset ? 'text-ink-muted' : ''}`}
              onMouseEnter={() => setActive(index)}
              onClick={() => pick(row)}
            >
              <span className="truncate">{row.label}</span>
              {row.count != null && (
                <span className="shrink-0 tabular-nums text-ink-faint">{row.count}</span>
              )}
            </li>
          ))}
          {hidden > 0 && (
            <li className="px-2.5 py-1.5 text-ink-faint">{hidden} more — keep typing</li>
          )}
        </ul>
      )}
    </div>
  );
}

export default Combobox;
