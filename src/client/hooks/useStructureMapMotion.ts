import { useLayoutEffect, useRef } from 'react';
import { styleTokens as ui } from '../../style-tokens.ts';
import type { StructureProjection } from '../structure-projection.ts';
import type { LayoutNode } from '../layout.ts';
import { connections, exitPort } from '../layout.ts';
import { reducedMotion } from '../motion.ts';
import { documentKey } from '../types.ts';
import type { EditorController } from './useEditor.ts';

interface Camera {
  x: number;
  y: number;
  width: number;
  height: number;
  zoom: number;
}

interface Painted {
  camera: Camera;
  owner: string;
  port: HTMLElement;
  key?: string;
  token?: string;
  adoptionId?: string;
  adopted?: Map<string, HTMLElement>;
  rows: Map<string, LayoutNode>;
  cards: Map<string, HTMLElement>;
}

export function useStructureMapMotion(c: EditorController, preview?: StructureProjection) {
  const last = useRef<Painted>();
  const clear = useRef<() => void>();
  const owner = documentKey(c.snapshot);
  const arrangement = c.navigation.arrangement;
  const { x, y } = c.navigation.offset;
  const { width, height } = c.navigation.size;
  const zoom = c.zoom;
  useLayoutEffect(() => {
    const port = c.board.current,
      layout = c.layout;
    const before = last.current;
    if (!port || !layout) {
      last.current = undefined;
      return;
    }
    // Save the card elements while they are mounted. React detaches disappearing
    // cards at commit; their faces remain available for an inert, short-lived exit.
    const cards = new Map<string, HTMLElement>();
    if (preview)
      for (const el of port.querySelectorAll<HTMLElement>('.mw-structure-card[data-node-id]'))
        cards.set(el.dataset.nodeId!, el);
    const rows = new Map(layout.nodes.map((r) => [r.node.id, r]));
    const token = c.snapshot?.token;
    let adopted: Map<string, HTMLElement> | undefined;
    if (!preview && c.snapshot?.undoAdoptionId?.startsWith('structure:')) {
      const updated = new Set(c.snapshot.adoptedIds);
      adopted = new Map();
      for (const el of port.querySelectorAll<HTMLElement>('.mw-node[data-node-id]'))
        if (updated.has(el.dataset.nodeId!)) adopted.set(el.dataset.nodeId!, el);
    }
    const globalUndo = !preview && before?.adopted && before.token !== token && c.snapshot?.canRedo;
    const adoptionId = c.snapshot?.undoAdoptionId;
    const camera = { x, y, width, height, zoom };
    last.current = {
      owner,
      port,
      key: preview?.key,
      token,
      rows,
      cards,
      adopted,
      adoptionId,
      camera,
    };
    if (
      before?.owner !== owner ||
      before.port !== port ||
      (before.key === preview?.key && !globalUndo) ||
      reducedMotion()
    )
      return;
    clear.current?.();
    const plane = port.querySelector<HTMLElement>('.mw-map-plane');
    if (!plane) return;
    const lifetime = new AbortController();
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const animations = new Set<Animation>();
    const temporary = new Set<Element>();
    clear.current = () => {
      lifetime.abort();
      for (const a of animations) a.cancel();
      animations.clear();
      for (const el of temporary) el.remove();
      temporary.clear();
    };
    media.addEventListener(
      'change',
      () => {
        if (media.matches) clear.current?.();
      },
      { signal: lifetime.signal },
    );
    function play(
      el: Element,
      frames: Keyframe[],
      duration: number,
      delay = 0,
      remove = false,
      easing: string = ui.motion.flowEase,
    ) {
      const a = el.animate(frames, {
        duration,
        delay,
        easing,
        fill: 'backwards',
      });
      a.id = 'mw-structure';
      animations.add(a);
      if (remove) temporary.add(el);
      a.onfinish = a.oncancel = () => {
        animations.delete(a);
        if (remove) {
          el.remove();
          temporary.delete(el);
        }
      };
    }
    const scroll = c.navigation.mapScroll.current;
    function visible(row: LayoutNode, view = camera) {
      const left = (scroll.left - view.x) / view.zoom,
        top = (scroll.top - view.y) / view.zoom;
      return (
        row.x + row.w >= left &&
        row.x <= left + view.width / view.zoom &&
        row.y + row.h >= top &&
        row.y <= top + view.height / view.zoom
      );
    }
    // Enter along the last, short leg of this card's own connector.
    const direction = (row: LayoutNode) =>
      arrangement === 'down' && row.depth === 1
        ? `translateY(-${ui.space.large}px)`
        : `translateX(-${ui.space.large}px)`;
    function ring(card: HTMLElement, reverse: boolean) {
      const edge = port!.ownerDocument.createElement('span');
      edge.className = 'mw-structure-afterglow';
      edge.ariaHidden = 'true';
      if (reverse) edge.style.setProperty('--structure-ring', 'var(--mw-covered-rail)');
      card.append(edge);
      play(
        edge,
        [
          { opacity: 1, transform: 'scale(.99)' },
          { opacity: 0, transform: 'scale(1.015)' },
        ],
        ui.motion.panel,
        0,
        true,
      );
    }
    const additions = [...cards].filter(
      ([id, el]) => el.dataset.structureKind === 'add' && visible(rows.get(id)!),
    );
    const stagger = Math.min(
      ui.motion.stagger,
      (ui.motion.group - ui.motion.panel) / Math.max(1, additions.length - 1),
    );
    for (const [i, [id, el]] of additions.entries()) {
      const row = rows.get(id)!;
      if (before.adopted?.has(id)) {
        // On undo the approved face is still at this exact position. Dissolve
        // that solid face into the pending one without a second layout pass.
        const old = before.adopted.get(id)!.cloneNode(true) as HTMLElement;
        old.inert = true;
        old.ariaHidden = 'true';
        old.removeAttribute('data-node-id');
        old.classList.add('mw-structure-exit');
        old.style.translate = `${row.x}px ${row.y}px`;
        plane.append(old);
        play(old, [{ opacity: 1 }, { opacity: 0 }], ui.motion.panel, 0, true);
        ring(el, true);
      } else if (before.rows.has(id)) ring(el, true);
      else {
        play(
          el,
          [
            { opacity: 0, transform: direction(row) + ' scale(.94)' },
            { opacity: 1, transform: 'none' },
          ],
          ui.motion.panel,
          i * stagger,
          false,
          ui.motion.easing,
        );
      }
    }
    for (const [id, el] of cards) {
      if (el.dataset.structureKind !== 'add' && before.rows.has(id) && visible(rows.get(id)!))
        ring(el, true);
    }
    const surviving = globalUndo && new Set(c.rows.map((r) => r.node.id));
    const priorAdditions =
      surviving && before.adopted
        ? [...before.adopted].filter(([id]) => !surviving.has(id))
        : [...before.cards].filter(([, el]) => el.dataset.structureKind === 'add');
    const solid = before.cards.size
      ? new Map(
          Array.from(port.querySelectorAll<HTMLElement>('.mw-node[data-node-id]'), (el) => [
            el.dataset.nodeId!,
            el,
          ]),
        )
      : undefined;
    for (const [id, el] of before.cards) {
      const next = solid?.get(id);
      if (
        next &&
        adoptionId !== before.adoptionId &&
        before.token !== token &&
        c.snapshot?.adoptedIds?.includes(id) &&
        !cards.has(id) &&
        el.dataset.structureKind !== 'renumber' &&
        visible(rows.get(id)!)
      )
        ring(next, false);
    }
    for (const [i, [id, old]] of priorAdditions.entries()) {
      const row = before.rows.get(id)!;
      // The disappearing face belongs to the previous plane. Recentring the
      // shorter document compensates scroll in the parent's layout effect,
      // after this child effect has cloned the visible exit faces.
      if (!visible(row, before.camera)) continue;
      const next = solid?.get(id);
      if (next) continue;
      const parent = row.parentId
        ? (rows.get(row.parentId) ?? before.rows.get(row.parentId))
        : undefined;
      const copy = old.cloneNode(true) as HTMLElement;
      copy.classList.add('mw-structure-exit');
      copy.inert = true;
      copy.ariaHidden = 'true';
      delete copy.dataset.nodeId;
      delete copy.dataset.reviewKey;
      copy.style.translate = `${row.x}px ${row.y}px`;
      plane.append(copy);
      const delay =
        Math.min(
          ui.motion.retreatStagger,
          (ui.motion.panel + 2 * ui.motion.retreatStagger - ui.motion.move) /
            Math.max(1, priorAdditions.length - 1),
        ) * i;
      if (parent) {
        const route = connections([parent, row], arrangement)[0];
        const outlet = exitPort(parent, arrangement);
        const down = arrangement === 'down' && row.depth === 1;
        // Collapse into the clear distance between inlet and spine before moving
        // alongside siblings. The original card's leading edge ends at the outlet.
        const dx = outlet.x - row.x - (down ? row.w / 2 : 0);
        const dy = outlet.y - row.y - (down ? 0 : row.h / 2);
        const lead = -route.dropLead;
        const small = Math.min(ui.zoom.actual, Math.abs(lead) / (down ? row.h : row.w));
        const pose = (x: number, y: number, scale: number) =>
          `translate(${x}px,${y}px) scale(${scale})`;
        copy.style.transformOrigin = down ? 'center top' : 'left center';
        play(
          copy,
          [
            { opacity: 1, transform: 'none' },
            { transform: pose(down ? 0 : lead, down ? lead : 0, small) },
            { transform: pose(down ? dx : lead, down ? lead : dy, small) },
            { opacity: 0, transform: pose(dx, dy, 0) },
          ],
          ui.motion.move,
          delay,
          true,
        );
        const link = port.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
        link.setAttribute('class', 'mw-connections mw-structure-links');
        link.setAttribute('aria-hidden', 'true');
        const edge = port.ownerDocument.createElementNS(link.namespaceURI, 'path');
        edge.setAttribute('d', route.path);
        link.append(edge);
        plane.prepend(link);
        play(link, [{ opacity: 1 }, { opacity: 0 }], ui.motion.move, delay, true);
      } else play(copy, [{ opacity: 1 }, { opacity: 0 }], ui.motion.move, delay, true);
    }
  }, [
    c.board,
    c.layout,
    c.snapshot?.token,
    owner,
    preview,
    arrangement,
    x,
    y,
    width,
    height,
    zoom,
  ]);
  useLayoutEffect(() => () => clear.current?.(), []);
}
