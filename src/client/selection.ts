import { isReferenceQuote, type ResolvedQuote } from '../quotes.ts';
import type { ScopeItem } from '../selection-scope.ts';
export type SelectionItem = ScopeItem;
export type SelectionSource =
  | 'action'
  | 'click'
  | 'keyboard'
  | 'range'
  | 'box'
  | 'clear'
  | 'history'
  | 'native-card'
  | 'send'
  | 'document';
export const addressKey = (item: SelectionItem) =>
  JSON.stringify([item.nodeId, item.paragraph, item.reviewBatch]);
export function itemKey(item: SelectionItem | ResolvedQuote) {
  const readOnly = 'code' in item ? isReferenceQuote(item) : !!item.readOnly;
  return JSON.stringify([
    addressKey(item),
    item.scopeKind ?? (item.paragraph ? 'paragraph' : 'node'),
    'field' in item ? (item.field ?? 'body') : 'body',
    item.anchors?.toSorted(),
    item.version,
    item.scopeKind ? readOnly : undefined,
  ]);
}
export const nodeItems = (ids: string[]): SelectionItem[] => ids.map((nodeId) => ({ nodeId }));

export function uniqueItems(items: SelectionItem[]) {
  return [...new Map(items.map((item) => [itemKey(item), item])).values()];
}

export function clickSelection(
  current: SelectionItem[],
  item: SelectionItem,
  anchor: SelectionItem | undefined,
  order: SelectionItem[],
  toggle: boolean,
  range: boolean,
) {
  const key = addressKey(item);
  if (range) {
    const keys = order.map(addressKey);
    if (!anchor) return [item];
    const hasParagraphs = order.some((entry) => entry.paragraph !== undefined);
    const start = !hasParagraphs && anchor.paragraph ? { nodeId: anchor.nodeId } : anchor;
    const a = keys.indexOf(addressKey(start));
    const b = keys.indexOf(key);
    if (a < 0 || b < 0) return [item];
    const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
    // Passing a section heading in a body range must not grant the rest of that section.
    if (hasParagraphs && (anchor.paragraph || item.paragraph))
      return range.filter(
        (entry) =>
          entry.paragraph || addressKey(entry) === addressKey(anchor) || addressKey(entry) === key,
      );
    return range;
  }
  const contains = current.some((entry) => addressKey(entry) === key);
  if (contains) return current.filter((entry) => addressKey(entry) !== key);
  return toggle ? [...current, item] : [item];
}
