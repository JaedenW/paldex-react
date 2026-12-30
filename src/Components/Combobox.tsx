import React from 'react';
import { cn } from '../Utils/cn';

/**
 * A text box with a dropdown of suggestions: arrow keys move, Enter picks,
 * Escape closes. What the suggestions are, and what picking one does, is up
 * to the caller.
 */
export default function Combobox<T>({
  label,
  placeholder,
  suggest,
  onPick,
  keyOf,
  render,
  emptyHint,
  disabled,
  inputId,
  current,
  className,
}: {
  label: string;
  placeholder: string;
  /** Matches for what has been typed, best first */
  suggest: (query: string) => T[];
  onPick: (item: T) => void;
  keyOf: (item: T) => string;
  render: (item: T) => React.ReactNode;
  /** Shown when nothing has been typed yet */
  emptyHint?: string;
  disabled?: boolean;
  /** For a visible <label> to point at */
  inputId?: string;
  /** What is chosen now, shown in the box until something is typed */
  current?: React.ReactNode;
  className?: string;
}) {
  const id = React.useId();
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [index, setIndex] = React.useState(0);
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLUListElement>(null);
  const items = React.useMemo(
    () => (query.trim() ? suggest(query) : []),
    [query, suggest]
  );

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]);

  React.useEffect(() => {
    if (open)
      listRef.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index, open]);

  const pick = (item: T | undefined) => {
    if (item === undefined) return;
    onPick(item);
    setQuery('');
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setIndex((i) => Math.max(0, Math.min(i + 1, items.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && open) {
      e.preventDefault();
      pick(items[index]);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      setOpen(false);
    }
  };

  const listId = `${id}-list`;
  // with nothing typed there is only the hint to show, if there is one
  const showing = open && (!!query.trim() || !!emptyHint);
  return (
    <div
      ref={wrapRef}
      onBlur={(e) => {
        // nothing takes focus when the list's scrollbar is pressed
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
          setOpen(false);
      }}
      className={cn('relative', className)}
    >
      <input
        id={inputId}
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={showing}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-describedby={`${id}-current`}
        aria-activedescendant={
          open && items[index] ? `${id}-${keyOf(items[index])}` : undefined
        }
        autoComplete="off"
        disabled={disabled}
        value={query}
        placeholder={current ? '' : placeholder}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        className="h-11 w-full rounded-full border bg-pw-field px-4 outline-none focus:border-pw-teal disabled:opacity-50"
      />
      {/* a status, so a new choice is read out; it also describes the box */}
      <div
        id={`${id}-current`}
        role="status"
        className="pointer-events-none absolute inset-y-0 right-4 left-4 flex items-center gap-2"
      >
        {current && !query && (
          <>
            <span className="sr-only">Chosen: </span>
            <span className="flex min-w-0 flex-1 items-center gap-2 font-semibold">
              {current}
            </span>
            <span className="shrink-0 text-xs text-pw-muted">
              Type to change
            </span>
          </>
        )}
      </div>
      {showing && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-2xl border bg-pw-paper p-1 shadow-lift"
        >
          {items.map((item, i) => (
            <li
              key={keyOf(item)}
              id={`${id}-${keyOf(item)}`}
              role="option"
              aria-selected={i === index}
              onMouseMove={() => setIndex(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(item)}
              className={cn(
                'cursor-pointer rounded-xl px-3 py-1.5',
                i === index && 'bg-pw-cream'
              )}
            >
              {render(item)}
            </li>
          ))}
          {query.trim() && items.length === 0 && (
            <li className="px-3 py-3 text-center text-sm text-pw-muted">
              No matches for “{query}”
            </li>
          )}
          {!query.trim() && emptyHint && (
            <li className="px-3 py-3 text-center text-sm text-pw-muted">
              {emptyHint}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
