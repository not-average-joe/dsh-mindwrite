import React, { useLayoutEffect, useRef, useState } from 'react';
import type { WithEditor } from './toolbar.tsx';

/** Look for room on the actual printed lines, including any selected-range badge. */
function roomForHint(
  paragraph: HTMLElement,
  box: DOMRect,
  clip: DOMRect,
  cache: Map<HTMLElement, DOMRect[]>,
) {
  const rect = paragraph.getBoundingClientRect();
  const first = Math.max(rect.top, clip.top);
  const last = Math.min(rect.bottom, clip.bottom) - box.height;
  if (first > last) return;
  let ink = cache.get(paragraph);
  if (!ink) {
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    // Line boxes relative to the paragraph stay valid as the preview scrolls.
    ink = Array.from(
      range.getClientRects(),
      (line) => new DOMRect(line.left - rect.left, line.top - rect.top, line.width, line.height),
    ).sort((a, b) => b.right - a.right);
    cache.set(paragraph, ink);
  }
  for (const tryTop of [false, true]) {
    const top = (tryTop ? first : last) - rect.top;
    let left = Math.min(rect.width, clip.right - rect.left) - box.width;
    for (const line of ink) {
      if (
        line.top < top + box.height &&
        line.bottom > top &&
        line.left < left + box.width &&
        line.right > left
      )
        left = line.left - box.width;
    }
    if (left >= Math.max(0, clip.left - rect.left))
      return { left: left + rect.left, top: top + rect.top };
  }
}

/** One rectangle per printed page. The page gap and footer are outside the selection. */
export function PaperHover({
  editor: c,
  target,
  layout,
  scale,
}: WithEditor & {
  target: HTMLElement;
  layout: React.ReactNode;
  scale: number;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const hint = useRef<HTMLSpanElement>(null);
  const [frames, setFrames] = useState<React.CSSProperties[]>([]);
  useLayoutEffect(() => {
    const port = layer.current?.parentElement;
    const chip = hint.current;
    if (!port || !chip || !port.contains(target)) {
      setFrames([]);
      if (chip) chip.hidden = true;
      return;
    }
    const ordinal = Number(target.dataset.bodyOrdinal) || undefined;
    const id = target.dataset.nodeId!;
    const picked = c.scopeModel.pick(id, ordinal);
    const members = new Set(picked.memberIds ?? [id]);
    target.dataset.hovered = 'true';
    chip.dataset.hint = target.dataset.quoteHint;
    const pages: { frame: DOMRect; fragments: HTMLElement[] }[] = [];
    const docks = port
      .closest('.mw-app')
      ?.querySelectorAll('.mw-writing-dock, .mw-footer[data-paper]');
    const ink = new Map<HTMLElement, DOMRect[]>();
    let natural: DOMRect;
    const update = () => {
      ink.clear();
      chip.hidden = false;
      chip.style.maxWidth = '';
      natural = chip.getBoundingClientRect();
      const bounds = port.getBoundingClientRect();
      pages.length = 0;
      for (const page of port.querySelectorAll('article')) {
        const fragments = Array.from(page.querySelectorAll<HTMLElement>('p[data-node-id]')).filter(
          (el) =>
            members.has(el.dataset.nodeId!) &&
            (!ordinal || Number(el.dataset.bodyOrdinal) === ordinal),
        );
        if (!fragments.length) continue;
        const first = fragments[0].getBoundingClientRect();
        const last = fragments.at(-1)!;
        const bottom = last.getBoundingClientRect().bottom;
        // Standard paper includes a blank paragraph-after spacing inside the element.
        const after =
          port.dataset.layout === 'standard'
            ? parseFloat(getComputedStyle(last).paddingBottom) * scale
            : 0;
        pages.push({
          fragments,
          frame: new DOMRect(
            first.left - bounds.left + port.scrollLeft,
            first.top - bounds.top + port.scrollTop,
            first.width,
            bottom - first.top - after,
          ),
        });
      }
      setFrames(
        pages.map(({ frame: { x, y, width, height } }) => ({ left: x, top: y, width, height })),
      );
      positionHint();
    };
    function positionHint() {
      if (!port || !chip) return;
      const bounds = port.getBoundingClientRect();
      const offsetX = bounds.left - port.scrollLeft;
      const offsetY = bounds.top - port.scrollTop;
      let bottom = bounds.bottom;
      for (const dock of docks ?? []) {
        const edge = dock.getBoundingClientRect().top;
        if (edge > bounds.top) bottom = Math.min(bottom, edge);
      }
      const visible = pages.filter(
        ({ frame }) => frame.bottom + offsetY > bounds.top && frame.top + offsetY < bottom,
      );
      chip.hidden = !visible.length;
      if (!visible.length) return;
      const { fragments, frame } =
        visible.find(({ fragments }) => fragments.includes(target)) ?? visible[0];
      const box = natural;
      const top = Math.max(bounds.top, frame.top + offsetY);
      const end = Math.min(bottom, frame.bottom + offsetY);
      const clip = new DOMRect(bounds.left, top, port.clientWidth, end - top);
      // A complete selection docks at its bottom. A chapter continuing off-screen
      // keeps the same full-page frame but places the hint near the engaged line.
      const clipped = pages.length > 1 || top > frame.top + offsetY || end < frame.bottom + offsetY;
      const index = clipped ? Math.max(0, fragments.indexOf(target)) : fragments.length - 1;
      let spot = roomForHint(fragments[index], box, clip, ink);
      for (let distance = 1; !spot && distance < fragments.length; distance++) {
        for (const nearby of [fragments[index + distance], fragments[index - distance]]) {
          if (nearby) spot = roomForHint(nearby, box, clip, ink);
          if (spot) break;
        }
      }
      if (spot) {
        chip.style.maxWidth = '';
      } else {
        // A tightly set paragraph can fill every visible line. Use the empty
        // page gutter only for this collision; wrap there on a narrow screen.
        const page = fragments[index].closest('article')!;
        const sheet = page.getBoundingClientRect();
        const style = getComputedStyle(page);
        const textLeft = sheet.left + parseFloat(style.paddingLeft) * scale;
        const textRight = sheet.right - parseFloat(style.paddingRight) * scale;
        const leftRoom = textLeft - bounds.left;
        const rightRoom = bounds.left + port.clientWidth - textRight;
        const useLeft =
          leftRoom > rightRoom || page.querySelector('.mw-paper-scope:not([data-fits])') !== null;
        const room = Math.max(0, useLeft ? leftRoom : rightRoom);
        chip.style.maxWidth = Math.min(box.width, room) / scale + 'px';
        const wrapped = chip.getBoundingClientRect();
        spot = {
          left: useLeft ? textLeft - wrapped.width : textRight,
          top: Math.max(
            bounds.top,
            Math.min(
              fragments[index].getBoundingClientRect().bottom - wrapped.height,
              bottom - wrapped.height,
            ),
          ),
        };
      }
      chip.style.left = (spot.left - offsetX) / scale + 'px';
      chip.style.top = (spot.top - offsetY) / scale + 'px';
    }
    update();
    const observer = new ResizeObserver(update);
    observer.observe(port);
    for (const page of port.querySelectorAll('article')) observer.observe(page);
    for (const dock of docks ?? []) observer.observe(dock);
    port.addEventListener('scroll', positionHint, { passive: true });
    return () => {
      observer.disconnect();
      port.removeEventListener('scroll', positionHint);
      delete target.dataset.hovered;
    };
  }, [target, layout, c.scopeModel, scale]);
  return (
    <div ref={layer} aria-hidden="true" className="mw-paper-hover">
      {frames.map((style, index) => (
        <span className="mw-hover-frame" key={index} style={style} />
      ))}
      <span ref={hint} className="mw-quote-hint" style={{ zoom: scale }} />
    </div>
  );
}
