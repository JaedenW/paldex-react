import { Link } from 'react-router';
import type { Element } from '../types';
import { elementColours } from '../Utils/elements';
import { textOn } from '../Utils/colour';
import { cn } from '../Utils/cn';

export default function ElementBadge({
  element,
  linked = true,
  size = 'md',
  className,
}: {
  /** Nothing is shown for an attack that has none */
  element?: Element;
  /** Renders a link to the element page; turn off inside another link. */
  linked?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  if (!element) return null;
  const classes = cn(
    'inline-flex items-center rounded-full font-semibold ring-1 ring-black/10 ring-inset',
    size === 'sm' && 'h-6 px-2.5 text-xs',
    size === 'md' && 'h-7 px-3 text-sm',
    size === 'lg' && 'h-9 px-4 text-base',
    linked && 'transition hover:brightness-110',
    className
  );
  const colour = elementColours[element] ?? '#8c8a82';
  const style = { backgroundColor: colour, color: textOn(colour) };
  return linked ? (
    <Link
      to={`/elements#${element.toLowerCase()}`}
      className={classes}
      style={style}
    >
      {element}
    </Link>
  ) : (
    <span className={classes} style={style}>
      {element}
    </span>
  );
}
