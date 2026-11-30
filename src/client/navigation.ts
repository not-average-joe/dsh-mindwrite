import { styleTokens } from '../style-tokens.ts';
import { flatten, type MindNode } from '../model.ts';
import type { NumberedTitle } from '../numbering.ts';
import type { Numbering } from '../format.ts';
/** Return the span only when the entire selection forms a contiguous run of siblings. */
export function siblingBlock(rows: ReturnType<typeof flatten>, ids: string[]) {
  const parent = rows.find((r) => r.node.id === ids[0])?.parent;
  if (!parent) return;
  const selected = new Set(ids);
  const first = parent.children.findIndex((n) => selected.has(n.id));
  const last = first + selected.size - 1;
  if (
    last < parent.children.length &&
    parent.children.slice(first, last + 1).every((n) => selected.has(n.id))
  )
    return { parent, first, last };
}
export function ancestors(root: MindNode, id: string): MindNode[] {
  if (root.id === id) return [root];
  for (const child of root.children) {
    const chain = ancestors(child, id);
    if (chain.length) return [root, ...chain];
  }
  return [];
}
/** Use the manuscript's printed numbers when naming a selection outside its chapter. */
export function scopeNumber(
  root: MindNode,
  headings: ReadonlyMap<string, NumberedTitle>,
  id: string,
  scheme: Numbering,
) {
  const heading = headings.get(id);
  const prefix = heading?.prefix.trim() ?? '';
  if (!heading || !prefix || scheme !== 'official' || heading.depth < 2) return prefix;
  return (
    ancestors(root, id)
      .slice(1, -1)
      .map((n) => headings.get(n.id)?.prefix.trim() || n.title)
      .join('') + prefix
  );
}
/** View-only projection: focusing and searching never change the saved document. */
export function projectTree(
  root: MindNode,
  chapterId: string | undefined,
  folds: ReadonlyMap<string, boolean>,
  review?: ReadonlyMap<string, { kind: string }>,
  overview?: ReadonlySet<string>,
): MindNode {
  if (!chapterId && !folds.size && !overview?.size) return root;
  function changed(node: MindNode): boolean {
    const mark = review?.get(node.id);
    return (!!mark && mark.kind !== 'renumber') || node.children.some(changed);
  }
  function walk(node: MindNode, depth: number, focused: boolean): MindNode {
    const reviewed = depth === 1 && !!review && changed(node);
    const current = focused || node.id === chapterId || reviewed;
    const collapsed =
      depth === 1 && chapterId && !current
        ? true
        : (folds.get(node.id) ?? ((!reviewed && overview?.has(node.id)) || node.collapsed));
    const children = node.children.map((child) => walk(child, depth + 1, current));
    return !!collapsed === node.collapsed &&
      children.every((child, i) => child === node.children[i])
      ? node
      : { ...node, collapsed: !!collapsed, children };
  }
  return walk(root, 0, false);
}
export interface Bounds {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** No movement for a visible node; otherwise pan only the overflowing edge into view. */
export function panIntoView(
  viewport: Bounds,
  node: Bounds,
  margin: number = styleTokens.space.medium,
) {
  function axis(start: number, span: number, target: number, extent: number) {
    if (target < start + margin) return Math.max(0, target - margin);
    if (target + extent > start + span - margin)
      return Math.max(
        0,
        extent > span - margin * 2 ? target - margin : target + extent - span + margin,
      );
    return start;
  }
  return {
    left: axis(viewport.left, viewport.width, node.left, node.width),
    top: axis(viewport.top, viewport.height, node.top, node.height),
  };
}
export function searchTree(root: MindNode, query: string) {
  const text = query.trim().toLocaleLowerCase();
  return text
    ? flatten(root).filter(({ node }) =>
        `${node.title}\n${node.body ?? ''}`.toLocaleLowerCase().includes(text),
      )
    : [];
}
