import { flatten, selectedRoots, type MindNode } from '../model.ts';
import type { ReviewItem } from './review-selection.ts';
import type { SelectionItem } from './selection.ts';

export type FoldCommand =
  | { level: number }
  | { id: string; scope: 'node' | 'siblings' | 'subtree'; collapsed: boolean }
  | { ids: string[]; scope: 'subtree'; collapsed: boolean };

/** Include unchanged targets so the same command also dismisses temporary navigation reveals. */
export function foldTargets(root: MindNode, command: FoldCommand) {
  const rows = flatten(root);
  const targets = new Map<MindNode, boolean>();
  function set(node: MindNode, collapsed: boolean) {
    if (node.children.length || node.body.trim() || node.collapsed) targets.set(node, collapsed);
  }
  if ('level' in command) {
    for (const { node, depth } of rows) set(node, depth >= command.level);
  } else if (command.scope === 'subtree') {
    const roots = selectedRoots(rows, new Set('ids' in command ? command.ids : [command.id]));
    for (const row of roots) for (const { node } of flatten(row.node)) set(node, command.collapsed);
  } else {
    const row = rows.find(({ node }) => node.id === command.id);
    if (!row) return targets;
    if (command.scope === 'siblings') {
      row.parent?.children.forEach((sibling) => set(sibling, command.collapsed));
    } else set(row.node, command.collapsed);
  }
  return targets;
}

export type FoldCounts = { pending: number; selected: number };
const emptyCounts: ReadonlyMap<string, FoldCounts> = new Map();
export function hiddenCounts(
  root: MindNode | undefined,
  reviews: ReviewItem[],
  items: SelectionItem[],
) {
  if (!root || (!reviews.length && !items.length)) return emptyCounts;
  const hidden = new Map<string, FoldCounts>();
  const own = new Map<string, FoldCounts>();
  const ownBody = new Map<string, FoldCounts>();
  function count(id: string, field: keyof FoldCounts, body: boolean) {
    const totals = own.get(id) ?? { pending: 0, selected: 0 };
    totals[field]++;
    own.set(id, totals);
    if (body) {
      const inside = ownBody.get(id) ?? { pending: 0, selected: 0 };
      inside[field]++;
      ownBody.set(id, inside);
    }
  }
  for (const { entry } of reviews)
    count(entry.id, 'pending', entry.field === 'body' || entry.field === 'children');
  for (const item of items) count(item.nodeId, 'selected', item.paragraph !== undefined);
  function visit(node: MindNode): FoldCounts {
    const inside = ownBody.get(node.id) ?? { pending: 0, selected: 0 };
    const total = own.get(node.id) ?? { pending: 0, selected: 0 };
    for (const child of node.children) {
      const counts = visit(child);
      inside.pending += counts.pending;
      inside.selected += counts.selected;
      total.pending += counts.pending;
      total.selected += counts.selected;
    }
    if (node.collapsed && (inside.pending || inside.selected)) hidden.set(node.id, inside);
    return total;
  }
  visit(root);
  return hidden.size ? hidden : emptyCounts;
}
