import { naturalParagraphs } from '../paragraphs.ts';
import { isReferenceQuote, type ResolvedQuote } from '../quotes.ts';
import { reviewKey, type RevisionPin } from '../suggestions.ts';
import type { EditorController } from './hooks/useEditor.ts';
import { itemKey, type SelectionItem } from './selection.ts';

export function quoteItem(quote: ResolvedQuote): SelectionItem {
  const { nodeId, paragraph, reviewBatch, scopeKind, version, anchors, memberIds } = quote;
  return {
    nodeId,
    paragraph,
    reviewBatch,
    ...(scopeKind && { scopeKind, version, anchors, memberIds }),
    ...(isReferenceQuote(quote) && { readOnly: true }),
  };
}

export function reviewPin(c: EditorController, item: SelectionItem): RevisionPin | undefined {
  if (!item.reviewBatch) return;
  const key = reviewKey(item.reviewBatch, item.nodeId);
  const review = c.review.byKey.get(key);
  if (!review) return;
  const draft = c.reviewDrafts.find((d) => d.batchId === item.reviewBatch && d.id === item.nodeId);
  return {
    id: item.nodeId,
    batchId: item.reviewBatch,
    digest: review.entry.digest,
    draftStamp: draft?.stamp,
  };
}

interface PreviousTarget {
  item: SelectionItem;
  previousCode: string;
  body?: string;
  pin?: RevisionPin;
}

/** Keep the old code for comparison only. The signer receives the current address and version. */
export function previousTargets(c: EditorController, grants: ResolvedQuote[]) {
  if (!grants.length) return [];
  const targets = new Map<string, PreviousTarget>();
  const nodes = new Map(c.rows.map(({ node }) => [node.id, node]));
  for (const grant of grants) {
    const item = quoteItem(grant);
    const node = nodes.get(item.nodeId);
    if (!node || grant.stale) continue;
    const pin = grant.reviewPin;
    if (item.reviewBatch && !pin) continue;
    const key = itemKey(item);
    // Older drafts may have both modes at one address. Preserve the narrower one.
    if (!targets.get(key)?.item.readOnly)
      targets.set(key, {
        item,
        previousCode: grant.code,
        body: item.paragraph ? node.body : undefined,
        pin,
      });
  }
  return [...targets.values()];
}

function currentOrdinal(before: string, after: string, ordinal: number) {
  if (before === after) return ordinal;
  const old = naturalParagraphs(before);
  const now = naturalParagraphs(after);
  const original = old[ordinal - 1]?.text;
  if (original === undefined) return;
  const current = now[ordinal - 1]?.text;
  const matches = now.filter((p) => p.text === original);
  if (old.length === now.length) {
    if (original === current) return ordinal;
    // An in-place edit keeps the ordinal. A neighbor moving into it does not.
    if (!matches.length && old.every((p, i) => i === ordinal - 1 || p.text === now[i].text))
      return ordinal;
  }
  if (matches.length === 1 && old.filter((p) => p.text === original).length === 1)
    return matches[0].ordinal;
  if (matches.length || old.length <= now.length) return 'changed';
}

export function remainingTargets(c: EditorController, previous: PreviousTarget[]) {
  const nodes = new Map(c.rows.map(({ node }) => [node.id, node]));
  const items: SelectionItem[] = [];
  let missing = 0,
    changed = 0;
  for (const { item, body, pin, previousCode } of previous) {
    const node = nodes.get(item.nodeId);
    const currentPin = reviewPin(c, item);
    const paragraph =
      node && body !== undefined && item.paragraph
        ? currentOrdinal(body, node.body, item.paragraph)
        : undefined;
    if (!node || (item.paragraph && !paragraph) || (pin && !currentPin)) missing++;
    else if (
      (item.memberIds &&
        JSON.stringify(item.memberIds) !==
          JSON.stringify(c.scopeModel.nodes({ ...item, memberIds: undefined }).map((n) => n.id))) ||
      paragraph === 'changed' ||
      (pin && (pin.digest !== currentPin?.digest || pin.draftStamp !== currentPin?.draftStamp))
    )
      changed++;
    else
      items.push({
        ...item,
        version: c.snapshot?.token,
        paragraph,
        renewal: { previousCode, pin },
      });
  }
  return { items, missing, changed };
}
