import { applyPatch, treePatch, validatePatch, type TreePatch } from './history.ts';
import {
  checkParagraphChange,
  naturalParagraphs,
  paragraphSelection,
  replaceParagraphs,
} from './paragraphs.ts';
import { z } from 'zod';
import {
  find,
  flatten,
  MindError,
  nodeInputSchema,
  toInput,
  type MindNode,
  type NodeInput,
  type Operation,
  type Scope,
} from './model.ts';

const addition = z.object({ node: nodeInputSchema, beforeId: z.string().optional() });
// A swap has two equally valid tree diffs. Keep the named operation's subject
// in the review receipt so the preview can show the author's actual move.
const structureEffect = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('move'), id: z.string() }),
  z.object({ kind: z.literal('split'), id: z.string() }),
  z.object({ kind: z.literal('merge'), id: z.string(), targetId: z.string() }),
]);
export type StructureEffect = z.infer<typeof structureEffect>;
export function structureEffects(ops: Operation[], intent?: 'split' | 'merge') {
  const updated = new Set(ops.flatMap((op) => (op.type === 'update' ? [op.id] : [])));
  const parents = new Set(ops.flatMap((op) => (op.type === 'add' ? [op.parentId] : [])));
  const effects: StructureEffect[] = [];
  for (const op of ops) {
    if (op.type === 'move') effects.push({ kind: 'move', id: op.id });
    if (op.type === 'add' && intent === 'split' && (parents.size === 1 || updated.has(op.parentId)))
      effects.push({ kind: 'split', id: op.parentId });
    if (op.type === 'merge')
      for (const id of op.ids)
        if (id !== op.targetId) effects.push({ kind: 'merge', id, targetId: op.targetId });
    if (intent === 'merge' && op.type === 'delete' && updated.size === 1)
      effects.push({ kind: 'merge', id: op.id, targetId: [...updated][0] });
  }
  return effects;
}
export const suggestionSchema = z.discriminatedUnion('field', [
  z.object({
    id: z.string(),
    title: z.string(),
    field: z.enum(['title', 'body', 'note']),
    version: z.number().int().positive().optional(),
    paragraphs: z.array(z.number().int().positive()).min(1).optional(),
    before: z.string(),
    after: z.string(),
  }),
  z.object({
    id: z.string(),
    title: z.string(),
    field: z.literal('structure'),
    locations: z
      .array(
        z.object({
          id: z.string(),
          parentId: z.string().nullable(),
          children: z.array(z.string()).optional(),
        }),
      )
      .max(3000),
    version: z.number().int().positive().optional(),
    patch: z.custom<TreePatch>((value) => {
      try {
        validatePatch(value as TreePatch);
        return (value as TreePatch).changes.length > 0;
      } catch {
        return false;
      }
    }),
    effects: z.array(structureEffect).max(9000).optional(),
  }),
  z.object({
    id: z.string(),
    title: z.string(),
    field: z.literal('children'),
    version: z.number().int().positive().optional(),
    expansion: z.enum(['one', 'articles', 'unlimited']).optional(),
    originalIds: z.array(z.string()),
    additions: z.array(addition).min(1),
  }),
]);
function uniqueIds(items: { id: string }[]) {
  return new Set(items.map((item) => item.id)).size === items.length;
}
export const batchesSchema = z
  .array(
    z.object({
      id: z.string(),
      time: z.string(),
      entries: z.array(suggestionSchema).min(1).max(3000).refine(uniqueIds, '建议条目 ID 重复'),
      progress: z
        .object({
          suggested: z.number().int().nonnegative(),
          unchanged: z.number().int().nonnegative(),
        })
        .optional(),
    }),
  )
  .refine(uniqueIds, '建议批次 ID 重复');
export type SuggestionBatch = z.infer<typeof batchesSchema>[number];
export type Suggestion = SuggestionBatch['entries'][number];
export type ReviewedSuggestion = Suggestion & { digest: string };
export type ReviewedBatch = Omit<SuggestionBatch, 'entries'> & { entries: ReviewedSuggestion[] };
export type ReviewReceipt = Pick<ReviewedSuggestion, 'id' | 'digest'>;
export const editsSchema = z.union([
  z.string().max(200000),
  z.array(nodeInputSchema).min(1).max(1000),
]);
export type SuggestionEdit = z.infer<typeof editsSchema>;
export const reviewDraftSchema = z.object({
  batchId: z.string(),
  id: z.string(),
  digest: z.string(),
  stamp: z.string(),
  value: editsSchema.optional(),
});
export type ReviewDraft = z.infer<typeof reviewDraftSchema>;
export type RevisionPin = ReviewReceipt & { batchId: string; draftStamp?: string };
export interface RevisionTarget extends RevisionPin {
  entry: ReviewedSuggestion;
  edit?: SuggestionEdit;
}
export const reviewKey = (batchId: string, id: string) => JSON.stringify([batchId, id]);

export type ReviewProgress = NonNullable<SuggestionBatch['progress']>;
export const bulkTargetSchema = reviewDraftSchema
  .pick({ batchId: true, id: true, digest: true })
  .extend({
    skip: z.enum(['conflict', 'hand', 'revising']).optional(),
  });
export type BulkTarget = z.infer<typeof bulkTargetSchema>;
export type SkipReason = NonNullable<BulkTarget['skip']>;
export type BulkResult = { handled: number; skipped: Record<SkipReason, number> };
export function reviewProgressText(template: string, progress: ReviewProgress) {
  return template
    .replace('{checked}', String(progress.suggested + progress.unchanged))
    .replace('{suggested}', String(progress.suggested))
    .replace('{unchanged}', String(progress.unchanged));
}

export function inspectStructure(
  entry: Extract<Suggestion, { field: 'structure' }>,
  current?: MindNode,
  root?: MindNode,
) {
  if (!current || !root) return { reason: 'missingNode' as const };
  try {
    return { adoptedRoot: applyStructure(root, entry) };
  } catch {
    return { reason: 'changedChildren' as const };
  }
}

export function conflictReason(entry: Suggestion, current?: MindNode, root?: MindNode) {
  if (entry.field === 'structure') return inspectStructure(entry, current, root).reason;
  if (entry.field === 'body' && entry.paragraphs) {
    try {
      checkParagraphChange(entry.before, entry.after, entry.paragraphs);
    } catch {
      return 'invalidReviewRange';
    }
    if (current && entry.before !== current.body) {
      const count = naturalParagraphs(current.body).length;
      if (entry.paragraphs.some((n) => n > count)) return 'missingReviewParagraph';
    }
  }
  if (!current) return 'missingNode';
  if (entry.field === 'children') {
    return current.children.length !== entry.originalIds.length ||
      current.children.some((n, i) => n.id !== entry.originalIds[i]) ||
      entry.additions.some((a) => a.beforeId && !entry.originalIds.includes(a.beforeId))
      ? 'changedChildren'
      : undefined;
  }
  return (current[entry.field] ?? '') !== entry.before ? 'changedField' : undefined;
}

export function applyStructure(root: MindNode, entry: Extract<Suggestion, { field: 'structure' }>) {
  const rows = new Map(flatten(root).map((r) => [r.node.id, r]));
  for (const { id, parentId, children } of entry.locations) {
    const row = rows.get(id);
    if (
      !row ||
      (row.parent?.id ?? null) !== parentId ||
      (children &&
        (children.length !== row.node.children.length ||
          children.some((id, i) => id !== row.node.children[i].id)))
    )
      throw new MindError(
        'CONFLICT',
        '生成建议后，引用范围或下级结构已经改变。请重新核对整组结构。',
      );
  }
  return applyPatch(root, entry.patch, true);
}

export function structureOverlaps(a: Suggestion, b: Suggestion) {
  if (a.field !== 'structure' && b.field !== 'structure') return false;
  const affected = (e: Suggestion) => {
    if (e.field !== 'structure') return [e.id];
    const ids = new Set<string>();
    for (const { id, before, after } of e.patch.changes) {
      ids.add(id);
      if (!before || !after) continue;
      const oldPositions = new Map(before.children.map((child, index) => [child, index]));
      after.children.forEach((child, index) => {
        if (oldPositions.get(child) !== index) ids.add(child);
      });
    }
    return [...ids];
  };
  const ids = new Set(affected(a));
  return affected(b).some((id) => ids.has(id));
}

export interface Adoption {
  batchId: string;
  ids: string[];
}

/** A bulk decision only includes the versions the author saw. Each skipped item counts once. */
export function planBulkReview(
  root: MindNode,
  batches: SuggestionBatch[],
  targets: BulkTarget[],
  drafts: ReviewDraft[],
  revising: RevisionPin[],
  digestOf: (entry: Suggestion) => string,
) {
  const nodes = new Map(flatten(root).map(({ node }) => [node.id, node]));
  const available = new Map<string, Suggestion>();
  const fields = new Map<string, Suggestion[]>();
  for (const batch of batches)
    for (const entry of batch.entries) {
      available.set(reviewKey(batch.id, entry.id), entry);
      const field = reviewKey(entry.id, entry.field);
      const variants = fields.get(field) ?? [];
      variants.push(entry);
      fields.set(field, variants);
    }
  const hand = new Set(
    drafts.filter((d) => d.value !== undefined).map((d) => reviewKey(d.batchId, d.id)),
  );
  const active = new Set(revising.map((pin) => reviewKey(pin.batchId, pin.id)));
  const skipped = { conflict: 0, hand: 0, revising: 0 };
  const accepted = new Map<string, Suggestion[]>();
  const structures = [...available.values()].filter((e) => e.field === 'structure');
  const seen = new Set<string>();
  const exclusions = new Map<string, SkipReason>();
  for (const target of targets) {
    const key = reviewKey(target.batchId, target.id);
    if (seen.has(key)) throw new MindError('SUGGESTION', '待审名单中有重复项，请刷新后重试。');
    seen.add(key);
    const entry = available.get(key);
    let reason: SkipReason | undefined;
    if (active.has(key) || target.skip === 'revising') reason = 'revising';
    else if (hand.has(key) || target.skip === 'hand') reason = 'hand';
    else if (
      !entry ||
      target.skip ||
      digestOf(entry) !== target.digest ||
      conflictReason(entry, nodes.get(entry.id), root) ||
      (entry.field === 'structure' ? [...available.values()] : structures).some(
        (other) => other !== entry && structureOverlaps(entry, other),
      ) ||
      fields
        .get(reviewKey(entry.id, entry.field))!
        .some(
          (other) =>
            other !== entry &&
            (entry.field !== 'body' ||
              other.field !== 'body' ||
              !entry.paragraphs ||
              !other.paragraphs ||
              other.paragraphs.some((n) => entry.paragraphs!.includes(n))),
        )
    )
      reason = 'conflict';
    if (reason) {
      skipped[reason]++;
      exclusions.set(key, reason);
    } else if (entry) {
      const entries = accepted.get(target.batchId) ?? [];
      entries.push(entry);
      accepted.set(target.batchId, entries);
    }
  }
  return { accepted, skipped, exclusions };
}

export function suggestedEntries(
  scope: Scope,
  original: MindNode,
  preview: MindNode,
  effects?: StructureEffect[],
): Suggestion[] {
  if (scope.structureIds && !scope.revisions)
    return rangeEntries(scope, original, preview, effects);
  const before = new Map(flatten(original).map(({ node }) => [node.id, node]));
  const after = new Map(flatten(preview).map(({ node }) => [node.id, node]));
  const entries: Suggestion[] = [];
  for (const id of scope.ids) {
    const node = before.get(id)!,
      next = after.get(id)!;
    if (scope.mode === 'expand') {
      const originalIds = node.children.map((n) => n.id);
      const additions = next.children.flatMap((child, i) => {
        if (before.has(child.id)) return [];
        const beforeId = next.children.slice(i + 1).find((n) => before.has(n.id))?.id;
        return [{ node: toInput(child), ...(beforeId !== undefined && { beforeId }) }];
      });
      if (additions.length)
        entries.push({
          id,
          title: node.title,
          field: 'children',
          ...(scope.expansion && scope.expansion !== 'one' && { expansion: scope.expansion }),
          originalIds,
          additions,
        });
    } else {
      const field = scope.mode === 'polish' ? 'body' : scope.mode;
      const paragraphs = scope.paragraphs?.filter((p) => p.nodeId === id).map((p) => p.ordinal);
      if (paragraphs?.length) checkParagraphChange(node.body, next.body, paragraphs);
      if (node[field] !== next[field])
        entries.push({
          id,
          title: node.title,
          field,
          ...(paragraphs?.length ? { paragraphs } : {}),
          before: node[field] ?? '',
          after: next[field] ?? '',
        });
    }
  }
  return entries;
}
/** A structural change and its companion text edits travel as one receipt, including its preview IDs. */
function rangeEntries(
  scope: Scope,
  original: MindNode,
  preview: MindNode,
  effects?: StructureEffect[],
): Suggestion[] {
  const patch = treePatch(original, preview);
  if (!patch.changes.length) return [];
  const fields = ['title', 'body', 'note'] as const;
  const entries: Suggestion[] = [];
  for (const { id, before, after } of patch.changes) {
    if (!before || !after || JSON.stringify(before.children) !== JSON.stringify(after.children))
      break;
    const changed = fields.filter((key) => before[key] !== after[key]);
    if (changed.length !== 1) break;
    const field = changed[0];
    const paragraphs =
      field === 'body'
        ? scope.paragraphs?.filter((p) => p.nodeId === id).map((p) => p.ordinal)
        : undefined;
    entries.push({
      id,
      title: before.title,
      field,
      before: before[field] ?? '',
      after: after[field] ?? '',
      ...(paragraphs?.length && { paragraphs }),
    });
  }
  if (entries.length === patch.changes.length) return entries;
  const changed = new Set(patch.changes.filter((c) => c.before).map((c) => c.id));
  const rows = flatten(original);
  const rowById = new Map(rows.map((r) => [r.node.id, r]));
  const parentOf = (id: string) => rowById.get(id)?.parent?.id;
  const first = rows.find(({ node }) => changed.has(node.id))!;
  let anchorPath = first.path.split('/');
  for (const row of rows) {
    if (!changed.has(row.node.id)) continue;
    const parts = row.path.split('/');
    let i = 0;
    while (i < anchorPath.length && anchorPath[i] === parts[i]) i++;
    anchorPath = anchorPath.slice(0, i);
  }
  const anchor = rows.find(({ path }) => path === anchorPath.join('/'))!.node;
  const granted = new Set(scope.structureIds);
  const tracked = new Set<string>();
  for (const id of new Set([...granted, ...changed])) {
    let cursor: string | undefined = id;
    while (cursor && !tracked.has(cursor)) {
      tracked.add(cursor);
      cursor = parentOf(cursor);
    }
  }
  const locations = rows
    .filter(({ node }) => tracked.has(node.id))
    .map(({ node, parent }) => ({
      id: node.id,
      parentId: parent?.id ?? null,
      ...(granted.has(node.id) && { children: node.children.map((c) => c.id) }),
    }));
  return [
    {
      id: anchor.id,
      title: anchor.title,
      field: 'structure',
      locations,
      patch,
      ...(effects?.length && { effects }),
    },
  ];
}

export function mergeBatches(queues: SuggestionBatch[][]) {
  const merged = new Map<string, SuggestionBatch>();
  const conflicts = new Set<string>();
  for (const batches of queues) {
    for (const batch of batches) {
      const existing = merged.get(batch.id);
      if (!existing) {
        merged.set(batch.id, batch);
        continue;
      }
      const unique = new Map(existing.entries.map((e) => [e.id, e]));
      for (const entry of batch.entries) {
        const prior = unique.get(entry.id);
        if (prior && JSON.stringify(prior) !== JSON.stringify(entry)) conflicts.add(batch.id);
        else unique.set(entry.id, entry);
      }
      merged.set(batch.id, { ...existing, entries: [...unique.values()] });
    }
  }
  for (const id of conflicts) merged.delete(id);
  return { batches: [...merged.values()], conflicts };
}

export function pendingBatches(batches: SuggestionBatch[], done?: Adoption, others?: Adoption[]) {
  if (others?.length)
    batches = others.reduce((left, receipt) => pendingBatches(left, receipt), batches);
  if (!done) return batches;
  const batch = batches.find((b) => b.id === done.batchId);
  if (!batch) return batches;
  const ids = new Set(done.ids);
  const entries = batch.entries.filter((entry) => !ids.has(entry.id));
  if (entries.length === batch.entries.length) return batches;
  return entries.length
    ? batches.map((b) => (b === batch ? { ...b, entries } : b))
    : batches.filter((b) => b !== batch);
}
export function proposalValue(entry: Suggestion, edit?: SuggestionEdit): SuggestionEdit {
  if (entry.field === 'structure') throw new MindError('SUGGESTION', '请整组采用或放弃结构建议');
  if (entry.field === 'body' && entry.paragraphs)
    return edit ?? paragraphSelection(entry.after, entry.paragraphs);
  return edit ?? (entry.field === 'children' ? entry.additions.map((a) => a.node) : entry.after);
}
export function adoptionOperations(
  root: MindNode,
  entries: Suggestion[],
  edit?: SuggestionEdit,
): Operation[] {
  if (edit !== undefined && entries.length !== 1)
    throw new MindError('SUGGESTION', '请逐条修改建议');
  const conflict = () =>
    new MindError('CONFLICT', '生成建议后，该处原文已有修改。请保留现稿并重新生成建议。');
  const bodies = new Map<string, string>();
  return entries.flatMap<Operation>((e) => {
    if (e.field === 'structure') throw new MindError('SUGGESTION', '请整组处理结构建议');
    const current = find(root, e.id);
    const value = proposalValue(e, edit);
    if (e.field !== 'children') {
      if ((current[e.field] ?? '') !== e.before) throw conflict();
      if (typeof value !== 'string') throw new MindError('SUGGESTION', '请输入建议文字');
      if (e.field === 'body' && e.paragraphs) {
        checkParagraphChange(e.before, e.after, e.paragraphs);
        const body = replaceParagraphs(bodies.get(e.id) ?? current.body, e.paragraphs, value);
        bodies.set(e.id, body);
        return [{ type: 'update', id: e.id, body }];
      }
      return [{ type: 'update', id: e.id, [e.field]: value }];
    }
    const ids = current.children.map((n) => n.id);
    if (JSON.stringify(ids) !== JSON.stringify(e.originalIds)) throw conflict();
    if (!Array.isArray(value) || value.length !== e.additions.length)
      throw new MindError('SUGGESTION', '请逐项核对新增结构');
    return e.additions.map(({ beforeId }, i) => {
      const index = beforeId ? ids.indexOf(beforeId) : ids.length;
      if (index < 0) throw conflict();
      ids.splice(index, 0, '');
      return { type: 'add', parentId: e.id, index, nodes: [value[i]] };
    });
  });
}
export function outlineText(nodes: NodeInput[], depth = 0): string {
  return nodes
    .map((node) =>
      [
        `${'　'.repeat(depth)}${node.title}`,
        node.body,
        node.note && `（${node.note}）`,
        outlineText(node.children ?? [], depth + 1),
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n');
}
