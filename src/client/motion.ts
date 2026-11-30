import { styleTokens } from '../style-tokens.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const timing = {
  duration: styleTokens.motion.move,
  easing: styleTokens.motion.easing,
  fill: 'backwards',
} as const;

// Last is already in the DOM. First can be a sampled, interrupted flight.
// All reads are done by the caller before starting the compositor animations.
export function flip(
  el: Element,
  first: Box,
  last: Box,
  units: number | { x: number; y: number } = styleTokens.zoom.actual,
  duration: number = timing.duration,
) {
  if (!last.w || !last.h || reducedMotion()) return;
  const x = (first.x - last.x) / (typeof units === 'number' ? units : units.x),
    y = (first.y - last.y) / (typeof units === 'number' ? units : units.y);
  const sx = first.w / last.w,
    sy = first.h / last.h;
  if (!x && !y && sx === 1 && sy === 1) return;
  return el.animate(
    [{ transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})` }, { transform: 'none' }],
    { ...timing, duration },
  );
}

export function fadeIn(el: Element) {
  if (!reducedMotion())
    return el.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: styleTokens.motion.fade,
      easing: styleTokens.motion.easing,
    });
}

export function remaining(animation?: Animation) {
  const progress = animation?.effect?.getComputedTiming().progress;
  return progress == null ? (animation?.pending ? 1 : 0) : 1 - progress;
}

export function interpolate(first: Box, last: Box, left: number): Box {
  return {
    x: last.x + (first.x - last.x) * left,
    y: last.y + (first.y - last.y) * left,
    w: last.w + (first.w - last.w) * left,
    h: last.h + (first.h - last.h) * left,
  };
}

const heldFlights = new WeakMap<Element, Set<Animation>>();
function freeze(a: Animation, paused: Set<Animation>) {
  if (paused.has(a)) return;
  paused.add(a);
  const time = a.currentTime;
  a.pause();
  if (time != null) a.currentTime = time;
}

// Native hit-testing follows animated paint. A pointer sequence belongs to its
// destination hit target, including a click delivered after the pointerup task.
export function finalHitTargets(surface: HTMLElement) {
  const doc = surface.ownerDocument;
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  const life = new AbortController();
  const opts = { capture: true, signal: life.signal };
  const paused = new Set<Animation>();
  let held: number | undefined,
    resumeFrame = 0;
  let press: { x: number; y: number; target: Element | null } | undefined;
  const animations = () =>
    surface.getAnimations({ subtree: true }).filter((a) => a.id === 'mw-flip');
  function release() {
    cancelAnimationFrame(resumeFrame);
    heldFlights.delete(surface);
    for (const a of paused) if (a.playState === 'paused') a.play();
    paused.clear();
    held = undefined;
  }
  function reset() {
    release();
    press = undefined;
  }
  function route(e: MouseEvent) {
    if (!e.isTrusted || !(e.target instanceof Element)) return;
    if (e.type === 'pointerdown') {
      const p = e as PointerEvent;
      if (!p.isPrimary) return;
      reset();
      if (!surface.contains(p.target as Node)) return;
      held = p.pointerId;
      heldFlights.set(surface, paused);
      if (surface.querySelector('[data-flip]')) for (const a of animations()) freeze(a, paused);
    } else if (e.type === 'pointerup' && held === (e as PointerEvent).pointerId) {
      heldFlights.delete(surface);
      resumeFrame = requestAnimationFrame(release);
    }
    if (!surface.contains(e.target) || (!paused.size && !(press && e.type === 'click' && e.detail)))
      return;
    let target: Element | null;
    if (press?.x === e.clientX && press.y === e.clientY && press.target?.isConnected)
      target = press.target;
    else {
      surface.setAttribute('data-final-hit', '');
      try {
        target = doc.elementFromPoint(e.clientX, e.clientY);
      } finally {
        surface.removeAttribute('data-final-hit');
      }
      if (e.type === 'pointerdown') press = { x: e.clientX, y: e.clientY, target };
    }
    if (e.type === 'click') press = undefined;
    if (!target || target === e.target || !surface.contains(target)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e instanceof PointerEvent) target.dispatchEvent(new PointerEvent(e.type, e));
    else target.dispatchEvent(new MouseEvent(e.type, e));
    if (e.type === 'pointerdown' && e.button === 0) {
      const focusable = target.closest<HTMLElement>('button,input,textarea,select,[tabindex]');
      if (focusable && focusable !== surface) focusable.focus({ preventScroll: true });
    }
  }
  for (const name of [
    'pointerdown',
    'pointerup',
    'mousedown',
    'mouseup',
    'click',
    'dblclick',
    'contextmenu',
  ] as const)
    doc.addEventListener(name, route, opts);
  doc.addEventListener('pointercancel', reset, opts);
  window.addEventListener('blur', reset, { signal: life.signal });
  media.addEventListener(
    'change',
    () => {
      if (media.matches) for (const a of animations()) a.finish();
      release();
    },
    { signal: life.signal },
  );
  return () => {
    life.abort();
    reset();
  };
}

const currentFlight = new WeakMap<Element, Animation>();
export function markFlight(el: Element, animation?: Animation) {
  if (animation) {
    animation.id = 'mw-flip';
    const surface = el.closest('.mw-app');
    const paused = surface && heldFlights.get(surface);
    if (paused) freeze(animation, paused);
    currentFlight.set(el, animation);
    el.setAttribute('data-flip', '');
    const clear = () => {
      if (currentFlight.get(el) === animation) {
        currentFlight.delete(el);
        el.removeAttribute('data-flip');
      }
    };
    animation.onfinish = animation.oncancel = clear;
  }
  return animation;
}
