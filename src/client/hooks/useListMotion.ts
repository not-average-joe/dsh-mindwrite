import { useLayoutEffect, type RefObject } from 'react';
import {
  fadeIn,
  flip,
  interpolate,
  markFlight,
  reducedMotion,
  remaining,
  type Box,
} from '../motion.ts';

/** Observe final flow geometry, including native details toggles and local paragraph folds.
 * Compare port-space boxes, including static centering and intermediate ancestor offsets. */
export function useListMotion(root: RefObject<HTMLElement>, selector: string, enabled = true) {
  useLayoutEffect(() => {
    const port = root.current;
    if (!port?.ownerDocument || !enabled) return;
    const previous = new Map<HTMLElement, { first: Box; last: Box; animation?: Animation }>();
    let scrollLeft = port.scrollLeft,
      scrollTop = port.scrollTop;
    function measure(initial = false) {
      const rows = Array.from(port!.querySelectorAll<HTMLElement>(selector));
      const seen = new Set(rows);
      const changed = [];
      const frame = port!.getBoundingClientRect();
      for (const el of rows) {
        const painted = el.getBoundingClientRect();
        const old = previous.get(el);
        const left = remaining(old?.animation);
        const current = old && interpolate(old.first, old.last, left);
        // The old inverse transform can still be running on the newly laid-out element.
        // Remove it from this single batched read to find the untransformed destination.
        const last = {
          x: painted.x - frame.x - (current && old ? current.x - old.last.x : 0),
          y: painted.y - frame.y - (current && old ? current.y - old.last.y : 0),
          w: painted.width * (current?.w && old ? old.last.w / current.w : 1),
          h: painted.height * (current?.h && old ? old.last.h / current.h : 1),
        };
        if (
          old &&
          (Object.keys(last) as (keyof Box)[]).every(
            (k) => Math.abs(old.last[k] - last[k]) < 1 / 32,
          )
        )
          continue;
        if (initial && old) {
          old.first = {
            ...old.first,
            x: old.first.x + last.x - old.last.x,
            y: old.first.y + last.y - old.last.y,
          };
          old.last = last;
          continue;
        }
        const first = current ?? last;
        changed.push({ el, old, first, last });
      }
      scrollLeft = port!.scrollLeft;
      scrollTop = port!.scrollTop;
      for (const [el, state] of previous)
        if (!seen.has(el)) {
          state.animation?.cancel();
          previous.delete(el);
        }
      for (const { el, old, first, last } of changed) {
        old?.animation?.cancel();
        const animation = old ? markFlight(el, flip(el, first, last)) : undefined;
        if (!initial && !old && !reducedMotion()) fadeIn(el);
        previous.set(el, { first, last, animation });
      }
    }
    measure(true);
    const scrolled = () => {
      if (scrollLeft !== port.scrollLeft || scrollTop !== port.scrollTop) measure(true);
    };
    port.addEventListener('scroll', scrolled, { passive: true });
    const observer = new MutationObserver((changes) => {
      // The map has its own motion controller and cannot reflow the floating footer.
      // Reading the footer after every card edit would force layout of a large canvas.
      if (
        changes.every(({ target }) => target instanceof Element && target.closest('.mw-map-wrap'))
      )
        return;
      measure();
    });
    observer.observe(port, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open', 'aria-expanded', 'data-collapsed', 'data-mw-style', 'data-wide'],
    });
    return () => {
      port.removeEventListener('scroll', scrolled);
      observer.disconnect();
      for (const state of previous.values()) state.animation?.cancel();
    };
  }, [root, selector, enabled]);
}
