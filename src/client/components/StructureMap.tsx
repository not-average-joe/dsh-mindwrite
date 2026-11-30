import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { mapTokens as map, styleTokens as ui, breakpoints } from '../../style-tokens.ts';
import type { StructureMark, StructureProjection } from '../structure-projection.ts';
import {
  creatingChildren,
  formerNumber,
  structureBadge,
  structureNumber,
  addedChildren,
} from '../structure-copy.ts';
import { textWidth } from '../map-card.ts';
import { visibleCreationPosition } from '../creating-position.ts';
import { connections, type Arrangement, type LayoutNode, type TreeLayout } from '../layout.ts';
import type { EditorController } from '../hooks/useEditor.ts';

export function StructureCard({
  row,
  mark,
  beforeTitle,
  preview,
  language,
  style,
  open,
}: {
  row: LayoutNode;
  mark: StructureMark;
  beforeTitle?: string;
  preview: StructureProjection;
  language: string;
  style: React.CSSProperties;
  open: () => void;
}) {
  const { node, depth } = row;
  const heading = preview.numbers.get(node.id);
  const badge = structureBadge(mark, preview, language);
  const compared = ['split', 'merge', 'edit'].includes(mark.kind);
  const former = mark.oldNumber ? formerNumber(mark.oldNumber, language) : '';
  const number = structureNumber(heading?.prefix, mark.kind, language);
  const before = mark.before?.body ?? '';
  const after = mark.after?.body ?? '';
  // A merge can bring in source paragraphs on either side of the surviving text.
  // Keep the full before/after comparison for receipts that also rewrite that text.
  const added =
    mark.kind === 'merge' && after.includes(before) ? after.replace(before, '').trim() : undefined;
  const title = heading?.title ?? node.title;
  const rename = beforeTitle !== undefined && beforeTitle !== title && mark.after;
  return (
    <button
      type="button"
      className="mw-node mw-structure-card"
      data-map-card=""
      data-node-id={node.id}
      data-review-key={preview.key}
      data-structure-kind={mark.kind}
      data-depth={Math.min(depth, 3)}
      data-selected="false"
      title={[badge, number, title, former].filter(Boolean).join(' · ')}
      onClick={(e) => {
        e.stopPropagation();
        open();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      style={style}
    >
      <span className="mw-structure-title">
        {number && <small className="mw-node-number">{number}</small>}
        <strong className="mw-structure-heading">
          {rename ? (
            <>
              <del>{beforeTitle}</del>
              {' → '}
              <ins>{title}</ins>
            </>
          ) : (
            title
          )}
        </strong>
        {badge && <small className="mw-structure-badge">{badge}</small>}
        {former && mark.kind === 'renumber' && <small>{former}</small>}
      </span>
      {former && mark.kind === 'move' && <small className="mw-structure-former">{former}</small>}
      {added !== undefined ? (
        <>
          {before && (
            <small className="mw-structure-excerpt" title={before}>
              {before}
            </small>
          )}
          {added && (
            <ins className="mw-structure-excerpt" title={added}>
              {language.startsWith('zh') ? '并入：' : 'Merged in: '}
              {added}
            </ins>
          )}
        </>
      ) : compared && mark.before?.body !== mark.after?.body ? (
        <>
          {mark.before?.body && (
            <del className="mw-structure-excerpt" title={mark.before.body}>
              {mark.before.body}
            </del>
          )}
          {mark.after?.body && (
            <ins className="mw-structure-excerpt" title={mark.after.body}>
              {mark.after.body}
            </ins>
          )}
        </>
      ) : (
        mark.kind !== 'origin' &&
        node.body && (
          <small className="mw-structure-excerpt" title={node.body}>
            {node.body}
          </small>
        )
      )}
    </button>
  );
}

function bounds(rows: LayoutNode[]) {
  const x = Math.min(...rows.map((r) => r.x)),
    y = Math.min(...rows.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rows.map((r) => r.x + r.w)) - x,
    h: Math.max(...rows.map((r) => r.y + r.h)) - y,
  };
}

export function StructureEnvelope({
  layout,
  preview,
  language,
}: {
  layout: TreeLayout;
  preview: StructureProjection;
  language: string;
}) {
  const members = layout.nodes.filter((r) => {
    const mark = preview.marks.get(r.node.id);
    return mark && mark.kind !== 'renumber';
  });
  if (members.length < 2) return null;
  const box = bounds(members);
  const byId = new Map(members.map((r) => [r.node.id, r]));
  const x = box.x + box.w + ui.space.regular + ui.space.large;
  const labelX = x + ui.space.small;
  let widestLabel = 0;
  const chinese = language.startsWith('zh');
  // Keep the indication of origin/destination outside both card faces.
  const links = members.flatMap((origin) => {
    const mark = preview.marks.get(origin.node.id)!;
    const to = mark.targetId && byId.get(mark.targetId);
    if (!to || (mark.kind !== 'origin' && mark.kind !== 'merge-source')) return [];
    const start = origin.x + origin.w,
      end = to.x + to.w;
    const y = origin.y + origin.h / 2,
      dest = to.y + to.h / 2;
    const radius = Math.min(map.edge.radius, Math.abs(dest - y) / 2);
    const dy = Math.sign(dest - y) * radius;
    const names =
      mark.kind === 'merge-source'
        ? ['并入', 'Merge']
        : dest < y
          ? ['上移', 'Move up']
          : dest > y
            ? ['下移', 'Move down']
            : ['移动', 'Move'];
    const label = names[chinese ? 0 : 1];
    widestLabel = Math.max(widestLabel, textWidth(label, ui.type.aux.size, Infinity));
    return (
      <g key={origin.node.id}>
        <path
          d={`M${start},${y} H${x - radius} Q${x},${y} ${x},${y + dy} V${dest - dy} Q${x},${dest} ${x - radius},${dest} H${end}`}
        />
        <path
          className="mw-structure-arrow"
          d={`M${end + ui.space.small},${dest - ui.space.small} L${end},${dest} l${ui.space.small},${ui.space.small}`}
        />
        <text x={labelX} y={(y + dest) / 2} dominantBaseline="middle">
          {label}
        </text>
      </g>
    );
  });
  const linkWidth = labelX - box.x + widestLabel + ui.space.small;
  return (
    <>
      <div
        aria-hidden="true"
        className="mw-structure-envelope"
        data-structure-group={preview.key}
        style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      />
      {links.length > 0 && (
        <svg
          aria-hidden="true"
          className="mw-connections mw-structure-links"
          width={linkWidth}
          height={box.h}
          viewBox={`${box.x} ${box.y} ${linkWidth} ${box.h}`}
          style={{ left: box.x, top: box.y }}
        >
          {links}
        </svg>
      )}
    </>
  );
}

const motionQuery = '(prefers-reduced-motion: reduce)';
function observeMotion(changed: () => void) {
  const preference = matchMedia(motionQuery);
  preference.addEventListener?.('change', changed);
  return () => preference.removeEventListener?.('change', changed);
}
const readMotion = () => matchMedia(motionQuery).matches;

export function CreatingMapCard({
  editor: c,
  layout,
  parentId,
  arrangement,
  width,
  language,
}: {
  editor: EditorController;
  layout: TreeLayout;
  parentId: string;
  arrangement: Arrangement;
  width: number;
  language: string;
}) {
  const reduced = useSyncExternalStore(observeMotion, readMotion, () => false);
  const { size, offset, mapScroll } = c.navigation;
  const [scroll, setScroll] = useState(mapScroll.current);
  useLayoutEffect(() => {
    const port = c.board.current;
    if (!port) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = mapScroll.current;
      setScroll((old) => (old.left === next.left && old.top === next.top ? old : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    port.addEventListener('scroll', schedule, { passive: true });
    return () => {
      port.removeEventListener('scroll', schedule);
      cancelAnimationFrame(frame);
    };
  }, [c.board, mapScroll]);
  const index = layout.nodes.findIndex((r) => r.node.id === parentId);
  if (index < 0) return null;
  const parent = layout.nodes[index];
  // The placeholder is paint only. Look for space beyond the last visible descendant
  // before the next branch, or use the free outer gutter of a tightly stacked tree.
  let tail = index;
  while (tail + 1 < layout.nodes.length && layout.nodes[tail + 1].depth > parent.depth) tail++;
  const child = layout.nodes[index + 1];
  const hasChildren = tail !== index;
  const h = reduced ? ui.size.toolbar : hasChildren ? ui.size.rowWide : ui.size.paneMin;
  const w = Math.min(
    ui.size.drawerMin,
    width < breakpoints.narrow ? map.right.narrowWidths[2] : parent.w,
  );
  const gap = width < breakpoints.narrow ? map.right.narrowGap : map.right.columnGap;
  let x = parent.x + parent.w + gap,
    y = parent.y + (parent.h - h) / 2;
  if (hasChildren) {
    x = child.x;
    y = Math.max(...layout.nodes.slice(index + 1, tail + 1).map((r) => r.y + r.h)) + ui.space.small;
  }
  // A sibling in the following chapter can occupy that gap. Slide the floating
  // card sideways until its text is clear, without changing the tree's extent.
  const nearby = layout.nodes.filter((r) => r.y < y + h && r.y + r.h > y).sort((a, b) => a.x - b.x);
  for (const row of nearby) {
    if (row.x < x + w && row.x + row.w > x) x = row.x + row.w + ui.space.regular;
  }
  const natural = { x, y, w, h };
  const pad = ui.space.regular;
  const view = {
    x: (scroll.left - offset.x + pad) / c.zoom,
    y: (scroll.top - offset.y + size.fitTop + pad) / c.zoom,
    w: (size.width - 2 * pad) / c.zoom,
    h: (size.fitHeight - 2 * pad) / c.zoom,
  };
  const place = visibleCreationPosition(parent, layout.nodes, natural, view);
  const ghost = {
    ...parent,
    parentId,
    node: { ...parent.node, id: '' },
    depth: parent.depth + 1,
    ...place,
  };
  // The compact card attaches directly to the lower edge of its own parent.
  let path: string | undefined;
  if (place === natural) path = connections([parent, ghost], arrangement)[0]?.path;
  else {
    const portX =
      Math.max(parent.x, ghost.x) +
      Math.max(0, Math.min(parent.x + parent.w, ghost.x + ghost.w) - Math.max(parent.x, ghost.x)) /
        2;
    const startY = parent.y + parent.h;
    path = `M${portX},${startY} V${ghost.y}`;
  }
  const wire = bounds([parent, ghost]);
  return (
    <>
      <svg
        aria-hidden="true"
        className="mw-connections mw-creating-link"
        width={wire.w}
        height={wire.h}
        viewBox={`${wire.x} ${wire.y} ${wire.w} ${wire.h}`}
        style={{ left: wire.x, top: wire.y }}
      >
        {path && <path d={path} />}
      </svg>
      <div
        role="status"
        data-creating-parent={parentId}
        data-compact={place !== natural || undefined}
        className="mw-creating-card"
        style={{ left: ghost.x, top: ghost.y, width: ghost.w, height: ghost.h }}
      >
        <span>{creatingChildren(language)}</span>
        <i aria-hidden="true" />
        {place === natural && !hasChildren && ghost.h > ui.size.rowWide && <i aria-hidden="true" />}
      </div>
    </>
  );
}

type Side = 'left' | 'right' | 'top' | 'bottom';
const directions = {
  left: ['左侧', 'on the left', '←'],
  right: ['右侧', 'on the right', '→'],
  top: ['上方', 'above', '↑'],
  bottom: ['下方', 'below', '↓'],
} as const;

export function StructureBeacon({
  editor: c,
  rows,
}: {
  editor: EditorController;
  rows: LayoutNode[];
}) {
  const [clipped, setClipped] = useState<{ side: Side; count: number; mixed: boolean }>();
  const locate = useRef<() => void>();
  const { x, y } = c.navigation.offset;
  const { mapViewport, size } = c.navigation;
  useLayoutEffect(() => {
    const port = c.board.current;
    if (!port || !rows.length) {
      setClipped(undefined);
      return;
    }
    const group = bounds(rows);
    let frame = 0;
    let targeted: 'group' | 'first' = 'group';
    function refresh() {
      frame = 0;
      const slot = mapViewport.current.geometry;
      if (!slot) return;
      const { width, portHeight, frame: portFrame, controls, top, height } = slot;
      const { left, top: scrollTop } = c.navigation.mapScroll.current;
      const tolerance = ui.space.regular;
      let side: Side | undefined;
      let count = 0,
        mixed = false;
      for (const row of rows) {
        const l = x + row.x * c.zoom - left,
          t = y + row.y * c.zoom - scrollTop;
        const r = l + row.w * c.zoom,
          b = t + row.h * c.zoom;
        let cut: Side | undefined =
          r > width + tolerance
            ? 'right'
            : l < -tolerance
              ? 'left'
              : b > portHeight + tolerance
                ? 'bottom'
                : t < -tolerance
                  ? 'top'
                  : undefined;
        if (!cut) {
          const cover = controls.find(
            (box) =>
              Math.min(r + portFrame.left, box.right) - Math.max(l + portFrame.left, box.left) >
                tolerance &&
              Math.min(b + portFrame.top, box.bottom) - Math.max(t + portFrame.top, box.top) >
                tolerance,
          );
          if (cover)
            cut =
              (cover.top + cover.bottom) / 2 < portFrame.top + portHeight / 2 ? 'top' : 'bottom';
        }
        if (
          targeted === 'first' &&
          row === rows[0] &&
          l < width &&
          r > 0 &&
          t < top + height &&
          b > top
        )
          break;
        if (cut) {
          if (side && side !== cut) mixed = true;
          side ??= cut;
          count++;
        }
      }
      const next = side ? { side, count, mixed } : undefined;
      setClipped((old) =>
        old?.side === next?.side && old?.count === next?.count && old?.mixed === next?.mixed
          ? old
          : next,
      );
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(refresh);
    };
    mapViewport.current.resized = schedule;
    schedule();
    port.addEventListener('scroll', schedule, { passive: true });
    locate.current = () => {
      const slot = mapViewport.current.geometry;
      if (!slot) return;
      targeted =
        group.h * c.zoom > slot.height || group.w * c.zoom > slot.width ? 'first' : 'group';
      const box = targeted === 'first' ? rows[0] : group;
      c.navigation.panToPreview({
        left: x + (box.x + box.w / 2) * c.zoom - slot.width / 2,
        top: y + (box.y + box.h / 2) * c.zoom - (slot.top + slot.height / 2),
      });
    };
    return () => {
      mapViewport.current.resized = undefined;
      port.removeEventListener('scroll', schedule);
      cancelAnimationFrame(frame);
      locate.current = undefined;
    };
  }, [rows, x, y, c.zoom, mapViewport, c.board]);
  if (!clipped || !c.structurePreview) return null;
  const { side, count, mixed } = clipped;
  const summary = addedChildren(count, c.language);
  const [zh, en, arrow] = directions[side];
  return (
    <button
      type="button"
      className="mw-structure-beacon"
      data-side={side}
      style={{
        bottom:
          side === 'bottom'
            ? Math.max(ui.size.toolbar, size.height - size.fitTop - size.fitHeight)
            : undefined,
      }}
      onClick={() => locate.current?.()}
    >
      {c.language.startsWith('zh')
        ? `${mixed ? '视野外' : zh}${summary} · 定位`
        : `${summary} ${mixed ? 'out of view' : en} · Locate`}{' '}
      {arrow}
    </button>
  );
}
