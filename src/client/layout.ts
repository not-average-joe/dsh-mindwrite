import type { MindNode } from '../model.ts';

import { breakpoints, mapTokens as map, styleTokens } from '../style-tokens.ts';
import {
  describeMapCard,
  savedMapSource,
  textWidth,
  type MapCardContent,
  type MapCardSource,
} from './map-card.ts';

export const arrangements = ['right', 'down', 'directory'] as const;
export type Arrangement = (typeof arrangements)[number];
export function readArrangement(value: unknown): Arrangement {
  return arrangements.find((form) => form === value) ?? 'right';
}
export interface LayoutNode {
  node: MindNode;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  parentId?: string;
}
export interface TreeLayout {
  cards: ReadonlyMap<string, MapCardContent>;
  nodes: LayoutNode[];
  width: number;
  height: number;
}

const { margin } = map;
// Reuse card measurements across projections of the same document.
const measurements = new WeakMap<
  MapCardSource,
  {
    arrangement: Arrangement;
    viewport: number;
    dense: boolean;
    entries: WeakMap<MindNode, { depth: number; w: number; card: MapCardContent }>;
  }
>();

function layoutCanvas(
  arrangement: Arrangement,
  viewport: number,
  dense: boolean,
  source: MapCardSource,
) {
  let measured = measurements.get(source);
  if (
    !measured ||
    measured.arrangement !== arrangement ||
    measured.viewport !== viewport ||
    measured.dense !== dense
  ) {
    measured = { arrangement, viewport, dense, entries: new WeakMap() };
    measurements.set(source, measured);
  }
  const cache = measured.entries;
  const nodes: LayoutNode[] = [];
  const cards = new Map<string, MapCardContent>();
  function place(
    node: MindNode,
    depth: number,
    x: number,
    y: number,
    w: number,
    parentId?: string,
  ) {
    const cached = cache.get(node);
    const card =
      cached && cached.depth === depth && cached.w === w
        ? cached.card
        : describeMapCard(node, depth, w, viewport, dense, arrangement, source);
    if (card !== cached?.card) cache.set(node, { depth, w, card });
    const row = { node, depth, x, y, w, h: card.height, parentId };
    cards.set(node.id, card);
    nodes.push(row);
    return row;
  }
  function bounds(): TreeLayout {
    return {
      nodes,
      cards,
      width: Math.max(...nodes.map((r) => r.x + r.w)) + margin,
      height: Math.max(...nodes.map((r) => r.y + r.h)) + margin,
    };
  }
  return { nodes, place, bounds };
}

// Anchor headings near their first child, keeping a long branch readable from its beginning.
export function rightLayout(
  root: MindNode,
  viewport: number = breakpoints.wide,
  dense = true,
  source = savedMapSource(root),
): TreeLayout {
  const rules = map.right;
  const narrow = viewport < breakpoints.narrow;
  const gap = narrow ? rules.narrowGap : rules.columnGap;
  const canvas = layoutCanvas('right', viewport, dense, source);
  function place(
    node: MindNode,
    depth: number,
    x: number,
    top: number,
    parentId?: string,
    minCenter = top,
  ): number {
    const w = (narrow ? rules.narrowWidths : rules.widths)[Math.min(depth, 2)];
    const row = canvas.place(node, depth, x, top, w, parentId);
    top = Math.max(top, minCenter - row.h / 2);
    const firstChild = canvas.nodes.length;
    const single = !node.collapsed && node.children.length === 1;
    let bottom = top;
    if (!node.collapsed)
      node.children.forEach((child, i) => {
        if (i) bottom += depth === 0 ? rules.chapterGap : dense ? rules.denseGap : rules.rowGap;
        bottom = place(
          child,
          depth + 1,
          x + w + gap,
          bottom,
          node.id,
          single ? top + row.h / 2 : bottom,
        );
      });
    const middle = Math.max(0, (bottom - top - row.h) / 2);
    const child = canvas.nodes[firstChild];
    row.y = single
      ? child.y + (child.h - row.h) / 2
      : top + (dense ? Math.min(rules.anchorOffset, middle) : middle);
    return Math.max(bottom, row.y + row.h);
  }
  place(root, 0, margin, margin);
  return canvas.bounds();
}

// Each chapter owns a column. Only nested levels need more horizontal space.
export function downLayout(
  root: MindNode,
  viewport: number = breakpoints.wide,
  dense = true,
  source = savedMapSource(root),
): TreeLayout {
  const rules = map.down;
  const canvas = layoutCanvas('down', viewport, dense, source);
  const rootFont = viewport >= breakpoints.wide ? styleTokens.type.doc : styleTokens.type.chapter;
  const foldSpace = root.children.length ? map.card.fold + map.card.gap : 0;
  const width =
    textWidth(source.value(root, 'title'), rootFont.size, rules.rootMax) +
    2 * (map.card.padX + map.card.border) +
    foldSpace;
  const heading = canvas.place(
    root,
    0,
    margin,
    margin,
    Math.max(
      map.minExtent,
      Math.min(viewport - 2 * margin, rules.rootMax, Math.max(rules.rootMin, Math.ceil(width))),
    ),
  );
  if (root.collapsed || !root.children.length) return canvas.bounds();

  const chapterWidth = viewport >= breakpoints.wide ? rules.chapter : rules.compactChapter;
  let left = margin;
  const centers = root.children.map((chapter) => {
    const center = left + chapterWidth / 2;
    let right = left + chapterWidth;
    let top = heading.y + heading.h + rules.rootGap;
    function stack(node: MindNode, depth: number, x: number, parentId: string) {
      const w = depth === 1 ? chapterWidth : chapterWidth - rules.indent;
      const row = canvas.place(node, depth, x, top, w, parentId);
      right = Math.max(right, x + w);
      top += row.h + (depth === 1 ? rules.chapterGap : rules.rowGap);
      if (!node.collapsed)
        for (const child of node.children) stack(child, depth + 1, x + rules.indent, node.id);
    }
    stack(chapter, 1, left, root.id);
    left = right + rules.columnGap;
    return center;
  });
  heading.x = (centers[0] + centers.at(-1)!) / 2 - heading.w / 2;
  const shift = Math.max(0, margin - heading.x);
  if (shift) for (const row of canvas.nodes) row.x += shift;
  return canvas.bounds();
}

export function directoryLayout(
  root: MindNode,
  viewport: number = map.initialWidth,
  dense = false,
  source = savedMapSource(root),
): TreeLayout {
  const rules = map.directory;
  const canvas = layoutCanvas('directory', viewport, dense, source);
  let top = margin;
  function indent(node: MindNode, depth: number, parentId?: string) {
    const offset = depth * rules.indent;
    const w =
      viewport >= breakpoints.wide
        ? rules.wideWidth
        : Math.max(rules.minWidth, Math.min(rules.maxWidth, viewport - margin * 2 - offset));
    const row = canvas.place(node, depth, margin + offset, top, w, parentId);
    top += row.h + rules.gap;
    if (!node.collapsed) node.children.forEach((child) => indent(child, depth + 1, node.id));
  }
  indent(root, 0);
  return canvas.bounds();
}

export const layouts = { right: rightLayout, down: downLayout, directory: directoryLayout };
/** Ports depend on the parent only. Stacked descendants use the clear inset beside their column. */
export function exitPort(parent: LayoutNode, arrangement: Arrangement) {
  if (arrangement === 'right') return { x: parent.x + parent.w, y: parent.y + parent.h / 2 };
  const inset =
    arrangement === 'directory'
      ? map.edge.directoryInset
      : parent.depth === 0
        ? parent.w / 2
        : map.edge.downInset;
  return { x: parent.x + inset, y: parent.y + parent.h };
}

function connection(parent: LayoutNode, row: LayoutNode, arrangement: Arrangement) {
  const { x, y } = exitPort(parent, arrangement);
  const cy = row.y + row.h / 2;
  if (arrangement === 'directory') {
    const r = Math.min(map.edge.radius, cy - y, row.x - x);
    return `M${x},${y} V${cy - r} Q${x},${cy} ${x + r},${cy} H${row.x}`;
  }
  if (arrangement === 'down') {
    if (row.depth === 1) {
      const endX = row.x + row.w / 2;
      const mid = y + (row.y - y) * map.edge.tension;
      return `M${x},${y} C${x},${mid} ${endX},${mid} ${endX},${row.y}`;
    }
    // Stay in the parent's gutter until the target row, including on deep, uneven branches.
    const endX = row.x;
    const bend = Math.min(map.down.bend, endX - x, cy - y);
    return `M${x},${y} V${cy - bend} C${x},${cy} ${endX - bend},${cy} ${endX},${cy}`;
  }
  if (Math.abs(y - cy) <= map.card.border / 2) return `M${x},${y} H${row.x}`;
  const mid = x + (row.x - x) * map.edge.tension;
  return `M${x},${y} C${mid},${y} ${mid},${cy} ${row.x},${cy}`;
}

export function connections(nodes: LayoutNode[], arrangement: Arrangement) {
  const byId = new Map(nodes.map((row) => [row.node.id, row]));
  return nodes.flatMap((row) => {
    const parent = row.parentId && byId.get(row.parentId);
    return parent ? [{ row, path: connection(parent, row, arrangement) }] : [];
  });
}
/** Fit the controls on the two outward edges without changing any card or scroll extent. */
export function handleSizes(
  row: LayoutNode,
  nodes: LayoutNode[],
  arrangement: Arrangement,
  zoom: number,
) {
  const max = styleTokens.size.controlSmall;
  const midX = row.x + row.w / 2,
    midY = row.y + row.h / 2;
  let right: number = max,
    below: number = max;
  for (const n of nodes) {
    if (n === row) continue;
    if (n.x >= row.x + row.w && n.y < midY + max / 2 && n.y + n.h > midY - max / 2)
      right = Math.min(right, n.x - row.x - row.w);
    if (n.y >= row.y + row.h && n.x < midX + max / 2 && n.x + n.w > midX - max / 2)
      below = Math.min(below, n.y - row.y - row.h);
  }
  const [child, sibling] = arrangement === 'down' ? [below, right] : [right, below];
  return { child, sibling: sibling * zoom >= styleTokens.space.large ? sibling : 0 };
}

export function fitZoom(width: number, height: number, tree: TreeLayout): number {
  return Math.min(
    styleTokens.zoom.actual,
    Math.max(map.minExtent, width - map.fitInset) / tree.width,
    Math.max(map.minExtent, height - map.fitInset) / tree.height,
  );
}

/** A remote revision may change the tree while its author is reading or holding a pointer.
 * Keep surviving hit rectangles, drop deleted IDs and display new material below them.
 * The next author layout command uses the ordinary arrangement again. */
export function keepReadingPositions(tree: TreeLayout, before: TreeLayout): TreeLayout {
  if (tree === before) return tree;
  const previous = new Map(before.nodes.map((row) => [row.node.id, row]));
  let newTop = Infinity;
  for (const row of tree.nodes) if (!previous.has(row.node.id)) newTop = Math.min(newTop, row.y);
  const extra = Math.max(0, before.height - newTop);
  const nodes = tree.nodes.map((row) => {
    const old = previous.get(row.node.id);
    return old ? { ...row, x: old.x, y: old.y, w: old.w, h: old.h } : { ...row, y: row.y + extra };
  });
  return {
    ...tree,
    nodes,
    width: Math.max(before.width, ...nodes.map((row) => row.x + row.w + margin)),
    height: Math.max(before.height, ...nodes.map((row) => row.y + row.h + margin)),
  };
}
