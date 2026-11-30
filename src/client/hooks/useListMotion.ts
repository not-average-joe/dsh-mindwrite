import { useLayoutEffect, type RefObject } from 'react';
import { styleTokens } from '../../style-tokens.ts';
import { fadeIn, flip, interpolate, markFlight, remaining, type Box } from '../motion.ts';

/** Keep the FLIP geometry in scroll-content coordinates. Only sticky headers change position
 * when scrolling. Offscreen moves keep the same timeline if the reader scrolls into them. */
export function useListMotion(root: RefObject<HTMLElement>, selector: string, enabled = true) {
  useLayoutEffect(() => {
    const port = root.current;
    if (!port?.ownerDocument || !enabled) return;
    type Move = { first: Box; last: Box; animation?: Animation; entering?: boolean };
    const previous = new Map<HTMLElement, Move>();
    const deferred = new Map<HTMLElement, Animation>();
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const clearDeferred = () => {
      for (const clock of new Set(deferred.values())) clock.cancel();
      deferred.clear();
    };
    const motionChanged = () => {
      if (media.matches) {
        firstLayout?.disconnect();
        clearDeferred();
        for (const state of previous.values()) state.animation?.cancel();
      } else {
        previous.clear();
        initialized = false;
        seed();
      }
    };
    let headers: HTMLElement[] = [];
    let sections: HTMLElement[] = [];
    let initialized = false;
    let initialFrame = 0;
    let firstLayout: IntersectionObserver | undefined;
    let scrollLeft = 0,
      scrollTop = 0,
      viewportHeight = 0;
    function inView({ first, last }: Move) {
      return (
        Math.max(first.y + first.h, last.y + last.h) > scrollTop &&
        Math.min(first.y, last.y) < scrollTop + viewportHeight
      );
    }
    function measure(initial = false, scrollOnly = false) {
      if (media.matches || (!initialized && !initial)) return;
      if (scrollOnly && !initialized) return;
      initialized = true;
      const rows = scrollOnly ? headers : Array.from(port!.querySelectorAll<HTMLElement>(selector));
      const nextSections = scrollOnly
        ? sections
        : rows.filter((el) => el.classList?.contains('mw-chapter-section'));
      // A reordered chapter moves as one sheet, including its painted background
      // and its children. Moving only its rows makes them disappear under siblings.
      const reordered =
        !scrollOnly &&
        sections.length === nextSections.length &&
        nextSections.some((section, i) => section !== sections[i]) &&
        nextSections.every((section) => previous.has(section));
      sections = nextSections;
      const changed = [];
      const frame = port!.getBoundingClientRect();
      scrollLeft = port!.scrollLeft;
      scrollTop = port!.scrollTop;
      viewportHeight = port!.clientHeight;
      for (const el of rows) {
        const painted = el.getBoundingClientRect();
        const old = previous.get(el);
        const left = remaining(old?.animation ?? deferred.get(el));
        const current = old && interpolate(old.first, old.last, left);
        // The old inverse transform can still be running on the newly laid-out element.
        // Remove it from this single batched read to find the untransformed destination.
        const last = {
          x:
            scrollLeft +
            painted.x -
            frame.x -
            (current && old?.animation ? current.x - old.last.x : 0),
          y:
            scrollTop +
            painted.y -
            frame.y -
            (current && old?.animation ? current.y - old.last.y : 0),
          w: painted.width * (current?.w && old?.animation ? old.last.w / current.w : 1),
          h: painted.height * (current?.h && old?.animation ? old.last.h / current.h : 1),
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
        let first = current ?? last;
        if (
          !reordered &&
          first.y >= scrollTop + viewportHeight &&
          last.y < scrollTop + viewportHeight &&
          last.y + last.h > scrollTop
        ) {
          // Keep the arriving row in view even after a many-page fold.
          const travel = Math.min(
            first.y - last.y,
            viewportHeight / 8,
            styleTokens.size.controlSmall * 2,
          );
          first = { ...first, y: last.y + travel };
        }
        changed.push({ el, old, first, last });
      }
      if (!scrollOnly) {
        headers = rows.filter((el) => el.dataset.depth === '1');
        const seen = new Set(rows);
        for (const [el, state] of previous)
          if (!seen.has(el)) {
            state.animation?.cancel();
            deferred.delete(el);
            previous.delete(el);
          }
      }
      // All off-screen moves share a timeline. Newly mounted rows use the
      // shorter opacity transition and can join at its actual elapsed time.
      const clocks = new Map<number, Animation>();
      function defer(el: HTMLElement, duration: number) {
        let clock = clocks.get(duration);
        if (!clock) {
          clock = new Animation(
            new KeyframeEffect(null, [], { duration, easing: styleTokens.motion.easing }),
            document.timeline,
          );
          clocks.set(duration, clock);
          clock.onfinish = () => {
            for (const [row, timer] of deferred) if (timer === clock) deferred.delete(row);
          };
          clock.play();
        }
        deferred.set(el, clock);
      }
      for (const { el, old, first, last } of changed) {
        old?.animation?.cancel();
        deferred.delete(el);
        const move: Move = { first, last };
        previous.set(el, move);
        if (!scrollOnly && reordered !== sections.includes(el)) continue;
        if (old && !media.matches) {
          if (inView(move)) {
            move.animation = markFlight(el, flip(el, first, last));
            if (reordered && move.animation) {
              // The new printed number belongs at the destination. Reveal it as
              // the two chapter cards separate rather than while they cross.
              el.querySelector(':scope > .mw-block .mw-node-number')?.animate(
                [{ opacity: 0 }, { opacity: 0 }, { opacity: 1 }],
                { duration: styleTokens.motion.move, easing: styleTokens.motion.easing },
              );
            }
          } else defer(el, styleTokens.motion.move);
        } else if (!initial && !old) {
          move.entering = true;
          if (inView(move)) move.animation = fadeIn(el);
          else defer(el, styleTokens.motion.fade);
        }
      }
    }
    // The first observer delivery includes every target, even off screen.
    // These are rectangles Chromium already computed in its layout pass.
    const seed = () => {
      if (media.matches) return;
      if (typeof IntersectionObserver === 'undefined') {
        initialFrame = requestAnimationFrame(() => measure(true));
        return;
      }
      const elements = Array.from(port.querySelectorAll<HTMLElement>(selector));
      headers = elements.filter((el) => el.dataset.depth === '1');
      sections = elements.filter((el) => el.classList.contains('mw-chapter-section'));
      firstLayout?.disconnect();
      firstLayout = new IntersectionObserver(
        (entries, observer) => {
          if (!entries.length) return;
          scrollLeft = port.scrollLeft;
          scrollTop = port.scrollTop;
          for (const { target, boundingClientRect: box, rootBounds: frame } of entries) {
            if (!frame) continue;
            viewportHeight = frame.height;
            const last = {
              x: scrollLeft + box.x - frame.x,
              y: scrollTop + box.y - frame.y,
              w: box.width,
              h: box.height,
            };
            previous.set(target as HTMLElement, { first: last, last });
          }
          initialized = true;
          observer.disconnect();
        },
        { root: port },
      );
      for (const el of elements) firstLayout.observe(el);
      if (!elements.length) initialized = true;
    };
    seed();
    const scrolled = () => {
      if (scrollLeft === port.scrollLeft && scrollTop === port.scrollTop) return;
      measure(true, true);
      for (const [el, clock] of deferred) {
        const move = previous.get(el)!;
        if (!inView(move)) continue;
        deferred.delete(el);
        const animation = move.entering ? fadeIn(el) : flip(el, move.first, move.last);
        if (animation && clock.startTime !== null) animation.startTime = clock.startTime;
        move.animation = move.entering ? animation : markFlight(el, animation);
      }
    };
    port.addEventListener('scroll', scrolled, { passive: true });
    media.addEventListener('change', motionChanged);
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
      firstLayout?.disconnect();
      cancelAnimationFrame(initialFrame);
      port.removeEventListener('scroll', scrolled);
      media.removeEventListener('change', motionChanged);
      observer.disconnect();
      clearDeferred();
      for (const state of previous.values()) state.animation?.cancel();
    };
  }, [root, selector, enabled]);
}
