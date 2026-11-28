import { flatten, maxNodeDepth, type MindNode, type Operation } from '../model.ts';

export type MoveNode = Extract<Operation, { type: 'move' }>;
export type DropZone = 'before' | 'inside' | 'after';
interface DropSlot {
  id: string;
  zone: DropZone;
  move: MoveNode;
}

/** Enumerate legal destinations in the tree after lifting the source. */
export function dropSlots(root: MindNode, sourceId: string) {
  const slots = new Map<string, DropSlot[]>();
  const source = flatten(root).find((r) => r.node.id === sourceId);
  if (!source?.parent) return slots;
  const { node: moving, parent: oldParent } = source;
  const height = Math.max(...flatten(moving).map((r) => r.depth));
  const oldIndex = oldParent.children.indexOf(moving);
  function visit(parent: MindNode, depth: number) {
    if (parent.kind === 'preamble') return;
    const children = parent.children.filter((n) => n.id !== sourceId);
    function slot(id: string, zone: DropZone, index: number) {
      if (parent === oldParent && index === oldIndex) return;
      if (depth + 1 + height > maxNodeDepth || (moving.kind && depth)) return;
      const entry = {
        id,
        zone,
        move: { type: 'move' as const, id: sourceId, parentId: parent.id, index },
      };
      const list = slots.get(id);
      if (list) list.push(entry);
      else slots.set(id, [entry]);
    }
    children.forEach((n, i) => {
      slot(n.id, 'before', i);
      slot(n.id, 'after', i + 1);
      visit(n, depth + 1);
    });
    slot(parent.id, 'inside', children.length);
  }
  visit(root, 0);
  return slots;
}

export interface DropCard {
  id: string;
  across: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Three line segments stand for the leading edge, center and trailing edge of a card.
 * Squared distance to a finite segment also works in the whitespace outside the tree. */
export function nearestDrop(
  cards: DropCard[],
  slots: Map<string, DropSlot[]>,
  x: number,
  y: number,
) {
  let nearest: DropSlot | undefined,
    best = Infinity;
  for (const card of cards) {
    const options = slots.get(card.id);
    if (!options) continue;
    const { across, left, top, width, height } = card;
    const axis = across ? x - left : y - top,
      size = across ? width : height;
    const cross = across ? y - top : x - left;
    const outside = Math.max(0, -cross, cross - (across ? height : width));
    for (const slot of options) {
      const along = axis - (slot.zone === 'before' ? 0 : slot.zone === 'after' ? size : size / 2);
      const distance = along * along + outside * outside;
      if (distance < best) {
        best = distance;
        nearest = slot;
      }
    }
  }
  return nearest;
}
