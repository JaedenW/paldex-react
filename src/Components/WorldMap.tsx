import React from 'react';
import { palIcon } from '../data';
import { cn } from '../Utils/cn';
import { formatCoords } from '../Utils/map';
import {
  clamp,
  clampView,
  fitPoints,
  fitSpan,
  fitView,
  layerById,
  nearestMarker,
  pxPerUnit,
  toScreen,
  toWorld,
  zoomAround,
  type MapDef,
  type MapMarker,
  type Size,
  type TimeOfDay,
  type View,
} from '../Utils/worldmap';

export interface SpawnSet {
  id: string;
  colour: string;
  day: [number, number][];
  night: [number, number][];
}

export interface WorldMapHandle {
  flyTo(x: number, y: number, span?: number): void;
  fit(points?: [number, number][]): void;
  zoomBy(factor: number): void;
  reset(): void;
}

// the pictures' own edge colour, so the map has no visible border
const BACKGROUND = '#0d151c';
const SPAWN_OUTLINE = '#081420';
// marks the selected marker, picked-out markers and a pin
const RING = '#fde047';

// Pal pictures for Alpha and predator markers, shared by every map
const icons = new Map<string, HTMLImageElement | undefined>();
// maps waiting for a picture, by Pal: two can be drawn while it loads
const waiting = new Map<string, Set<() => void>>();
function icon(id: string, onLoad: () => void) {
  if (icons.has(id)) {
    waiting.get(id)?.add(onLoad);
    return icons.get(id); // undefined until it has loaded
  }
  icons.set(id, undefined);
  waiting.set(id, new Set([onLoad]));
  const img = new Image();
  img.onload = () => {
    icons.set(id, img);
    waiting.get(id)?.forEach((redraw) => redraw());
    waiting.delete(id);
  };
  img.src = palIcon({ id });
  return undefined;
}

const easeInOut = (t: number) =>
  t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

/**
 * The map: a picture with markers and spawn dots drawn over it on a canvas.
 * Drag to pan, wheel or pinch to zoom, tap a marker to select it. The view lives
 * in a ref and is redrawn directly, so panning never re-renders React.
 */
const WorldMap = React.forwardRef<
  WorldMapHandle,
  {
    map: MapDef;
    markers: MapMarker[];
    spawns: SpawnSet[];
    time: TimeOfDay;
    selectedId?: string;
    /** Markers to pick out with a ring and their name, at any zoom */
    highlightIds?: Set<string>;
    /** How far to zoom in, from the whole map, before every marker shows its name */
    labelZoom?: number;
    /** A point to mark on the map */
    pin?: [number, number];
    /** It sits in a scrolling page: leave touch and wheel scrolling alone until tapped */
    inPage?: boolean;
    /** The view to open with, such as one from a shared link */
    initialView?: View;
    /** Pixels at each edge covered by controls: framing and flying to a place keep it clear of them */
    insets?: { top: number; right: number; bottom: number; left: number };
    onSelect: (marker: MapMarker | undefined) => void;
    /** Called with the map position of a tap that missed every marker */
    onTap?: (x: number, y: number) => void;
    /** Called a moment after the view stops changing */
    onViewChange?: (view: View) => void;
    className?: string;
  }
>(function WorldMap(
  {
    map,
    markers,
    spawns,
    time,
    selectedId,
    highlightIds,
    labelZoom = 2.6,
    pin,
    inPage,
    initialView,
    insets,
    onSelect,
    onTap,
    onViewChange,
    className,
  },
  ref
) {
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const coordsRef = React.useRef<HTMLSpanElement>(null);
  const awakeRef = React.useRef(!inPage);
  const sizeRef = React.useRef<Size>({ w: 0, h: 0 });
  const viewRef = React.useRef<View>({ cx: 0, cy: 0, span: 1 });
  const rafRef = React.useRef(0);
  const flyRef = React.useRef(0);
  const notifyTimer = React.useRef<number | undefined>(undefined);
  const lowRef = React.useRef<HTMLImageElement | undefined>(undefined);
  const fullRef = React.useRef<HTMLImageElement | undefined>(undefined);
  const fullRequested = React.useRef(false);
  const [picture, setPicture] = React.useState<'loading' | 'ready' | 'failed'>(
    'loading'
  );
  // inside a page, the map only takes over scrolling once it has been touched
  const [awake, setAwake] = React.useState(!inPage);
  const [size, setSize] = React.useState<Size>({ w: 0, h: 0 });
  const [hover, setHover] = React.useState<{
    marker: MapMarker;
    x: number;
    y: number;
  }>();

  // everything the draw loop reads, kept in a ref so it never goes stale
  const latest = {
    map,
    markers,
    spawns,
    time,
    selectedId,
    highlightIds,
    labelZoom,
    pin,
    insets,
    onViewChange,
  };
  const live = React.useRef(latest);
  live.current = latest;

  const width = map.bounds.right - map.bounds.left;
  const minSpan = width / 45;

  /**
   * A view that frames the given ground inside the free area (the box minus the
   * insets): `span` is how many units fit across the free area, and the centre
   * lands in the middle of it rather than in the middle of the screen.
   */
  const framed = React.useCallback(
    (cx: number, cy: number, freeSpan: number): View => {
      const s = sizeRef.current;
      const i = live.current.insets ?? { top: 0, right: 0, bottom: 0, left: 0 };
      const freeW = Math.max(120, s.w - i.left - i.right);
      const span = (freeSpan * s.w) / freeW;
      const k = s.w / span;
      const icx = i.left + freeW / 2;
      const icy = i.top + Math.max(120, s.h - i.top - i.bottom) / 2;
      return {
        span,
        cx: cx - (icx - s.w / 2) / k,
        cy: cy + (icy - s.h / 2) / k,
      };
    },
    []
  );

  /** The whole map, or these points, framed inside the free area */
  const fitFree = React.useCallback(
    (points?: [number, number][]): View => {
      const s = sizeRef.current;
      const b = live.current.map.focus ?? live.current.map.bounds;
      const i = live.current.insets ?? { top: 0, right: 0, bottom: 0, left: 0 };
      const free = {
        w: Math.max(120, s.w - i.left - i.right),
        h: Math.max(120, s.h - i.top - i.bottom),
      };
      if (points && points.length) {
        const v = fitPoints(points, b, free, minSpan * 3);
        return framed(v.cx, v.cy, v.span);
      }
      const v = fitView(b, free);
      return framed(v.cx, v.cy, v.span);
    },
    [framed, minSpan]
  );

  const draw = React.useCallback(() => {
    rafRef.current = 0;
    const canvas = canvasRef.current;
    const s = sizeRef.current;
    if (!canvas || s.w === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const {
      map: m,
      markers: marks,
      spawns: sets,
      time: tod,
      selectedId: sel,
      highlightIds: bright,
      labelZoom: nameAt,
      pin: pinned,
    } = live.current;
    // sized here, as the pixel ratio can change while the box stays the same
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(s.w * dpr);
    const ch = Math.round(s.h * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, s.w, s.h);

    const view = viewRef.current;
    const scale = pxPerUnit(view, s);
    const b = m.bounds;

    // the picture: only the part that is on screen, from the best version loaded
    const low = lowRef.current;
    const hi = fullRef.current;
    if (
      low &&
      !fullRequested.current &&
      scale > (low.naturalWidth / (b.right - b.left)) * 0.85
    ) {
      fullRequested.current = true;
      const img = new Image();
      img.onload = () => {
        if (live.current.map !== m) return; // the map changed while it loaded
        fullRef.current = img;
        requestDraw();
      };
      img.src = m.full;
    }
    const img = hi ?? low;
    if (img) {
      const [x0, y0] = toWorld(view, s, 0, 0);
      const [x1, y1] = toWorld(view, s, s.w, s.h);
      const mw = b.right - b.left;
      const mh = b.top - b.bottom;
      const u0 = clamp((x0 - b.left) / mw, 0, 1);
      const u1 = clamp((x1 - b.left) / mw, 0, 1);
      const v0 = clamp((b.top - y0) / mh, 0, 1);
      const v1 = clamp((b.top - y1) / mh, 0, 1);
      if (u1 > u0 && v1 > v0) {
        const [dx0, dy0] = toScreen(view, s, b.left + u0 * mw, b.top - v0 * mh);
        const [dx1, dy1] = toScreen(view, s, b.left + u1 * mw, b.top - v1 * mh);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          img,
          u0 * img.naturalWidth,
          v0 * img.naturalHeight,
          (u1 - u0) * img.naturalWidth,
          (v1 - v0) * img.naturalHeight,
          dx0,
          dy0,
          dx1 - dx0,
          dy1 - dy0
        );
      }
    }

    // spawn points: one path per Pal, so overlaps stay one flat colour
    // sized against the Palpagos map, so a smaller map doesn't get bigger dots
    const pr = clamp(scale * ((b.right - b.left) / 3158) * 7, 2, 10);
    for (const set of sets) {
      const pts = [
        ...(tod !== 'night' ? set.day : []),
        ...(tod !== 'day' ? set.night : []),
      ];
      ctx.fillStyle = set.colour;
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      for (const [x, y] of pts) {
        const [sx, sy] = toScreen(view, s, x, y);
        if (sx < -pr || sy < -pr || sx > s.w + pr || sy > s.h + pr) continue;
        ctx.moveTo(sx + pr, sy);
        ctx.arc(sx, sy, pr, 0, Math.PI * 2);
      }
      ctx.fill();
      // an outline, so a dot shows up on ground of its own colour
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1;
      ctx.strokeStyle = SPAWN_OUTLINE;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // markers, with the selected one on top; names appear as you zoom in
    const zoom = fitSpan(b, s) / view.span;
    const r = clamp(4.2 + 2.7 * Math.log2(Math.max(zoom, 0.5)), 3.6, 13);
    const labelled = zoom > nameAt;
    const taken = new Set<string>();
    // picked-out markers over the rest, and the selected one over those
    const rank = (mk: MapMarker) =>
      mk.id === sel ? 2 : bright?.has(mk.id) ? 1 : 0;
    const onScreen = marks
      .map((mk) => ({ mk, p: toScreen(view, s, mk.x, mk.y) }))
      .filter(
        ({ p }) =>
          p[0] > -20 && p[1] > -20 && p[0] < s.w + 20 && p[1] < s.h + 20
      )
      .sort((a, c) => rank(a.mk) - rank(c.mk));
    for (const { mk, p } of onScreen) {
      const def = layerById.get(mk.layer);
      if (!def) continue;
      const selected = mk.id === sel;
      const picked = selected || !!bright?.has(mk.id);
      const rr = picked ? r + 2 : r;
      if (picked) {
        ctx.beginPath();
        ctx.arc(p[0], p[1], rr + (selected ? 5 : 3), 0, Math.PI * 2);
        ctx.strokeStyle = RING;
        ctx.lineWidth = selected ? 3 : 2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(p[0], p[1], rr, 0, Math.PI * 2);
      ctx.fillStyle = def.colour;
      ctx.fill();
      ctx.lineWidth = rr < 6 ? 1.2 : 2;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      if (rr >= 8) {
        const pic = mk.pal ? icon(mk.pal, requestDraw) : undefined;
        if (pic) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(p[0], p[1], rr - 1.5, 0, Math.PI * 2);
          ctx.clip();
          ctx.drawImage(pic, p[0] - rr, p[1] - rr, rr * 2, rr * 2);
          ctx.restore();
        } else {
          ctx.fillStyle = '#fff';
          ctx.font = `700 ${Math.round(rr * 1.15)}px Inter, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(def.glyph, p[0], p[1] + 0.5);
        }
      }
      if (labelled || picked) {
        const cell = `${Math.floor(p[0] / 80)},${Math.floor(p[1] / 18)}`;
        if (!picked && taken.has(cell)) continue;
        taken.add(cell);
        ctx.font = '600 12px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = 'rgba(8,20,32,0.9)';
        ctx.strokeText(mk.name, p[0] + rr + 5, p[1]);
        ctx.fillStyle = '#fff';
        ctx.fillText(mk.name, p[0] + rr + 5, p[1]);
      }
    }

    if (pinned) {
      const [px, py] = toScreen(view, s, pinned[0], pinned[1]);
      ctx.beginPath();
      ctx.arc(px, py, 9, 0, Math.PI * 2);
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        ctx.moveTo(px + dx * 6, py + dy * 6);
        ctx.lineTo(px + dx * 15, py + dy * 15);
      }
      ctx.strokeStyle = 'rgba(8,20,32,0.9)';
      ctx.lineWidth = 4.5;
      ctx.stroke();
      ctx.strokeStyle = RING;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    // requestDraw is built from this callback and never changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requestDraw = React.useCallback(() => {
    if (!rafRef.current) rafRef.current = requestAnimationFrame(draw);
  }, [draw]);

  /** Applies a view, redraws, and tells the parent once it settles */
  const setView = React.useCallback(
    (next: View) => {
      viewRef.current = clampView(
        next,
        live.current.map.bounds,
        sizeRef.current,
        minSpan
      );
      requestDraw();
      window.clearTimeout(notifyTimer.current);
      notifyTimer.current = window.setTimeout(
        () => live.current.onViewChange?.(viewRef.current),
        400
      );
    },
    [minSpan, requestDraw]
  );

  // where a flight is heading, so that quick presses of a zoom button add up
  const flyingTo = React.useRef<View | undefined>(undefined);
  const stopFlying = React.useCallback(() => {
    cancelAnimationFrame(flyRef.current);
    flyingTo.current = undefined;
  }, []);

  /** The view after zooming by `factor` around a point on the screen */
  const zoomed = React.useCallback(
    (factor: number, sx: number, sy: number, from = viewRef.current) =>
      zoomAround(
        from,
        sizeRef.current,
        factor,
        sx,
        sy,
        live.current.map.bounds,
        minSpan
      ),
    [minSpan]
  );

  const fly = React.useCallback(
    (to: View) => {
      cancelAnimationFrame(flyRef.current);
      const from = viewRef.current;
      const target = clampView(
        to,
        live.current.map.bounds,
        sizeRef.current,
        minSpan
      );
      flyingTo.current = target;
      setHover(undefined); // the marker it pointed at is moving
      const start = performance.now();
      const reduce = window.matchMedia(
        '(prefers-reduced-motion: reduce)'
      ).matches;
      const step = (now: number) => {
        const t = reduce ? 1 : Math.min(1, (now - start) / 450);
        const e = easeInOut(t);
        // zoom in the log domain so it feels even, and move the centre with it
        const span = Math.exp(
          Math.log(from.span) +
            (Math.log(target.span) - Math.log(from.span)) * e
        );
        setView({
          cx: from.cx + (target.cx - from.cx) * e,
          cy: from.cy + (target.cy - from.cy) * e,
          span,
        });
        if (t < 1) flyRef.current = requestAnimationFrame(step);
        else flyingTo.current = undefined;
      };
      flyRef.current = requestAnimationFrame(step);
    },
    [minSpan, setView]
  );

  React.useImperativeHandle(
    ref,
    () => ({
      flyTo: (x, y, span) =>
        fly(framed(x, y, span ?? Math.min(viewRef.current.span, minSpan * 5))),
      fit: (points) => fly(fitFree(points)),
      zoomBy: (factor) => {
        const s = sizeRef.current;
        fly(zoomed(factor, s.w / 2, s.h / 2, flyingTo.current));
      },
      reset: () => fly(fitFree()),
    }),
    [fly, fitFree, framed, minSpan, zoomed]
  );

  // follow the size of the box
  React.useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const apply = () => {
      const next = { w: el.clientWidth, h: el.clientHeight };
      const first = sizeRef.current.w === 0;
      const prev = sizeRef.current;
      sizeRef.current = next;
      if (first && next.w > 0) {
        viewRef.current = clampView(
          initialView ?? fitFree(),
          live.current.map.bounds,
          next,
          minSpan
        );
      } else if (prev.w > 0 && next.w > 0) {
        // keep the same ground in view when the box changes shape
        viewRef.current = clampView(
          {
            ...viewRef.current,
            span: (viewRef.current.span * next.w) / prev.w,
          },
          live.current.map.bounds,
          next,
          minSpan
        );
      }
      setSize(next);
      requestDraw();
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
    // the initial view only matters on the first measurement
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // load the small picture for this map, and start from the whole map when it changes
  const shownMap = React.useRef(map);
  React.useEffect(() => {
    setPicture('loading');
    lowRef.current = undefined;
    fullRef.current = undefined;
    fullRequested.current = false;
    window.clearTimeout(notifyTimer.current); // a view on the old map means nothing here
    if (shownMap.current !== map && sizeRef.current.w > 0) {
      stopFlying(); // to a place on the old map
      setHover(undefined);
      viewRef.current = clampView(
        fitFree(),
        map.bounds,
        sizeRef.current,
        minSpan
      );
    }
    shownMap.current = map;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      lowRef.current = img;
      setPicture('ready');
      requestDraw();
    };
    img.onerror = () => !cancelled && setPicture('failed');
    img.src = map.image;
    requestDraw();
    return () => {
      cancelled = true;
    };
  }, [map, minSpan, fitFree, requestDraw, stopFlying]);

  React.useEffect(
    () => requestDraw(),
    [markers, spawns, time, selectedId, highlightIds, pin, size, requestDraw]
  );
  React.useEffect(
    () => () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0; // or a later redraw would think one is still queued
      cancelAnimationFrame(flyRef.current);
      window.clearTimeout(notifyTimer.current);
    },
    []
  );

  // wheel zoom needs a listener that can stop the page scrolling as well
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (!awakeRef.current) return; // let the page scroll past
      e.preventDefault();
      stopFlying();
      setHover(undefined); // the marker it pointed at is moving
      const rect = canvas.getBoundingClientRect();
      setView(
        zoomed(
          // some browsers count lines rather than pixels, and a trackpad pinch
          // arrives as small steps with Ctrl held
          Math.exp(
            e.deltaY *
              (e.deltaMode === 1 ? 16 : 1) *
              (e.ctrlKey ? 0.01 : 0.0016)
          ),
          e.clientX - rect.left,
          e.clientY - rect.top
        )
      );
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [setView, stopFlying, zoomed]);

  // pointers: one finger or the mouse pans, two fingers pinch, a quick touch is a tap
  const pointers = React.useRef(new Map<number, [number, number]>());
  const moved = React.useRef(0);
  const pinched = React.useRef(false); // more than one finger, so not a tap
  const local = (e: React.PointerEvent): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };
  const hit = (sx: number, sy: number, touch: boolean) =>
    nearestMarker(
      live.current.markers,
      viewRef.current,
      sizeRef.current,
      sx,
      sy,
      touch ? 26 : 16
    );

  const wake = (on: boolean) => {
    awakeRef.current = on;
    setAwake(on);
  };

  // a tap anywhere else hands scrolling back to the page
  React.useEffect(() => {
    if (!inPage || !awake) return;
    const onDown = (e: PointerEvent) => {
      // the buttons over the map are beside it, in the box it is in
      if (wrapRef.current?.parentElement?.contains(e.target as Node)) return;
      awakeRef.current = false;
      setAwake(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [inPage, awake]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    stopFlying();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    pinched.current = pointers.current.size > 1;
    moved.current = 0;
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pos = local(e);
    const s = sizeRef.current;
    if (coordsRef.current) {
      const [wx, wy] = toWorld(viewRef.current, s, pos[0], pos[1]);
      coordsRef.current.textContent = formatCoords(wx, wy);
    }
    // let go somewhere we weren't told about
    if (e.pointerType === 'mouse' && e.buttons === 0)
      pointers.current.delete(e.pointerId);
    const prev = pointers.current.get(e.pointerId);
    if (!prev) {
      // hovering with a mouse
      if (e.pointerType === 'mouse') {
        const m = hit(pos[0], pos[1], false);
        setHover((h) =>
          m
            ? h?.marker.id === m.id
              ? h
              : { marker: m, x: pos[0], y: pos[1] }
            : h
              ? undefined
              : h
        );
      }
      return;
    }
    setHover(undefined);
    pointers.current.set(e.pointerId, pos);
    moved.current += Math.abs(pos[0] - prev[0]) + Math.abs(pos[1] - prev[1]);
    const others = [...pointers.current.entries()].filter(
      ([id]) => id !== e.pointerId
    );
    if (others.length === 1) {
      const o = others[0][1];
      const before = Math.hypot(prev[0] - o[0], prev[1] - o[1]);
      const after = Math.hypot(pos[0] - o[0], pos[1] - o[1]);
      if (before > 0 && after > 0)
        setView(
          zoomed(before / after, (pos[0] + o[0]) / 2, (pos[1] + o[1]) / 2)
        );
    } else {
      const v = viewRef.current;
      const k = pxPerUnit(v, s);
      setView({
        ...v,
        cx: v.cx - (pos[0] - prev[0]) / k,
        cy: v.cy + (pos[1] - prev[1]) / k,
      });
    }
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasTap =
      pointers.current.has(e.pointerId) &&
      pointers.current.size === 1 &&
      !pinched.current &&
      moved.current < 6;
    pointers.current.delete(e.pointerId);
    if (wasTap) {
      if (!awake) wake(true);
      const pos = local(e);
      const marker = hit(pos[0], pos[1], e.pointerType !== 'mouse');
      onSelect(marker);
      if (!marker && onTap) {
        const [x, y] = toWorld(
          viewRef.current,
          sizeRef.current,
          pos[0],
          pos[1]
        );
        onTap(x, y);
      }
    }
  };
  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    fly(zoomed(0.5, e.clientX - rect.left, e.clientY - rect.top));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return; // the browser's shortcuts
    const v = viewRef.current;
    const step = v.span * 0.12;
    const s = sizeRef.current;
    const zoomKey = (factor: number) => () =>
      setView(zoomed(factor, s.w / 2, s.h / 2));
    const keys: Record<string, () => void> = {
      ArrowLeft: () => setView({ ...v, cx: v.cx - step }),
      ArrowRight: () => setView({ ...v, cx: v.cx + step }),
      ArrowUp: () => setView({ ...v, cy: v.cy + step }),
      ArrowDown: () => setView({ ...v, cy: v.cy - step }),
      '+': zoomKey(0.7),
      '=': zoomKey(0.7),
      '-': zoomKey(1 / 0.7),
      '0': () => fly(fitFree()),
      Escape: () => onSelect(undefined),
    };
    const run = keys[e.key];
    if (run) {
      e.preventDefault();
      stopFlying();
      setHover(undefined);
      run();
    }
  };

  return (
    <div
      ref={wrapRef}
      role="application"
      tabIndex={0}
      aria-label={`${map.name} map. Arrow keys pan, plus and minus zoom, zero shows the whole map.${inPage ? '' : ' Use search and the layers panel to find places.'}`}
      onKeyDown={onKeyDown}
      style={{ backgroundColor: BACKGROUND }}
      className={cn(
        'relative size-full overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-pw-teal focus-visible:ring-inset',
        className
      )}
    >
      <canvas
        ref={canvasRef}
        className={cn(
          'absolute inset-0 size-full cursor-grab active:cursor-grabbing',
          awake ? 'touch-none' : 'touch-pan-y'
        )}
        style={{
          width: size.w,
          height: size.h,
          cursor: hover ? 'pointer' : undefined,
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(e) => pointers.current.delete(e.pointerId)}
        onPointerLeave={() => {
          setHover(undefined);
          if (coordsRef.current) coordsRef.current.textContent = '–';
        }}
        onDoubleClick={onDoubleClick}
      />
      {picture !== 'ready' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-white/70">
          {picture === 'loading'
            ? `Loading the ${map.name} map…`
            : `Couldn’t load the ${map.name} map picture.`}
        </div>
      )}
      {!awake && (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center">
          <span className="rounded-full bg-pw-deep/80 px-3 py-1 text-xs text-white/90">
            Tap or click the map to move and zoom it
          </span>
        </div>
      )}
      {hover && (
        <div
          role="tooltip"
          className={cn(
            'pointer-events-none absolute z-10 max-w-60 -translate-x-1/2 rounded-lg bg-pw-deep/95 px-2.5 py-1.5 text-xs text-white shadow-lift ring-1 ring-white/15',
            // below the marker when there is no room above it
            hover.y > 72 && '-translate-y-full'
          )}
          style={{
            left: `clamp(7.5rem, ${hover.x}px, calc(100% - 7.5rem))`,
            top: hover.y > 72 ? hover.y - 16 : hover.y + 16,
          }}
        >
          <span className="font-semibold">{hover.marker.name}</span>
          <span className="block text-white/60">
            {layerById.get(hover.marker.layer)?.label}
            {hover.marker.level ? ` · Lv. ${hover.marker.level}` : ''}
          </span>
        </div>
      )}
      {/* the position under the pointer, so only for a mouse or trackpad */}
      <div
        className="pointer-events-none absolute bottom-1.5 left-2 z-10 hidden rounded bg-pw-deep/80 px-1.5 py-0.5 font-mono text-[11px] text-white/80 pointer-fine:block"
        aria-hidden="true"
      >
        X, Y <span ref={coordsRef}>–</span>
      </div>
    </div>
  );
});

export default WorldMap;
