import type { TitleNumbering } from '../document-profile.ts';
import { applyOperations, flatten, type MindNode } from '../model.ts';
import { numberedTitles, type NumberedTitle } from '../numbering.ts';
import { adoptionOperations, type StructureEffect } from '../suggestions.ts';
import type { ReviewItem } from './review-selection.ts';

export type StructureAction = 'add' | 'split' | 'merge' | 'move' | 'rename' | 'delete';
export interface StructureMark {
  kind: StructureAction | 'merge-source' | 'origin' | 'renumber' | 'edit';
  id: string;
  before?: MindNode;
  after?: MindNode;
  oldNumber?: string;
  oldParentId?: string;
  parentId?: string;
  targetId?: string;
}
export interface StructureProjection {
  key: string;
  /** Reading order, including the original positions of moves and removals. */
  root: MindNode;
  adoptedRoot: MindNode;
  numbers: Map<string, NumberedTitle>;
  marks: Map<string, StructureMark>;
  counts: Partial<Record<StructureAction, number>>;
}

/** Offscreen map cards keep their original DOM while authority follows the current projection. */
export function isProjectedTarget(element: Element, preview: StructureProjection | undefined) {
  if (element.closest('[data-review-key]')) return true;
  if (!preview) return false;
  const id = element.closest<HTMLElement>('.mw-node[data-distant]')?.dataset.nodeId;
  return !!id && preview.marks.has(id);
}

function indexed(root: MindNode) {
  return new Map(flatten(root).map((row) => [row.node.id, row]));
}

// Older receipts record the two child lists without naming the moved sibling.
// Their longest common subsequence is the set that can stay in place.
function reordered(old: string[], next: string[]) {
  const rank = new Map(old.map((id, i) => [id, i]));
  const positions = next.map((id) => rank.get(id)!);
  const tails: number[] = [];
  const preceding: number[] = [];
  positions.forEach((position, i) => {
    let low = 0,
      high = tails.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (positions[tails[mid]] < position) low = mid + 1;
      else high = mid;
    }
    preceding[i] = low > 0 ? tails[low - 1] : -1;
    tails[low] = i;
  });
  const moved = new Set(next);
  for (let i = tails.at(-1) ?? -1; i >= 0; i = preceding[i]) moved.delete(next[i]);
  return moved;
}

function movement(
  before: ReturnType<typeof indexed>,
  after: ReturnType<typeof indexed>,
  effects: StructureEffect[],
) {
  const merged = new Map<string, string>();
  const explicitMoves = new Set<string>();
  for (const effect of effects) {
    if (effect.kind === 'move') explicitMoves.add(effect.id);
    if (effect.kind === 'merge') merged.set(effect.id, effect.targetId);
  }
  // A previously merged section may itself be merged in this batch. Its sourceIds
  // identify the original sources even for receipts written before effects existed.
  const mergeTargets = new Map<string, string>();
  for (const [id, { node }] of after) {
    if (!node.sourceIds || node.sourceIds.join('\0') === before.get(id)?.node.sourceIds?.join('\0'))
      continue;
    for (const source of node.sourceIds) mergeTargets.set(source, id);
  }
  for (const [id, { node }] of before) {
    if (after.has(id)) continue;
    const sources = node.sourceIds ?? [id];
    const target = mergeTargets.get(sources[0]);
    if (target && sources.every((source) => mergeTargets.get(source) === target))
      merged.set(id, target);
  }
  for (const [id, target] of merged) {
    if (after.has(id) || !after.has(target)) merged.delete(id);
  }
  const moved = new Set<string>();
  for (const [id, { node, parent }] of after) {
    const prior = before.get(id);
    if (!prior) continue;
    if (
      parent &&
      prior.parent &&
      prior.parent.id !== parent.id &&
      merged.get(prior.parent.id) !== parent.id
    )
      moved.add(id);
    const staying = (child: MindNode) =>
      before.get(child.id)?.parent?.id === id && after.get(child.id)?.parent?.id === id;
    const old = prior.node.children.filter(staying).map((child) => child.id);
    const next = node.children.filter(staying).map((child) => child.id);
    if (old.every((child, i) => child === next[i])) continue;
    if (explicitMoves.size) {
      const oldRank = new Map(old.map((child, i) => [child, i]));
      next.forEach((child, i) => {
        if (explicitMoves.has(child) && oldRank.get(child) !== i) moved.add(child);
      });
    } else {
      for (const child of reordered(old, next)) moved.add(child);
    }
  }
  return { merged, moved };
}

/** A single atomic receipt projects into the three views. No projected node is an edit target. */
export function projectStructure(
  original: MindNode | undefined,
  item: ReviewItem | undefined,
  numbering: TitleNumbering,
  arabic = false,
  originalNumbers?: ReadonlyMap<string, NumberedTitle>,
): StructureProjection | undefined {
  if (!original || !item || item.reason) return;
  const { entry } = item;
  if (entry.field !== 'structure' && entry.field !== 'title') return;
  let adoptedRoot = item.adoptedRoot;
  if (entry.field === 'title') {
    try {
      adoptedRoot = applyOperations(original, adoptionOperations(original, [entry]));
    } catch {
      // Older text queues can contain an empty or overlong title. Leave its
      // editable text review available when it cannot form a valid tree.
      return;
    }
  }
  if (!adoptedRoot) return;
  const before = indexed(original),
    after = indexed(adoptedRoot);
  const oldNumbers = originalNumbers ?? numberedTitles(original, numbering, arabic);
  const numbers = numberedTitles(adoptedRoot, numbering, arabic);
  const effects = entry.field === 'structure' ? (entry.effects ?? []) : [];
  const split = new Set(effects.flatMap((e) => (e.kind === 'split' ? [e.id] : [])));
  const { moved, merged } = movement(before, after, effects);
  const targets = new Set(merged.values());
  const marks = new Map<string, StructureMark>();
  const counts: StructureProjection['counts'] = {};
  const count = (kind: StructureAction) => {
    counts[kind] = (counts[kind] ?? 0) + 1;
  };
  function mark(id: string, kind: StructureMark['kind']) {
    const old = before.get(id);
    const next = after.get(id);
    const oldNumber = oldNumbers.get(id)?.prefix.trim();
    const result: StructureMark = {
      id,
      kind,
      before: old?.node,
      after: next?.node,
      oldParentId: old?.parent?.id,
      parentId: next?.parent?.id,
      oldNumber: next && oldNumber !== numbers.get(id)?.prefix.trim() ? oldNumber : undefined,
    };
    marks.set(id, result);
    return result;
  }
  for (const [id, { node }] of after) {
    const old = before.get(id)?.node;
    let kind: StructureAction | 'renumber' | 'edit' | undefined;
    if (!old) kind = 'add';
    else if (targets.has(id)) kind = 'merge';
    else if (
      split.has(id) ||
      (old.body !== node.body && node.children.some((child) => !before.has(child.id)))
    )
      kind = 'split';
    else if (moved.has(id)) kind = 'move';
    else if (old.title !== node.title) kind = 'rename';
    else if (old.body !== node.body || old.note !== node.note) kind = 'edit';
    else if (numbers.get(id)?.prefix !== oldNumbers.get(id)?.prefix) kind = 'renumber';
    if (!kind) continue;
    mark(id, kind);
    if (kind !== 'renumber' && kind !== 'edit') count(kind);
  }
  for (const [id, { parent }] of before) {
    if (after.has(id)) continue;
    const target = merged.get(id);
    mark(id, target ? 'merge-source' : 'delete').targetId = target;
    if (!target && parent && after.has(parent.id)) count('delete');
    numbers.set(id, oldNumbers.get(id)!);
  }
  const used = new Set([...before.keys(), ...after.keys()]);
  const open = new Set<string>();
  for (const [id, mark] of marks) {
    if (mark.kind === 'renumber') continue;
    for (const tree of [before, after]) {
      let parent = tree.get(id)?.parent;
      while (parent) {
        if (parent.collapsed) open.add(parent.id);
        parent = tree.get(parent.id)?.parent;
      }
    }
  }
  function origin(node: MindNode): MindNode {
    let id = 'origin:' + node.id;
    while (used.has(id)) id = 'origin:' + id;
    used.add(id);
    marks.set(id, {
      id: node.id,
      kind: 'origin',
      before: node,
      after: after.get(node.id)?.node,
      targetId: node.id,
      oldParentId: before.get(node.id)?.parent?.id,
      parentId: after.get(node.id)?.parent?.id,
    });
    numbers.set(id, { ...oldNumbers.get(node.id)!, id });
    return { ...node, id, children: [] };
  }
  function removed(node: MindNode): MindNode {
    return {
      ...node,
      collapsed: node.collapsed && !open.has(node.id),
      children: node.children.flatMap((child) =>
        after.has(child.id) ? (moved.has(child.id) ? [origin(child)] : []) : [removed(child)],
      ),
    };
  }
  // Insert each shadow before its next stationary sibling. Walking backwards
  // keeps adjacent removals in their original order when siblings also move.
  const changedRecords = new Set(
    entry.field === 'structure' ? entry.patch.changes.map((c) => c.id) : [entry.id],
  );
  function display(node: MindNode): MindNode {
    const shadows = new Map<string | undefined, MindNode[]>();
    let anchor: string | undefined;
    const old = before.get(node.id)?.node.children ?? [];
    for (let i = old.length - 1; i >= 0; i--) {
      const child = old[i];
      let shadow: MindNode;
      if (moved.has(child.id)) shadow = origin(child);
      else if (!after.has(child.id)) shadow = removed(child);
      else {
        if (after.get(child.id)?.parent?.id === node.id) anchor = child.id;
        continue;
      }
      const siblings = shadows.get(anchor) ?? [];
      siblings.push(shadow);
      shadows.set(anchor, siblings);
    }
    const children: MindNode[] = [];
    for (const child of node.children) {
      children.push(...(shadows.get(child.id)?.reverse() ?? []), display(child));
    }
    children.push(...(shadows.get(undefined)?.reverse() ?? []));
    const collapsed = node.collapsed && !open.has(node.id);
    const previous = before.get(node.id)?.node;
    if (
      previous &&
      !changedRecords.has(node.id) &&
      previous.collapsed === collapsed &&
      children.length === previous.children.length &&
      children.every((child, i) => child === previous.children[i])
    )
      return previous;
    return collapsed === node.collapsed &&
      children.length === node.children.length &&
      children.every((child, i) => child === node.children[i])
      ? node
      : { ...node, children, collapsed };
  }
  return { key: item.key, root: display(adoptedRoot), adoptedRoot, numbers, marks, counts };
}
