import { isProjectedTarget } from '../structure-projection.ts';
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { dropSlots, nearestDrop, type DropCard } from '../node-drop.ts';
import { pastDragThreshold } from '../map-selection.ts';
import type { EditorController } from './useEditor.ts';
import { styleTokens } from '../../style-tokens.ts';

const controls = 'button,input,select,textarea,a,[contenteditable=true],.mw-inline-editor,p';
function point(e: PointerEvent) {
  return { x: e.clientX, y: e.clientY };
}

export function useNodeDrag(c: EditorController, surface: RefObject<HTMLElement>) {
  const live = useRef(c);
  live.current = c;
  const cancel = useRef<() => void>();
  const mounted = !!c.snapshot;
  useLayoutEffect(() => {
    const port = surface.current;
    if (!port) return;
    const lifetime = new AbortController();
    const listen = { signal: lifetime.signal };
    let suppressClick = false;

    const down = (e: PointerEvent) => {
      if (e.defaultPrevented || !e.isPrimary || e.pointerType !== 'mouse' || e.button !== 0) return;
      cancel.current?.();
      suppressClick = false;
      const el = e.target as HTMLElement;
      const card = el.closest<HTMLElement>('.mw-node,.mw-block');
      const id = card?.dataset.nodeId;
      const editor = live.current,
        snap = editor.snapshot;
      if (
        !id ||
        !snap ||
        id === snap.root.id ||
        el.closest(controls) ||
        isProjectedTarget(el, editor.structurePreview) ||
        editor.editing ||
        editor.inlineEdit ||
        editor.newHeading ||
        editor.recovery ||
        editor.composingNodes.current.size ||
        e.altKey
      )
        return;

      const hint = port.ownerDocument.createElement('span');
      hint.className = 'mw-drop-label';
      hint.setAttribute('role', 'status');
      const origin = point(e),
        pointerId = e.pointerId;
      const tracking = new AbortController();
      const capture = { capture: true, signal: tracking.signal };
      let pointer = origin,
        frame = 0,
        dragging = false;
      let slots: ReturnType<typeof dropSlots>;
      let selected: ReturnType<typeof nearestDrop>;
      const cards: DropCard[] = [];
      const elements = new Map<string, HTMLElement>();
      const sticky: DropCard[] = [];
      let bounds: DOMRect,
        lastScrollTop = 0;
      const finish = () => {
        tracking.abort();
        cancel.current = undefined;
        dragging = false;
        cancelAnimationFrame(frame);
        if (selected) elements.get(selected.id)?.removeAttribute('data-drop');
        hint.remove();
        port.removeAttribute('data-moving');
        if (port.hasPointerCapture(pointerId)) port.releasePointerCapture(pointerId);
      };
      cancel.current = finish;
      const prepare = () => {
        const current = live.current;
        if (current.locked || current.busy) {
          current.setNotice(current.t(current.locked ? 'dragLocked' : 'saving'), 'lock');
          finish();
          return false;
        }
        dragging = true;
        bounds = port.getBoundingClientRect();
        slots = dropSlots(snap.root, id);
        if (!slots.size) {
          const source = current.rows.find((r) => r.node.id === id)!.node;
          current.setNotice(
            current.t(
              source.kind
                ? 'dragPreamble'
                : source.children.length
                  ? 'dragDescendant'
                  : 'dragOnlyPosition',
            ),
          );
          finish();
          return false;
        }
        lastScrollTop = port.scrollTop;
        const canvas = port.querySelector('.mw-canvas');
        const plane = canvas?.getBoundingClientRect();
        const positions =
          plane && !canvas?.querySelector('[data-flip]')
            ? new Map(current.layout?.nodes.map((row) => [row.node.id, row]))
            : undefined;
        for (const el of port.querySelectorAll<HTMLElement>('.mw-node,.mw-block')) {
          const key = el.dataset.nodeId!;
          if (!slots.has(key) || isProjectedTarget(el, current.structurePreview)) continue;
          const row = positions?.get(key);
          const rect =
            row && plane
              ? {
                  left: plane.left + row.x * current.zoom,
                  top: plane.top + row.y * current.zoom,
                  width: row.w * current.zoom,
                  height: row.h * current.zoom,
                }
              : el.getBoundingClientRect();
          const box = {
            id: key,
            across: el.dataset.dropAxis === 'x',
            left: rect.left + port.scrollLeft,
            top: rect.top + lastScrollTop,
            width: rect.width,
            height: rect.height,
          };
          cards.push(box);
          elements.set(key, el);
          if (el.matches('.mw-block[data-depth="1"]')) sticky.push(box);
        }
        port.setPointerCapture(pointerId);
        port.setAttribute('data-moving', '');
        return true;
      };
      const paint = () => {
        if (sticky.length && lastScrollTop !== port.scrollTop) {
          lastScrollTop = port.scrollTop;
          for (const box of sticky)
            box.top = elements.get(box.id)!.getBoundingClientRect().top + lastScrollTop;
        }
        const next = nearestDrop(
          cards,
          slots,
          pointer.x + port.scrollLeft,
          pointer.y + port.scrollTop,
        );
        if (next === selected) return;
        if (selected) elements.get(selected.id)?.removeAttribute('data-drop');
        selected = next;
        if (next) {
          const target = elements.get(next.id)!;
          target.dataset.drop = next.zone;
          hint.textContent = live.current.t(
            next.zone === 'inside'
              ? 'dropInside'
              : next.zone === 'before'
                ? 'dropBefore'
                : 'dropAfter',
          );
          target.append(hint);
        } else hint.remove();
      };
      const tick = () => {
        frame = 0;
        if (!dragging) return;
        // Keep scrolling while the pointer is held still at an edge.
        const edge = styleTokens.space.page;
        const speed = (p: number, start: number, end: number) =>
          Math.ceil((Math.max(0, 1 - Math.max(0, end - p) / edge) * edge) / 2) -
          Math.ceil((Math.max(0, 1 - Math.max(0, p - start) / edge) * edge) / 2);
        const x = port.scrollLeft,
          y = port.scrollTop;
        port.scrollBy(
          speed(pointer.x, bounds.left, bounds.right),
          speed(pointer.y, bounds.top, bounds.bottom),
        );
        paint();
        if (x !== port.scrollLeft || y !== port.scrollTop) frame = requestAnimationFrame(tick);
      };
      const schedule = () => {
        if (dragging && !frame) frame = requestAnimationFrame(tick);
      };
      document.addEventListener(
        'pointermove',
        (move) => {
          if (move.pointerId !== pointerId) return;
          pointer = point(move);
          if (!dragging) {
            if (!pastDragThreshold(origin, pointer)) return;
            suppressClick = true;
            if (!prepare()) return;
            // Clear any native text drag that the title started before crossing the threshold.
            document.getSelection()?.removeAllRanges();
          }
          move.preventDefault();
          schedule();
        },
        capture,
      );
      document.addEventListener(
        'pointerup',
        (up) => {
          if (up.pointerId !== pointerId) return;
          pointer = point(up);
          const inside =
            dragging &&
            pointer.x >= bounds.left &&
            pointer.x <= bounds.right &&
            pointer.y >= bounds.top &&
            pointer.y <= bounds.bottom;
          if (inside) paint();
          finish();
          if (inside && selected && !live.current.locked) {
            const move = selected.move;
            // Keep the dragged chapter above the neighbours it crosses after the
            // host commits the move, including when the author drags it downward.
            const section =
              card?.dataset.depth === '1' && move.parentId === snap.root.id
                ? card.closest<HTMLElement>('.mw-chapter-section')
                : null;
            section?.setAttribute('data-drop-flight', '');
            void live.current
              .perform(() => live.current.dropNode(move, snap.token))
              .finally(() => {
                if (section)
                  setTimeout(
                    () => section.removeAttribute('data-drop-flight'),
                    styleTokens.motion.move * 2,
                  );
              });
          }
        },
        capture,
      );
      document.addEventListener(
        'keydown',
        (key) => {
          if (key.key !== 'Escape' || key.isComposing) return;
          key.preventDefault();
          key.stopPropagation();
          suppressClick = true;
          finish();
        },
        capture,
      );
      const interrupted = (event: PointerEvent) => {
        if (event.pointerId === pointerId) finish();
      };
      document.addEventListener('pointercancel', interrupted, capture);
      port.addEventListener('lostpointercapture', interrupted, capture);
      port.addEventListener('scroll', schedule, capture);
      window.addEventListener('blur', finish, { signal: tracking.signal });
      window.addEventListener('resize', finish, capture);
    };

    port.addEventListener('pointerdown', down, listen);
    port.addEventListener(
      'click',
      (e) => {
        if (suppressClick && e.detail) {
          e.preventDefault();
          e.stopPropagation();
          suppressClick = false;
        }
      },
      { capture: true, ...listen },
    );
    port.addEventListener(
      'dragstart',
      (e) => {
        if (cancel.current) e.preventDefault();
      },
      listen,
    );
    return () => {
      cancel.current?.();
      lifetime.abort();
    };
  }, [surface, mounted]);
  useLayoutEffect(() => {
    cancel.current?.();
  }, [
    c.snapshot?.token,
    c.snapshot?.path,
    c.view,
    c.locked,
    c.visible,
    c.navigation.arrangement,
    c.zoom,
    c.navigation.editorWidth,
  ]);
}
