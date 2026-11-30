import { StructureHistory, type StructureHistoryFile } from './structure-history.ts';
import { z } from 'zod';
import {
  changedDraft,
  processedSuggestion,
  overlapError,
  revisionBase,
  scopeMatches,
  updatedSuggestion,
  verifyOriginal,
} from './continuation.ts';
import { checkParagraphChange, naturalParagraphs, paragraphSelection } from './paragraphs.ts';
import { planPaste, type PasteCommand, type PasteTarget, type PasteReceipt } from './paste-tree.ts';
import type { ProfileFields, DocumentType, Numbering } from './document-profile.ts';
import { profileFor } from './document-profile.ts';
import { numberedTitles, readMarker } from './numbering.ts';
import { analyzeImportNumbering, type ImportParagraphEvidence } from './import-numbering.ts';
import { ProgressiveGeneration } from './progressive.ts';
import { importNumberingSchema, type ImportNumbering, type ImportReport } from './metadata.ts';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  applyPatch,
  treePatch,
  compactHistory,
  trimHistory,
  foldLabel,
  foldHistory,
} from './history.ts';
import {
  adoptionOperations,
  applyStructure,
  structureEffects,
  type StructureEffect,
  structureOverlaps,
  planBulkReview,
  type BulkTarget,
  type ReviewProgress,
  batchesSchema,
  mergeBatches,
  reviewDraftSchema,
  reviewKey,
  suggestionSchema,
  type ReviewDraft,
  type RevisionPin,
  type RevisionTarget,
  type Suggestion,
  pendingBatches,
  suggestedEntries,
  type ReviewReceipt,
  type ReviewedBatch,
  type SuggestionBatch,
  type SuggestionEdit,
} from './suggestions.ts';
import {
  applyOperations,
  checkScope,
  foldUpdate,
  flatten,
  selectedRoots,
  find,
  MindError,
  newDocument,
  parseDocument,
  type BackupCopy,
  type BackupReceipt,
  type DeletionReceipt,
  type History,
  type MindDocument,
  type MindNode,
  validateRoot,
  type NodeInput,
  type Operation,
  type Scope,
} from './model.ts';

const renumberStepId = 'original-renumber';
const isRenumberStep = (h: History) => h.id === renumberStepId && h.patch?.changes.length === 0;

export type Commit = (text: string, check?: () => void, signal?: AbortSignal) => Promise<void>;
export type ReviewFileKind =
  | 'review-state'
  | 'withheld'
  | 'deferred'
  | 'paragraph-suggestions'
  | 'paragraph-deferred'
  | 'structure-suggestions'
  | 'structure-deferred'
  | StructureHistoryFile;
export interface BackupDisk {
  workspacePath?(key: string, sessionId: string): Promise<string>;
  identity?(name: string, sessionId: string): Promise<string | undefined>;
  fileKey(key: string, sessionId: string, documentId: string): Promise<string>;
  read(name: string, sessionId: string): Promise<string | undefined>;
  write(name: string, text: string, previous: string | undefined, sessionId: string): Promise<void>;
}
export interface Disk {
  backups?: BackupDisk;
  prepare?(key: string, previous: string | undefined, sessionId: string): Promise<Commit>;
  read(key: string): Promise<string | undefined>;
  reviewKey?(
    key: string,
    sessionId: string,
    documentId: string,
    kind: ReviewFileKind,
  ): Promise<string>;
  suggestionKeys?(key: string, sessionId: string, documentId: string): Promise<string[]>;
  version?(key: string): Promise<string | undefined>;
  write(key: string, text: string, previous: string | undefined, sessionId?: string): Promise<void>;
}
export interface Version {
  revision: number;
  token: string;
}
export interface KnownReviews {
  knownSuggestions?: string;
  knownDrafts?: string;
}
export interface Snapshot extends Version {
  document: MindDocument;
  text: string;
  structureRedo?: boolean;
}
export function token(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex');
}
export interface IntegrityAlert {
  id: string;
  kind: 'restored' | 'failed' | 'staging' | 'external';
  message: string;
  /** Original turn for the receipt if the user retries a failed publication. */
  turn?: number;
}
interface SuggestionFile {
  documentId: string;
  path: string;
  text?: string;
  stored: SuggestionBatch[];
  batches: SuggestionBatch[];
  corrupt?: boolean;
  retiredTargets?: Set<string>;
}
function omitTargets(batches: SuggestionBatch[], ids: Set<string>) {
  return batches.flatMap((batch) => {
    const entries = batch.entries.filter((entry) => !ids.has(entry.id));
    return entries.length ? [{ ...batch, entries }] : [];
  });
}
interface Protection {
  scope: Scope;
  snapshot: Snapshot;
  controller: AbortController;
  unlocked: AbortController;
  journal?: string;
  publishedAt?: string;
  finishing?: boolean;
  batch?: SuggestionBatch;
  publication?: { status: 'staged' } | { status: 'failed'; error: unknown };
  addedRequests?: Set<string>;
  effects?: Map<string, StructureEffect>;
  unchanged?: Set<string>;
  progress?: { stamp: string; batch: ReviewedBatch; unchanged: string[] };
  revised?: Map<string, Suggestion>;
  replaced?: Map<string, { old: Suggestion; version: number; hash: string }>;
}
// Archived readers reserialize entries without optional fields. Bind each reserved version
// to its actual queue contents on either side of the conditional sidecar replacement.
const edition = z.object({
  version: z.number().int().nonnegative(),
  hash: z.string(),
  expansion: z.enum(['one', 'articles', 'unlimited']).optional(),
});
const reviewMetadata = z.object({
  drafts: z.array(reviewDraftSchema),
  editions: z.record(z.string(), z.array(edition).max(2)),
});
type MutationResult = boolean | void | typeof foldChange | (() => Promise<void>);
type Editions = z.infer<typeof reviewMetadata>['editions'];
function editionOf(entry: Suggestion) {
  const { version = 0, ...fields } = entry;
  const expansion = fields.field === 'children' ? fields.expansion : undefined;
  if (fields.field === 'children') delete fields.expansion;
  return { version, hash: token(JSON.stringify(fields)), expansion };
}
export interface ToolWriteReceipt {
  scope: Scope;
  before: string;
  after: string;
  version: string;
}
const foldChange = Symbol('fold change');

/** Check the resulting tree, including a later update in the same submitted batch. */
function checkSplit(
  original: MindNode,
  preview: MindNode,
  operations: Operation[],
  explicit: boolean,
) {
  const parents = new Set(operations.flatMap((op) => (op.type === 'add' ? [op.parentId] : [])));
  if (explicit && !parents.size)
    throw new MindError('SUGGESTION', '拆分须同时提交原节正文与新下级。');
  const normalize = (text: string) => text.replace(/\s+/gu, '');
  const splitParents = new Set(
    operations.flatMap((op) =>
      op.type === 'update' && op.body !== undefined && parents.has(op.id) ? [op.id] : [],
    ),
  );
  if (explicit && parents.size > 1 && !splitParents.size)
    throw new MindError('SUGGESTION', '拆分须同时提交原节正文与新下级。');
  for (const id of parents) {
    const split = explicit && (parents.size === 1 || splitParents.has(id));
    const source = find(original, id);
    const next = flatten(preview).find((r) => r.node.id === id)?.node;
    if (!next) {
      if (split) throw new MindError('SUGGESTION', '拆分须保留原节。');
      continue;
    }
    const originalChildren = new Set(source.children.map((child) => child.id));
    const children = next.children
      .filter((child) => !originalChildren.has(child.id))
      .flatMap((child) => flatten(child).map(({ node }) => node));
    const bodies = children.map((child) => normalize(child.body)).filter(Boolean);
    const body = normalize(source.body);
    const retained = normalize(next.body);
    // An unlabelled add that copies the whole parent (also across several children)
    // is unambiguous. Ordinary additions with independent material remain unchanged.
    const duplicated =
      !!body && retained.includes(body) && (bodies.includes(body) || bodies.join('') === body);
    if (
      duplicated ||
      (split &&
        body &&
        (!bodies.length ||
          retained === body ||
          (retained && bodies.some((b) => b.includes(retained) || retained.includes(b)))))
    )
      throw new MindError(
        'SUGGESTION',
        '拆分后原节只留标题或一句概括，请将原正文分入新下级，避免重复。',
      );
    if (!split || !body) continue;
    const remaining = new Map<string, number>();
    for (const { text } of naturalParagraphs(source.body)) {
      const paragraph = text.trim();
      remaining.set(paragraph, (remaining.get(paragraph) ?? 0) + 1);
    }
    let verbatim = true;
    for (const child of children) {
      for (const { text } of naturalParagraphs(child.body)) {
        const paragraph = text.trim();
        const left = remaining.get(paragraph);
        if (left === undefined) verbatim = false;
        else if (left === 0)
          throw new MindError('SUGGESTION', '新下级重复收录了同一原段，请核对拆分。');
        else remaining.set(paragraph, left - 1);
      }
    }
    // Missing passages are unambiguous only when every child passage was copied verbatim.
    if (verbatim && [...remaining.values()].some((count) => count > 0))
      throw new MindError('SUGGESTION', '新下级遗漏了原正文段落，请核对拆分。');
  }
}

// Keep legacy single-field batches editable on old hosts. Operations requiring the
// range grant use their own queue, whose receipts also support byte-exact undo.
function usesRangeQueue(scope: Scope, entries: Suggestion[]) {
  if (!scope.structureIds || scope.revisions) return false;
  const oldField = { polish: 'body', expand: 'children', title: 'title', note: 'note' }[scope.mode];
  return entries.some((entry) => entry.field !== oldField);
}

export class DocumentStore {
  prepareFoldQuotes?: (key: string, before: string, after: string) => Promise<void>;
  readonly scopes = new Map<string, Scope>();
  readonly alerts = new Map<string, IntegrityAlert>();
  onIntegrityAlert?: (sessionId: string, alert: IntegrityAlert) => void;
  private protections = new Map<string, Protection>();
  private previews = new Map<string, MindNode>();
  private queues = new Map<string, Promise<unknown>>();
  private cache = new Map<string, { version?: string; snapshot: Snapshot }>();
  private verifiedCopies = new Map<string, string>();
  constructor(private disk: Disk) {}
  async serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const prior = this.queues.get(key) ?? Promise.resolve();
    const pending = prior.catch(() => {}).then(work);
    this.queues.set(key, pending);
    try {
      return await pending;
    } finally {
      if (this.queues.get(key) === pending) this.queues.delete(key);
    }
  }
  private prepare(key: string, previous: string | undefined, sessionId: string): Promise<Commit> {
    if (this.disk.prepare) return this.disk.prepare(key, previous, sessionId);
    return Promise.resolve(async (text, check) => {
      check?.();
      await this.disk.write(key, text, previous, sessionId);
    });
  }
  private copyName(copy: BackupCopy) {
    return `0.7.3-${copy.fileKey}-${copy.sha256}.json`;
  }
  private async hasCopy(copy: BackupCopy, sessionId: string) {
    const disk = this.disk.backups!,
      name = this.copyName(copy);
    let identity = await disk.identity?.(name, sessionId);
    if (identity && this.verifiedCopies.get(identity) === copy.sha256) return true;
    for (let attempt = 0; attempt < 3; attempt++) {
      const raw = await disk.read(name, sessionId);
      if (raw === undefined) return false;
      if (disk.identity) {
        const after = await disk.identity(name, sessionId);
        if (!after || after !== identity) {
          identity = after;
          continue;
        }
      }
      if (token(raw) !== copy.sha256) throw new MindError('BACKUP', '备份校验失败，原件未覆盖');
      if (identity) {
        this.verifiedCopies.set(identity, copy.sha256);
        if (this.verifiedCopies.size > 100)
          this.verifiedCopies.delete(this.verifiedCopies.keys().next().value!);
      }
      return true;
    }
    throw new MindError('BACKUP', '备份在校验期间持续变化，原件未覆盖');
  }
  private async copy(fileKey: string, raw: string, sessionId: string): Promise<BackupCopy> {
    const copy = { fileKey, sha256: token(raw) };
    if (!(await this.hasCopy(copy, sessionId))) {
      try {
        await this.disk.backups!.write(this.copyName(copy), raw, undefined, sessionId);
      } catch (error) {
        // A second session may have created exactly the same immutable copy.
        if (!(await this.hasCopy(copy, sessionId))) throw error;
      }
      if (!(await this.hasCopy(copy, sessionId))) throw new MindError('BACKUP', '无法读回原件备份');
    }
    return copy;
  }
  private async protectOriginals(
    key: string,
    sessionId: string,
    original: string,
    d: MindDocument,
    sides: SuggestionFile[] = [],
  ) {
    if (!this.disk.backups) return;
    const fileKey = await this.disk.backups.fileKey(key, sessionId, d.id);
    const receipt = d.backupReceipt073;
    const sameFile = receipt?.fileKey === fileKey;
    const hasMain =
      receipt?.version === '0.7.3' &&
      sameFile &&
      /^[a-f0-9]{64}$/.test(receipt.sha256) &&
      (await this.hasCopy(receipt, sessionId));
    if (hasMain && !sides.length) return;
    let local = sameFile ? receipt : undefined;
    const pair = local?.adoptionPair;
    if (pair) {
      try {
        if (pair.document?.fileKey !== fileKey || !pair.suggestions)
          throw new MindError('BACKUP', '首次采用的配对回执无效，请核对备份目录');
        const hasDocument = await this.hasCopy(pair.document, sessionId);
        const hasSuggestions = await this.hasCopy(pair.suggestions, sessionId);
        if (!hasDocument || !hasSuggestions) local = undefined;
      } catch (error) {
        // An ordinary edit needs only the main backup. Leave an unreadable pair for adoption to verify.
        if (sides.length) throw error;
      }
    }
    // A copied manuscript can have the same file key but no local adoption backups.
    if (receipt?.adoptionPair && !local) (d.backupReceiptHistory073 ??= []).push(receipt);
    const main = hasMain ? receipt : await this.copy(fileKey, original, sessionId);
    d.backupReceipt073 = {
      ...local,
      version: '0.7.3',
      fileKey,
      sha256: main.sha256,
    };
    for (const side of sides) await this.protectPair(d.backupReceipt073, original, side, sessionId);
  }
  private async protectPair(
    receipt: BackupReceipt,
    original: string,
    side: SuggestionFile,
    sessionId: string,
  ) {
    const backups = this.disk.backups;
    if (!backups || side.text === undefined) return;
    const sideKey = await backups.fileKey(side.path, sessionId, side.documentId);
    const existing = receipt.adoptionPair;
    if (existing) {
      if (existing.suggestions.fileKey === sideKey) return;
      const saved = receipt.adoptionQueues?.find((copy) => copy.fileKey === sideKey);
      if (saved) {
        if (!(await this.hasCopy(saved, sessionId)))
          throw new MindError('BACKUP', `建议队列 ${saved.path} 的备份缺失，请核对备份目录`);
        return;
      }
    }
    const suggestions = {
      ...(await this.copy(sideKey, side.text, sessionId)),
      path: (await backups.workspacePath?.(side.path, sessionId)) ?? side.path,
    };
    if (existing) {
      (receipt.adoptionQueues ??= []).push(suggestions);
      return;
    }
    const pair = {
      document: await this.copy(receipt.fileKey, original, sessionId),
      suggestions,
    };
    // Copy names identify the pair even if the main commit is interrupted.
    const record = JSON.stringify(pair);
    const pairName = `0.7.3-${pair.document.fileKey}-pair-${token(record)}.json`;
    const old = await backups.read(pairName, sessionId);
    if (old === undefined) await backups.write(pairName, record, undefined, sessionId);
    if ((await backups.read(pairName, sessionId)) !== record)
      throw new MindError('BACKUP', '采用前的配对备份校验失败');
    receipt.adoptionPair = pair;
  }
  async read(key: string): Promise<Snapshot> {
    const version = await this.disk.version?.(key);
    const cached = this.cache.get(key);
    if (version !== undefined && cached?.version === version) return cached.snapshot;
    const text = await this.disk.read(key);
    if (text === undefined) throw new MindError('NOT_FOUND', '导图文件不存在');
    const document = parseDocument(text);
    // JSON.parse preserves -0. The host needs positive zero for this nonnegative counter.
    const snapshot = { document, revision: Math.abs(document.revision), token: token(text), text };
    this.cache.set(key, { version, snapshot });
    if (this.cache.size > 20) this.cache.delete(this.cache.keys().next().value!);
    return snapshot;
  }
  evict(key: string): string | undefined {
    const title = this.cache.get(key)?.snapshot.document.root.title;
    this.cache.delete(key);
    this.previews.delete(key);
    return title;
  }
  async create(
    key: string,
    title: string,
    children: NodeInput[] = [],
    sessionId?: string,
    profile?: ProfileFields,
  ): Promise<Snapshot> {
    return this.createDocument(key, { ...newDocument(title, children), ...profile }, sessionId);
  }
  async import(
    key: string,
    root: MindNode,
    importReport: ImportReport,
    sessionId: string,
    profile?: ProfileFields,
    importNumbering?: ImportNumbering,
  ): Promise<Snapshot> {
    validateRoot(root);
    if (importNumbering) importNumberingSchema.parse(importNumbering);
    const document = {
      ...newDocument(root.title),
      ...profile,
      root,
      sourceRoot: structuredClone(root),
      importReport,
      ...(importNumbering && { importNumbering }),
    };
    return this.createDocument(key, document, sessionId);
  }
  private async createDocument(
    key: string,
    document: MindDocument,
    sessionId?: string,
  ): Promise<Snapshot> {
    return this.serial(key, async () => {
      if ((await this.disk.read(key)) !== undefined)
        throw new MindError('EXISTS', '同名文件已存在，请换一个文件名');
      const text = JSON.stringify(document, null, 2) + '\n';
      await this.disk.write(key, text, undefined, sessionId);
      return { document, revision: 0, token: token(text), text };
    });
  }
  lock(scope: Scope, snapshot: Snapshot) {
    if (
      this.protections.has(scope.sessionId) ||
      [...this.scopes.values()].some((s) => s.key === scope.key)
    )
      throw new MindError('LOCKED', '已有 AI 操作正在进行');
    if (!scope.ids.length) throw new MindError('SELECTION', '请先选择节点');
    scope.ids.forEach((id) => find(snapshot.document.root, id));
    for (const p of scope.paragraphs ?? []) {
      if (
        scope.mode !== 'polish' ||
        !scope.ids.includes(p.nodeId) ||
        paragraphSelection(find(snapshot.document.root, p.nodeId).body, [p.ordinal]) !== p.original
      )
        throw new MindError('SCOPE_VIOLATION', '引用段落的原文已改变。');
    }
    this.alerts.delete(scope.sessionId);
    this.protections.set(scope.sessionId, {
      scope,
      snapshot,
      controller: new AbortController(),
      unlocked: new AbortController(),
    });
    this.scopes.set(scope.sessionId, scope);
  }
  lockedSnapshot(scope: Scope) {
    const active = this.protections.get(scope.sessionId);
    return active?.scope === scope ? active.snapshot : undefined;
  }
  cancelScope(sessionId: string) {
    const active = this.protections.get(sessionId);
    if (active) {
      active.scope.cancelled = true;
      active.controller.abort();
    }
  }
  async verifyScope(
    sessionId: string,
    write?: ToolWriteReceipt,
  ): Promise<IntegrityAlert | undefined> {
    const protectedFile = this.protections.get(sessionId);
    if (!protectedFile || !this.scopes.has(sessionId)) return;
    return this.serial(protectedFile.scope.key, async () => {
      if (this.protections.get(sessionId) !== protectedFile) return;
      return this.verifyProtected(protectedFile, undefined, write);
    });
  }
  private async verifyProtected(
    protectedFile: Protection,
    observed?: { text: string | undefined },
    write?: ToolWriteReceipt,
  ): Promise<IntegrityAlert | undefined> {
    const {
      scope,
      snapshot: { text: before, token: expected },
    } = protectedFile;
    if (this.scopes.get(scope.sessionId) !== scope) return;
    const prior = this.alerts.get(scope.sessionId);
    if (scope.breached && prior?.kind === 'external') return prior;
    let alert: IntegrityAlert;
    let recovery: string | undefined;
    try {
      let current: string | undefined;
      let unreadable = false;
      try {
        current = observed ? observed.text : await this.disk.read(scope.key);
      } catch {
        unreadable = true;
      }
      if (
        current !== undefined &&
        token(current) === expected &&
        this.alerts.get(scope.sessionId)?.kind !== 'failed'
      )
        return;
      this.cancelScope(scope.sessionId);
      scope.breached = true;
      if (this.disk.backups) {
        const trusted = parseDocument(before);
        const fileKey = await this.disk.backups.fileKey(scope.key, scope.sessionId, trusted.id);
        recovery = this.copyName(await this.copy(fileKey, before, scope.sessionId));
      }
      // Never treat a failed decode, size check or read as an absent file.
      if (unreadable) throw new MindError('FILE', '无法核实受保护文件的原始内容');
      let restored = false;
      if (
        current !== before &&
        write?.scope === scope &&
        write.before === before &&
        write.after === current &&
        (await this.disk.version?.(scope.key)) === write.version
      ) {
        const commit = await this.prepare(scope.key, current, scope.sessionId);
        // prepare binds the replacement to its observed version. A fresh save,
        // even with identical bytes, invalidates the tool's publication receipt.
        if ((await this.disk.version?.(scope.key)) === write.version) {
          await commit(before);
          restored = true;
        }
      }
      this.cache.delete(scope.key);
      if (current !== before && !restored) {
        alert = {
          id: crypto.randomUUID(),
          kind: 'external',
          message:
            '主稿写入来源未能确认，已保留磁盘现场并取消本批建议。' +
            (recovery ? `任务开始时的快照已另存于 .mindwrite/backups/${recovery}。` : '') +
            '请核对主稿后重新生成建议。',
        };
      } else {
        alert = {
          id: crypto.randomUUID(),
          kind: 'restored',
          message: restored
            ? '检测到本次工具越权写入，已恢复任务开始前的主稿，并取消本批建议。'
            : '主稿已可读取，内容与任务快照一致。本批建议已取消。',
        };
      }
    } catch {
      this.cancelScope(scope.sessionId);
      scope.breached = true;
      alert = {
        id: crypto.randomUUID(),
        kind: 'failed',
        message:
          '安全告警：无法安全恢复当前文件，文稿已锁定。' +
          (recovery
            ? `任务开始时的原件已保存于 .mindwrite/backups/${recovery}。`
            : '请保留现场并检查备份目录及写入权限。'),
      };
    }
    if (alert.kind === 'failed' && this.alerts.get(scope.sessionId)?.kind === 'failed')
      return this.alerts.get(scope.sessionId);
    this.alerts.set(scope.sessionId, alert);
    this.onIntegrityAlert?.(scope.sessionId, alert);
    return alert;
  }
  isRevision(sessionId: string) {
    return !!this.protections.get(sessionId)?.scope.revisions;
  }
  generationProgress(sessionId: string, key: string, known?: string) {
    const active = this.protections.get(sessionId);
    if (!active || active.scope.key !== key || active.scope.cancelled || active.scope.breached)
      return;
    const progress = active.progress;
    if (progress && progress.stamp !== known) return progress;
  }
  publicationStatus(sessionId: string) {
    return this.protections.get(sessionId)?.publication?.status;
  }
  /** Called under the document lock. Only the journal release makes the batch reviewable. */
  private async publishBatch(active: Protection, entries: SuggestionBatch['entries']) {
    const { scope } = active;
    if (active.publication?.status === 'staged' || scope.cancelled || !entries.length) return;
    active.finishing = true;
    active.batch ??= {
      id: scope.batch,
      time: new Date().toISOString(),
      entries,
      progress: { suggested: entries.length, unchanged: active.unchanged?.size ?? 0 },
    };
    try {
      if (scope.revisions) await this.publishRevisions(active, entries);
      else await this.stageBatch(active);
      await this.verifyProtected(active);
      if (!scope.cancelled && active.journal)
        await this.withhold(active.journal, scope.batch, false, scope.sessionId);
    } catch (error) {
      if (
        error instanceof MindError &&
        (error.code === 'REVIEW_OVERLAP' ||
          (scope.revisions &&
            ['REVIEW_CHANGED', 'REVIEW_DRAFT', 'REVIEW_GONE', 'REVIEW_QUEUE', 'CONFLICT'].includes(
              error.code,
            )))
      ) {
        this.cancelScope(scope.sessionId);
        throw error;
      }
      active.publication = { status: 'failed', error };
      throw error;
    } finally {
      // A writer or cancellation can race even the journal release.
      await this.verifyProtected(active);
    }
    if (!scope.cancelled) active.publication = { status: 'staged' };
  }
  async finishScope(sessionId: string, onReviewed?: (progress: ReviewProgress) => void) {
    const active = this.protections.get(sessionId);
    if (!active) return;
    return this.serial(active.scope.key, async () => {
      if (active !== this.protections.get(sessionId)) return;
      const { scope, snapshot } = active;
      active.finishing = true;
      const retry = !this.scopes.has(sessionId);
      if (retry && !scope.cancelled) {
        const current = await this.read(scope.key);
        if (current.document.id !== snapshot.document.id)
          throw new MindError('CONFLICT', '主稿已被另一份文稿替换，请恢复对应文稿后重试');
        if (current.token !== snapshot.token)
          this.alerts.set(sessionId, {
            id: crypto.randomUUID(),
            kind: 'external',
            message: '等待暂存期间主稿已有修改。已保留现稿，请重新核对本批建议与原文。',
          });
      }
      await this.verifyProtected(active);
      let failure: unknown;
      try {
        if (!scope.cancelled && active.publication?.status !== 'staged') {
          if (active.publication?.status === 'failed' && !retry) throw active.publication.error;
          const preview = this.previews.get(sessionId);
          if (preview) {
            const entries =
              active.batch?.entries ??
              (scope.revisions
                ? [...(active.revised?.values() ?? [])]
                : suggestedEntries(
                    scope,
                    snapshot.document.root,
                    preview,
                    Array.from(active.effects?.values() ?? []),
                  ));
            await this.publishBatch(active, entries);
          }
        }
      } catch (error) {
        failure = error;
      }
      if (scope.cancelled && active.replaced?.size) {
        try {
          await this.restoreRevisions(active);
        } catch (error) {
          this.alerts.set(sessionId, {
            id: crypto.randomUUID(),
            kind: 'staging',
            message: '未能撤回本次续改，请重试或核对待审稿。',
          });
          this.scopes.delete(sessionId);
          throw error;
        }
      }
      if (scope.cancelled && active.journal) {
        // The exclusion precedes publication, so even a full disk during withdrawal
        // cannot resurrect this batch in a newly opened store.
        await this.withhold(active.journal, scope.batch, true, sessionId);
        try {
          const side = await this.readQueue(active.publishedAt!, snapshot, new Set());
          if (side.corrupt) throw new MindError('SUGGESTION', '暂存文件损坏');
          const own = side.stored.find((b) => b.id === scope.batch);
          if (own && JSON.stringify(own) !== JSON.stringify(active.batch))
            throw new MindError('CONFLICT', '待撤回的批次已经改变');
          if (own)
            await this.saveSuggestions(
              side,
              side.stored.filter((b) => b !== own),
              sessionId,
            );
          await this.withhold(active.journal, scope.batch, false, sessionId);
        } catch {
          if (!scope.breached)
            this.alerts.set(sessionId, {
              id: crypto.randomUUID(),
              kind: 'external',
              message: '本批建议已取消。未能清理旁文件，重启后仍会隐藏该批。',
            });
        } finally {
          await this.verifyProtected(active);
        }
      }
      if (this.alerts.get(sessionId)?.kind === 'failed' && scope.breached) return;
      if (failure && !scope.cancelled) {
        // Only the generated batch survives the turn. Polling and retry cannot restore the main file.
        this.scopes.delete(sessionId);
        throw failure;
      }
      const count =
        !scope.cancelled && active.publication?.status === 'staged'
          ? active.batch?.entries.length
          : undefined;
      if (!scope.cancelled && active.publication?.status === 'staged')
        onReviewed?.({ suggested: count ?? 0, unchanged: active.unchanged?.size ?? 0 });
      this.cancelScope(sessionId);
      this.previews.delete(sessionId);
      this.scopes.delete(sessionId);
      this.protections.delete(sessionId);
      if (this.alerts.get(sessionId)?.kind === 'staging') this.alerts.delete(sessionId);
      return count;
    }).finally(() => active.unlocked.abort());
  }
  preview(sessionId: string) {
    return this.previews.get(sessionId);
  }
  private reviewKey(key: string, sessionId: string, documentId: string, kind: ReviewFileKind) {
    return (
      this.disk.reviewKey?.(key, sessionId, documentId, kind) ?? key + '.' + documentId + '.' + kind
    );
  }
  private structureHistory(key: string, sessionId: string, documentId: string) {
    return new StructureHistory(this.disk, sessionId, (kind) =>
      this.reviewKey(key, sessionId, documentId, kind),
    );
  }
  async historySnapshot(key: string, sessionId: string, snapshot: Snapshot) {
    return {
      ...snapshot,
      structureRedo: await this.structureHistory(key, sessionId, snapshot.document.id).canRedo(
        snapshot.token,
      ),
    };
  }
  private async withheld(path: string) {
    try {
      const text = await this.disk.read(path);
      const ids: unknown = text === undefined ? [] : JSON.parse(text.replace(/^\uFEFF/, ''));
      if (Array.isArray(ids) && ids.every((id) => typeof id === 'string'))
        return { text, ids: new Set<string>(ids) };
    } catch (error) {
      if (!(
        error instanceof SyntaxError ||
        (error instanceof MindError && error.code === 'FILE') ||
        (error as NodeJS.ErrnoException)?.code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
      ))
        throw error;
    }
    throw new MindError(
      'WITHHELD_CORRUPT',
      `请修复批次撤回记录 ${path}。核对完成前已隐藏待审建议。`,
    );
  }
  private async withhold(path: string, batch: string, exclude: boolean, sessionId: string) {
    const { text, ids } = await this.withheld(path);
    if (ids.has(batch) === exclude) return;
    if (exclude) ids.add(batch);
    else ids.delete(batch);
    await this.disk.write(path, JSON.stringify([...ids]), text, sessionId);
  }
  private async queuePaths(key: string, sessionId: string, snapshot: Snapshot) {
    const [
      primary,
      paragraphs,
      deferred,
      paragraphDeferred,
      journal,
      structure,
      structureDeferred,
    ] = await Promise.all([
      this.disk.suggestionKeys?.(key, sessionId, snapshot.document.id) ?? [
        key + '.' + snapshot.document.id + '.suggestions',
      ],
      this.reviewKey(key, sessionId, snapshot.document.id, 'paragraph-suggestions'),
      this.reviewKey(key, sessionId, snapshot.document.id, 'deferred'),
      this.reviewKey(key, sessionId, snapshot.document.id, 'paragraph-deferred'),
      this.reviewKey(key, sessionId, snapshot.document.id, 'withheld'),
      this.reviewKey(key, sessionId, snapshot.document.id, 'structure-suggestions'),
      this.reviewKey(key, sessionId, snapshot.document.id, 'structure-deferred'),
    ]);
    return {
      primary,
      paragraphs,
      deferred,
      paragraphDeferred,
      journal,
      structure,
      structureDeferred,
    };
  }
  private async readQueue(
    path: string,
    snapshot: Snapshot,
    withheld: Set<string>,
    editions: Editions = {},
  ): Promise<SuggestionFile> {
    const file: SuggestionFile = {
      path,
      documentId: snapshot.document.id,
      stored: [],
      batches: [],
    };
    try {
      file.text = await this.disk.read(path);
    } catch (error) {
      if (
        !(error instanceof MindError && error.code === 'FILE') &&
        (error as NodeJS.ErrnoException)?.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA'
      )
        throw error;
      return { ...file, corrupt: true };
    }
    if (file.text !== undefined) {
      try {
        file.stored = batchesSchema.parse(JSON.parse(file.text.replace(/^\uFEFF/, '')));
      } catch {
        return { ...file, corrupt: true };
      }
      for (const batch of file.stored) {
        batch.entries = batch.entries.map((entry) => {
          const known = editions[reviewKey(batch.id, entry.id)];
          if (!known || entry.version) return entry;
          const hash = editionOf(entry).hash;
          const saved = known.findLast((v) => v.hash === hash);
          return saved?.version
            ? suggestionSchema.parse({
                ...entry,
                version: saved.version,
                expansion: saved.expansion,
              })
            : entry;
        });
      }
      file.batches = pendingBatches(
        file.stored.filter((b) => !withheld.has(b.id)),
        snapshot.document.lastAdoption,
        snapshot.document.additionalAdoptions,
      );
    }
    return file;
  }
  private async reviewFiles(key: string, sessionId: string, snapshot: Snapshot) {
    const paths = await this.queuePaths(key, sessionId, snapshot);
    const [withheld, metadata] = await Promise.all([
      this.withheld(paths.journal),
      this.draftFile(key, sessionId, snapshot),
    ]);
    const read = (path: string) => this.readQueue(path, snapshot, withheld.ids, metadata.editions);
    const [originals, paragraphs, deferred, paragraphDeferred, structure, structureDeferred] =
      await Promise.all([
        Promise.all(paths.primary.map(read)),
        read(paths.paragraphs),
        read(paths.deferred),
        read(paths.paragraphDeferred),
        read(paths.structure),
        read(paths.structureDeferred),
      ]);
    const files = [
      ...originals,
      paragraphs,
      deferred,
      paragraphDeferred,
      structure,
      structureDeferred,
    ];
    if (snapshot.document.deletedReviewTargets?.length) {
      const missing = new Set(snapshot.document.deletedReviewTargets);
      for (const { node } of flatten(snapshot.document.root)) missing.delete(node.id);
      // A pending entry must survive unrelated queue writes while history can still restore it.
      const retired = new Set(missing);
      for (const h of snapshot.document.history) {
        if (!retired.size) break;
        if (h.patch) {
          for (const { id, before } of h.patch.changes) if (before) retired.delete(id);
        } else {
          for (const { node } of flatten(h.before)) retired.delete(node.id);
        }
      }
      for (const file of files) {
        file.batches = omitTargets(file.batches, missing);
        if (retired.size) file.retiredTargets = retired;
      }
    }
    const primary = originals.find((file) => file.text !== undefined) ?? originals[0];
    const merged = mergeBatches([...originals, paragraphs, structure].map((file) => file.batches));
    const overflow = mergeBatches([
      deferred.batches,
      paragraphDeferred.batches,
      structureDeferred.batches,
    ]);
    const damaged = files.find((file) => file.corrupt);
    const waiting = [deferred, paragraphDeferred, structureDeferred].find(
      (file) => file.batches.length,
    )?.path;
    const showDeferred = waiting && !damaged && !merged.batches.length && !merged.conflicts.size;
    const batches = (showDeferred ? overflow : merged).batches;
    const all = mergeBatches(files.map((f) => f.batches));
    const conflicts = all.conflicts;
    const queueNotice = damaged
      ? `请先处理损坏的建议文件 ${damaged.path}，可从备份恢复。${waiting ? '新批建议已单独保存于 ' + waiting : ''}`
      : conflicts.size
        ? `两份队列中的同一建议内容不同，请先核对批次 ${[...conflicts].join('、')}。`
        : waiting && !showDeferred
          ? `新批建议已单独保存于 ${waiting}。请先处理旧批次，随后可核对新批。`
          : null;
    return {
      files,
      allBatches: all.batches,
      ambiguous: all.conflicts,
      metadata,
      primary,
      paragraphs,
      deferred,
      paragraphDeferred,
      structure,
      structureDeferred,
      waiting,
      journal: paths.journal,
      journalText: withheld.text,
      batches,
      damaged,
      queueNotice,
      queueWarning: !!(waiting && !showDeferred && !damaged && !conflicts.size),
    };
  }
  private async draftFile(key: string, sessionId: string, snapshot: Snapshot) {
    const path = await this.reviewKey(key, sessionId, snapshot.document.id, 'review-state');
    const raw = await this.disk.read(path);
    const meta =
      raw === undefined ? { drafts: [], editions: {} } : reviewMetadata.parse(JSON.parse(raw));
    return { path, raw, ...meta };
  }
  async draftState(key: string, sessionId: string, snapshot: Snapshot, known?: string) {
    const path = await this.reviewKey(key, sessionId, snapshot.document.id, 'review-state');
    const version = await this.disk.version?.(path);
    if (this.disk.version && (version ?? '') === known) return {};
    const { drafts } = await this.draftFile(key, sessionId, snapshot);
    return {
      draftToken: this.disk.version ? (version ?? '') : token(JSON.stringify(drafts)),
      reviewDrafts: drafts,
    };
  }
  revising(key: string) {
    return [...this.scopes.values()].find((s) => s.key === key)?.revisions ?? [];
  }
  async setReviewDraft(
    key: string,
    sessionId: string,
    version: Version,
    pin: RevisionPin,
    value?: SuggestionEdit,
    baseDigest?: string,
  ) {
    return this.serial(key, async () => {
      const s = await this.read(key);
      this.checkVersion(s, version);
      if (this.revising(key).some((r) => r.id === pin.id && r.batchId === pin.batchId))
        throw new MindError('LOCKED', 'AI 正在改这条');
      const queues = await this.reviewFiles(key, sessionId, s);
      const batches = this.reviewed(queues.batches);
      const entry = batches.find((b) => b.id === pin.batchId)?.entries.find((e) => e.id === pin.id);
      if (!entry) throw processedSuggestion();
      if (entry.field === 'structure' && value !== undefined)
        throw new MindError('SUGGESTION', '请整组处理结构建议。');
      const file = queues.metadata;
      const prior = file.drafts.find((r) => r.batchId === pin.batchId && r.id === pin.id);
      if (prior?.stamp !== pin.draftStamp) throw changedDraft();
      if (entry.digest !== pin.digest) throw updatedSuggestion();
      const draft: ReviewDraft = {
        batchId: pin.batchId,
        id: pin.id,
        digest: prior?.value !== undefined ? prior.digest : (baseDigest ?? entry.digest),
        stamp: crypto.randomUUID(),
        value,
      };
      const records = file.drafts.filter((r) => r !== prior);
      await this.disk.write(
        file.path,
        JSON.stringify({ drafts: [...records, draft], editions: file.editions }),
        file.raw,
        sessionId,
      );
      return draft;
    });
  }
  async quoteOverlaps(
    key: string,
    sessionId: string,
    snapshot: Snapshot,
    nodeId: string | string[],
    paragraph?: number,
  ) {
    const { allBatches, metadata } = await this.reviewFiles(key, sessionId, snapshot);
    const scope = {
      mode: 'polish' as const,
      ids: Array.isArray(nodeId) ? nodeId : [nodeId],
      paragraphs:
        paragraph === undefined || Array.isArray(nodeId)
          ? []
          : [{ nodeId, ordinal: paragraph, original: '' }],
    };
    const matches = scopeMatches(scope, allBatches);
    if (!matches.length) return [];
    const { drafts } = metadata;
    return matches.map(({ batchId, entry }) => ({
      batchId,
      id: entry.id,
      digest: token(JSON.stringify(entry)),
      draftStamp: drafts.find((d) => d.batchId === batchId && d.id === entry.id)?.stamp,
    }));
  }
  /** The caller holds the canonical manuscript's serial queue. */
  async prepareScope(scope: Scope, snapshot: Snapshot, pins?: RevisionPin[], explicit = false) {
    const queues = await this.reviewFiles(scope.key, scope.sessionId, snapshot);
    const matches = scopeMatches(scope, queues.allBatches);
    const ambiguous = scopeMatches(
      scope,
      queues.files.flatMap((f) => f.batches.filter((b) => queues.ambiguous.has(b.id))),
    );
    if (ambiguous.length) throw overlapError(ambiguous, snapshot.document.root);
    if (!matches.length && !pins?.length) return;
    if (
      !explicit &&
      matches.length &&
      (!matches.every((m) => m.exact) ||
        new Set(matches.map((m) => m.entry.id)).size !== scope.ids.length ||
        matches.length !== scope.ids.length ||
        pins === undefined)
    )
      throw overlapError(matches, snapshot.document.root);
    const candidates = explicit
      ? matches.filter((m) => pins?.some((p) => p.batchId === m.batchId && p.id === m.entry.id))
      : matches;
    if (pins?.some((p) => !candidates.some((m) => p.batchId === m.batchId && p.id === m.entry.id)))
      throw processedSuggestion();
    if (candidates.length !== scope.ids.length || !pins?.length) throw updatedSuggestion();
    const { drafts } = queues.metadata;
    const targets: RevisionTarget[] = candidates.map(({ entry, batchId, exact }) => {
      const pin = pins.find((p) => p.batchId === batchId && p.id === entry.id);
      const digest = token(JSON.stringify(entry));
      if (!exact || pin?.digest !== digest) throw updatedSuggestion();
      verifyOriginal(snapshot.document.root, entry);
      const draft = drafts.find((d) => d.batchId === batchId && d.id === entry.id);
      if (draft?.stamp !== pin.draftStamp || (draft?.value !== undefined && !explicit))
        throw changedDraft();
      revisionBase(entry, draft?.value);
      return { ...pin, entry: { ...entry, digest }, edit: draft?.value };
    });
    // One conditional file replacement publishes the entire revision, including multi-node selections.
    const sources = queues.files.filter((f) =>
      targets.some((r) =>
        f.batches.some((b) => b.id === r.batchId && b.entries.some((e) => e.id === r.id)),
      ),
    );
    if (
      sources.length !== 1 ||
      !targets.every((r) =>
        queues.batches.some((b) => b.id === r.batchId && b.entries.some((e) => e.id === r.id)),
      )
    )
      throw new MindError('REVIEW_QUEUE', '这些建议分布在不同的待审队列，请在抽屉中逐条核对。');
    scope.revisions = targets;
    scope.batch = targets[0].batchId;
    const side = sources[0];
    return {
      side,
      metadata: queues.metadata,
      deferred:
        side === queues.deferred ||
        side === queues.paragraphDeferred ||
        side === queues.structureDeferred,
    };
  }
  private async publishRevisions(active: Protection, entries: Suggestion[]) {
    const { scope } = active;
    const snapshot = await this.read(scope.key);
    this.checkVersion(snapshot, active.snapshot);
    const source = await this.prepareScope(scope, snapshot, scope.revisions, true);
    if (!source) throw processedSuggestion();
    const { side, metadata } = source;
    const updates = new Map<string, Suggestion>();
    for (const entry of entries) {
      const target = scope.revisions!.find((r) => r.id === entry.id)!;
      updates.set(reviewKey(target.batchId, target.id), entry);
    }
    const changed = await this.replaceRevisions(
      side,
      metadata,
      scope.sessionId,
      updates,
      source.deferred,
      active.controller.signal,
    );
    active.replaced = changed;
  }
  private async replaceRevisions(
    side: SuggestionFile,
    metadata: Awaited<ReturnType<DocumentStore['draftFile']>>,
    sessionId: string,
    updates: Map<string, Suggestion>,
    deferred: boolean,
    signal?: AbortSignal,
  ) {
    const editions = { ...metadata.editions };
    const changed = new Map<string, { old: Suggestion; version: number; hash: string }>();
    // readQueue already validated the same bytes. Preserve even unrecognized sibling fields
    // and the representation an older host used when it last saved this queue.
    const original: SuggestionBatch[] = JSON.parse(side.text!.replace(/^\uFEFF/, ''));
    const updated = side.stored.map((batch, i) => ({
      ...original[i],
      entries: batch.entries.map((old, j) => {
        const stored = original[i].entries[j];
        const key = reviewKey(batch.id, old.id);
        const next = updates.get(key);
        if (!next) return stored;
        const version =
          Math.max(old.version ?? 0, ...(editions[key] ?? []).map((v) => v.version)) + 1;
        const replacement =
          old.field === 'children' && next.field === 'children'
            ? { ...old, additions: next.additions, version }
            : old.field !== 'children' && old.field !== 'structure' && next.field === old.field
              ? { ...old, after: next.after, version }
              : undefined;
        if (!replacement) throw updatedSuggestion();
        const edition = editionOf(replacement);
        editions[key] = [editionOf(old), edition];
        changed.set(key, { old, version, hash: edition.hash });
        return { ...stored, ...replacement };
      }),
    }));
    const meta = JSON.stringify({ drafts: metadata.drafts, editions });
    signal?.throwIfAborted();
    await this.disk.write(metadata.path, meta, metadata.raw, sessionId);
    await this.saveSuggestions(
      side,
      updated,
      sessionId,
      () => signal?.throwIfAborted(),
      signal,
      async () => {
        if ((await this.disk.read(metadata.path)) !== meta) throw changedDraft();
      },
      deferred,
    );
    return changed;
  }
  private async restoreRevisions(active: Protection) {
    const { scope, replaced } = active;
    const current = await this.read(scope.key);
    if (current.document.id !== active.snapshot.document.id) throw updatedSuggestion();
    const queues = await this.reviewFiles(scope.key, scope.sessionId, current);
    for (const side of queues.files) {
      const restore = new Map<string, Suggestion>();
      for (const batch of side.batches)
        for (const e of batch.entries) {
          const key = reviewKey(batch.id, e.id);
          const change = replaced!.get(key);
          if (change && e.version === change.version && editionOf(e).hash === change.hash)
            restore.set(key, change.old);
        }
      if (restore.size)
        await this.replaceRevisions(
          side,
          queues.metadata,
          scope.sessionId,
          restore,
          side === queues.deferred ||
            side === queues.paragraphDeferred ||
            side === queues.structureDeferred,
        );
    }
    active.replaced = undefined;
  }
  private async stageBatch(active: Protection) {
    const { scope, snapshot, batch } = active;
    const queues = await this.reviewFiles(scope.key, scope.sessionId, snapshot);
    const others = queues.files.flatMap((f) => f.batches.filter((b) => b.id !== scope.batch));
    const overlap = scopeMatches(scope, others);
    for (const other of others)
      for (const entry of other.entries) {
        if (
          batch!.entries.some(
            (next) =>
              structureOverlaps(next, entry) ||
              (next.id === entry.id &&
                next.field === entry.field &&
                (next.field !== 'body' ||
                  entry.field !== 'body' ||
                  !next.paragraphs ||
                  !entry.paragraphs ||
                  next.paragraphs.some((n) => entry.paragraphs!.includes(n)))),
          )
        )
          overlap.push({ batchId: other.id, entry, exact: false });
      }
    if (overlap.length) throw overlapError(overlap, snapshot.document.root);
    // Keep the entire batch together, including when a mixed selection overflows.
    const structural = usesRangeQueue(scope, batch!.entries);
    const primary = structural
      ? queues.structure
      : scope.paragraphs?.length
        ? queues.paragraphs
        : queues.primary;
    const deferred = structural
      ? queues.structureDeferred
      : scope.paragraphs?.length
        ? queues.paragraphDeferred
        : queues.deferred;
    const append = async (side: SuggestionFile) => {
      if (side.corrupt) throw new MindError('SUGGESTION_CORRUPT', '待审文件损坏，请先处理旧批次');
      const own = side.stored.find((b) => b.id === scope.batch);
      if (own) {
        if (JSON.stringify(own) !== JSON.stringify(batch))
          throw new MindError('CONFLICT', '本批建议已经改变，请核对暂存区');
        return;
      }
      const check = () => {
        if (scope.cancelled) throw new MindError('CANCELLED', '本次建议已取消');
      };
      await this.saveSuggestions(
        side,
        [
          ...pendingBatches(
            side.stored,
            snapshot.document.lastAdoption,
            snapshot.document.additionalAdoptions,
          ),
          batch!,
        ],
        scope.sessionId,
        check,
        active.controller.signal,
        async () => {
          await this.withhold(queues.journal, scope.batch, true, scope.sessionId);
          active.journal = queues.journal;
          active.publishedAt = side.path;
        },
        side === deferred,
      );
    };
    // The queue write can succeed and the journal release fail. Even if the
    // queue filled in the meantime, release that same copy on retry.
    if (active.publishedAt === primary.path && primary.stored.some((b) => b.id === scope.batch))
      return append(primary);
    if (
      queues.damaged ||
      queues.batches.length >= 40 ||
      queues.waiting ||
      active.publishedAt === deferred.path
    ) {
      await append(deferred);
      return;
    }
    try {
      await append(primary);
    } catch (error) {
      if (!(error instanceof MindError && error.code === 'SUGGESTION_LIMIT')) throw error;
      await append(deferred);
    }
  }
  private async saveSuggestions(
    side: Pick<SuggestionFile, 'path' | 'text' | 'documentId' | 'retiredTargets'>,
    batches: SuggestionBatch[],
    sessionId: string,
    check?: () => void,
    signal?: AbortSignal,
    beforePublish?: () => Promise<void>,
    deferred = false,
  ) {
    if (side.retiredTargets) batches = omitTargets(batches, side.retiredTargets);
    const text = JSON.stringify(batches);
    if (
      beforePublish &&
      !deferred &&
      (batches.length > 40 || Buffer.byteLength(text) > 24 * 1024 * 1024)
    )
      throw new MindError('SUGGESTION_LIMIT', '暂存区已满，请先处理已有建议');
    check?.();
    if (side.text === text) return text;
    const commit = await this.prepare(side.path, side.text, sessionId);
    const backups = this.disk.backups;
    if (backups && side.text !== undefined) {
      // Keep the sidecar itself a plain array for both archived readers. A
      // prepared receipt can be recognized on either side of an interrupted write.
      const fileKey = await backups.fileKey(side.path, sessionId, side.documentId);
      const name = `0.7.3-${fileKey}-suggestions.json`;
      const raw = await backups.read(name, sessionId);
      const marker = raw && JSON.parse(raw);
      const from = token(side.text);
      const valid =
        marker?.fileKey === fileKey &&
        /^[a-f0-9]{64}$/.test(marker.sha256) &&
        (await this.hasCopy(marker, sessionId));
      if (!valid || !marker.confirmed) {
        const observedCommit = valid && from === marker.to;
        const first =
          observedCommit || (valid && from === marker.from)
            ? { fileKey, sha256: marker.sha256 }
            : await this.copy(fileKey, side.text, sessionId);
        const next = JSON.stringify({
          ...first,
          from,
          to: token(text),
          confirmed: !!observedCommit,
        });
        if (next !== raw) await backups.write(name, next, raw, sessionId);
      }
    }
    check?.();
    await beforePublish?.();
    await commit(text, check, signal);
    return text;
  }
  async suggestionState(key: string, sessionId: string, snapshot: Snapshot, known?: string) {
    let suggestionToken;
    if (this.disk.version) {
      const paths = await this.queuePaths(key, sessionId, snapshot);
      const keys = [
        ...paths.primary,
        paths.paragraphs,
        paths.deferred,
        paths.paragraphDeferred,
        paths.structure,
        paths.structureDeferred,
        paths.journal,
      ];
      const versions = await Promise.all(keys.map((path) => this.disk.version!(path)));
      suggestionToken = token(
        JSON.stringify([
          keys,
          versions,
          snapshot.document.lastAdoption,
          snapshot.document.additionalAdoptions,
          snapshot.document.deletedReviewTargets?.length ? snapshot.token : undefined,
        ]),
      );
      if (known === suggestionToken) return { suggestionToken };
    }
    const { suggestions, queueNotice, queueWarning } = await this.reviewList(
      key,
      sessionId,
      snapshot,
    );
    return {
      suggestions,
      queueNotice,
      queueWarning: queueWarning || undefined,
      suggestionToken: suggestionToken ?? token(JSON.stringify([suggestions, queueNotice])),
    };
  }
  private reviewed(batches: SuggestionBatch[]) {
    return batches.map((batch) => ({
      ...batch,
      entries: batch.entries.map((entry) => ({ ...entry, digest: token(JSON.stringify(entry)) })),
    }));
  }
  private async reviewList(key: string, sessionId: string, snapshot: Snapshot) {
    try {
      const { batches, queueNotice, queueWarning } = await this.reviewFiles(
        key,
        sessionId,
        snapshot,
      );
      return { suggestions: this.reviewed(batches), queueNotice, queueWarning };
    } catch (error) {
      if (!(error instanceof MindError && error.code === 'WITHHELD_CORRUPT')) throw error;
      return { suggestions: [], queueNotice: error.message, queueWarning: false };
    }
  }
  async suggestions(key: string, sessionId: string, snapshot: Snapshot) {
    return (await this.reviewList(key, sessionId, snapshot)).suggestions;
  }
  assertWrite(key: string, sessionId: string, actor: 'human' | 'ai') {
    const own = this.scopes.get(sessionId);
    const owner = [...this.scopes.values()].find((s) => s.key === key);
    if (own?.cancelled) throw new MindError('CANCELLED', '本次 AI 操作已取消，未执行后续写入');
    if (own && own.key !== key) throw new MindError('SCOPE_VIOLATION', '不能改写其他导图');
    if (owner && (owner.sessionId !== sessionId || actor !== 'ai'))
      throw new MindError('LOCKED', 'AI 操作期间文档暂时锁定');
    return own;
  }
  private async changePreview(
    key: string,
    expected: Version,
    sessionId: string,
    scope: Scope,
    operations: Operation[],
    signal?: AbortSignal,
    intent?: 'split' | 'merge',
  ) {
    signal?.throwIfAborted();
    if (scope.cancelled || this.scopes.get(sessionId) !== scope)
      throw new MindError('CANCELLED', '本次选区任务已结束');
    this.assertWrite(key, sessionId, 'ai');
    const protection = this.protections.get(sessionId)!;
    if (protection.finishing) throw new MindError('LOCKED', '本批已停止接收写入。');
    if (await this.verifyProtected(protection))
      throw new MindError('INTEGRITY', this.alerts.get(sessionId)!.message);
    const snapshot = await this.read(key);
    // Each revision turn has a fresh write token even when the manuscript and after are identical.
    if (scope.revisionToken && expected.token !== scope.revisionToken) throw updatedSuggestion();
    this.checkVersion(
      scope.revisionToken ? { ...snapshot, token: scope.revisionToken } : snapshot,
      expected,
    );
    // Enforce selected fields before depth normalization so a mixed invalid
    // batch cannot stage even its otherwise permitted prefix.
    const baseline = (!scope.revisions && this.previews.get(sessionId)) || snapshot.document.root;
    checkScope(scope, operations, baseline);
    for (const op of operations) {
      if (op.type !== 'update' || op.body === undefined) continue;
      const ordinals = scope.paragraphs?.filter((p) => p.nodeId === op.id).map((p) => p.ordinal);
      if (ordinals?.length)
        checkParagraphChange(find(snapshot.document.root, op.id).body, op.body, ordinals);
    }
    if (scope.revisions) await this.prepareScope(scope, snapshot, scope.revisions, true);
    if (scope.mode === 'expand' && scope.revisions) {
      for (const op of operations) {
        if (op.type !== 'add') continue;
        const original = scope.revisions.find((r) => r.id === op.parentId)?.entry;
        if (original?.field !== 'children') throw updatedSuggestion();
        const limited = new ProgressiveGeneration().authorize(
          sessionId,
          key,
          snapshot.document.root,
          [op],
          { ...scope, expansion: original.expansion ?? 'one' },
        );
        if (limited.demoted)
          throw new MindError('ONE_LEVEL', '新增结构超出了这条建议原有的深度授权。');
      }
    }
    let authorized = operations;
    if (scope.mode === 'expand' && !scope.revisions) {
      const whole = new Set(scope.structureIds);
      const legacyAdds = operations.filter((op) => op.type === 'add' && !whole.has(op.parentId));
      if (legacyAdds.length) {
        const normalized = new ProgressiveGeneration().authorize(
          sessionId,
          key,
          snapshot.document.root,
          legacyAdds,
          scope,
        ).operations;
        const replacements = new Map<Operation, Operation>(
          legacyAdds.map((op, i) => [op, normalized[i]]),
        );
        authorized = operations.map((op) => replacements.get(op) ?? op);
      }
    }
    // Replaying a partial structural submission must not append the same children twice.
    const request =
      !scope.revisions &&
      (scope.mode === 'expand' ||
        (scope.structureIds && authorized.some((op) => op.type !== 'update')))
        ? token(JSON.stringify(authorized))
        : undefined;
    if (request && protection.addedRequests?.has(request)) return snapshot;
    const next = authorized.length ? applyOperations(baseline, authorized, scope) : baseline;
    if (scope.structureIds && !scope.revisions)
      checkSplit(baseline, next, authorized, intent === 'split');
    signal?.throwIfAborted();
    if (scope.cancelled) throw new MindError('CANCELLED', '本次选区任务已取消');
    if (scope.revisions) {
      const revised = (protection.revised ??= new Map());
      const structural = suggestedEntries(scope, snapshot.document.root, next);
      for (const id of new Set(
        operations.flatMap((op) =>
          op.type === 'add' ? [op.parentId] : op.type === 'update' ? [op.id] : [],
        ),
      )) {
        const target = scope.revisions.find((r) => r.id === id)!;
        const { digest: _, ...old } = target.entry;
        if (old.field === 'structure') throw updatedSuggestion();
        if (old.field === 'children') {
          const entry = structural.find((e) => e.id === id);
          if (
            entry?.field === 'children' &&
            JSON.stringify(old.additions) !== JSON.stringify(entry.additions)
          )
            revised.set(id, entry);
          else revised.delete(id);
        } else {
          const after = find(next, id)[old.field] ?? '';
          if (after !== old.after) revised.set(id, { ...old, after });
          else revised.delete(id);
        }
      }
    }
    if (scope.structureIds && !scope.revisions)
      for (const effect of structureEffects(authorized, intent))
        (protection.effects ??= new Map()).set(JSON.stringify([effect.kind, effect.id]), effect);
    this.previews.set(sessionId, next);
    if (request) (protection.addedRequests ??= new Set()).add(request);
    return snapshot;
  }
  async submitSuggestions(
    key: string,
    expected: Version,
    sessionId: string,
    operations: Operation[],
    {
      scope,
      signal,
      unchangedIds = [],
      intent,
    }: { scope: Scope; signal: AbortSignal; unchangedIds?: string[]; intent?: 'split' | 'merge' },
  ) {
    return this.serial(key, async () => {
      if (unchangedIds.some((id) => !scope.ids.includes(id) && !scope.structureIds?.includes(id)))
        throw new MindError('SCOPE_VIOLATION', '无需修改的条目越出本轮范围。');
      if (!operations.length && !unchangedIds.length)
        throw new MindError('SELECTION', '请提交修改或已核对的条目。');
      if (intent && (!scope.structureIds || scope.revisions))
        throw new MindError('SCOPE_VIOLATION', '请重新引用需要改结构的节点。');
      const snapshot = await this.changePreview(
        key,
        expected,
        sessionId,
        scope,
        operations,
        signal,
        intent,
      );
      if (signal.aborted) this.cancelScope(sessionId);
      signal.throwIfAborted();
      const active = this.protections.get(sessionId)!;
      const entries = scope.revisions
        ? [...(active.revised?.values() ?? [])]
        : suggestedEntries(
            scope,
            snapshot.document.root,
            this.previews.get(sessionId)!,
            Array.from(active.effects?.values() ?? []),
          );
      const suggested = new Set(entries.map((entry) => entry.id));
      const unchanged = (active.unchanged ??= new Set());
      for (const id of unchangedIds) unchanged.add(id);
      for (const id of suggested) unchanged.delete(id);
      const structural = usesRangeQueue(scope, entries);
      const missing = structural
        ? []
        : scope.ids.filter((id) => !suggested.has(id) && !unchanged.has(id));
      if (!missing.length) {
        const cancel = () => {
          if (active.publication?.status !== 'staged') this.cancelScope(sessionId);
        };
        signal.addEventListener('abort', cancel, { once: true });
        try {
          if (entries.length) await this.publishBatch(active, entries);
          else {
            active.finishing = true;
            active.publication = { status: 'staged' };
          }
        } finally {
          signal.removeEventListener('abort', cancel);
        }
        if (scope.cancelled) throw new MindError('CANCELLED', '本次选区任务已取消。');
      }
      const [batch] = this.reviewed([
        { id: scope.batch, time: active.progress?.batch.time ?? new Date().toISOString(), entries },
      ]);
      const done = [...unchanged];
      active.progress = {
        batch,
        unchanged: done,
        stamp: token(JSON.stringify([scope.batch, batch.entries.map((e) => e.digest), done])),
      };
      return {
        revision: snapshot.revision,
        token: scope.revisionToken ?? snapshot.token,
        suggested: [...suggested],
        missing,
        ...(unchanged.size && { unchangedIds: [...unchanged] }),
      };
    });
  }
  async change(
    key: string,
    expected: Version,
    sessionId: string,
    actor: 'human' | 'ai',
    operations: Operation[],
    batch: string = crypto.randomUUID(),
    authorization?: { scope?: Scope; signal: AbortSignal },
  ): Promise<Snapshot> {
    const scope = authorization ? authorization.scope : this.scopes.get(sessionId);
    if (actor === 'ai' && scope) {
      return this.serial(key, () =>
        this.changePreview(key, expected, sessionId, scope, operations, authorization?.signal),
      );
    }
    return this.transaction(
      key,
      expected,
      sessionId,
      actor,
      (d) => {
        if (d.originalNumbering && operations.some((op) => op.type === 'confirm-reference'))
          throw new MindError('PROFILE', '原稿中的条款引用请对照原文手工核对。');
        const folding = actor === 'human' && operations.every(foldUpdate);
        const changed = this.recordChange(
          d,
          applyOperations(d.root, operations),
          batch,
          actor === 'ai' ? 'AI' : folding ? foldLabel : '编辑 / Edit',
        );
        if (!changed) return false;
        if (folding) return foldChange;
      },
      authorization,
    );
  }
  private async reviewDeletion(
    key: string,
    sessionId: string,
    source: Snapshot,
    removed: Set<string>,
    known?: KnownReviews,
  ) {
    const d = source.document;
    const queues = await this.reviewFiles(key, sessionId, source);
    if (known) {
      const [reviews, drafts] = await Promise.all([
        known.knownSuggestions !== undefined
          ? this.suggestionState(key, sessionId, source, known.knownSuggestions)
          : undefined,
        known.knownDrafts !== undefined
          ? this.draftState(key, sessionId, source, known.knownDrafts)
          : undefined,
      ]);
      if (
        (reviews && reviews.suggestionToken !== known.knownSuggestions) ||
        (drafts?.draftToken !== undefined && drafts.draftToken !== known.knownDrafts)
      )
        throw new MindError('CONFLICT', '请重新选择要删除的小节。');
    }
    const uncertain = queues.files.some((file) =>
      file.batches.some(
        (batch) =>
          queues.ambiguous.has(batch.id) && batch.entries.some((entry) => removed.has(entry.id)),
      ),
    );
    if (queues.damaged || uncertain)
      throw new MindError('SUGGESTION', queues.queueNotice ?? '无法核对待审建议。');
    const affected = queues.allBatches.flatMap((batch) =>
      batch.entries.filter((entry) => removed.has(entry.id)),
    );
    if (affected.length || d.deletedReviewTargets?.length) {
      const previous = new Set(d.deletedReviewTargets);
      const hidden = new Set(affected.map((entry) => entry.id));
      // Drop markers whose original queues have been processed or compacted.
      if (previous.size)
        for (const file of queues.files)
          for (const batch of file.stored)
            for (const entry of batch.entries) if (previous.has(entry.id)) hidden.add(entry.id);
      if (hidden.size) d.deletedReviewTargets = [...hidden];
      else delete d.deletedReviewTargets;
    }
    const observed = [
      ...queues.files.map(({ path, text }) => ({ path, text })),
      { path: queues.metadata.path, text: queues.metadata.raw },
      { path: queues.journal, text: queues.journalText },
    ];
    // Our own writers share the manuscript lock. An older host may replace a side file independently.
    const verify = async () => {
      const unchanged = await Promise.all(
        observed.map(async ({ path, text }) => (await this.disk.read(path)) === text),
      );
      if (unchanged.includes(false)) throw new MindError('CONFLICT', '请重新选择要删除的小节。');
    };
    return { pendingCount: affected.length, verify };
  }
  async deleteSections(
    key: string,
    expected: Version,
    sessionId: string,
    ids: string[],
    known?: KnownReviews,
  ): Promise<DeletionReceipt & { snapshot: Snapshot }> {
    const group = 'delete:' + crypto.randomUUID();
    let receipt: DeletionReceipt;
    const snapshot = await this.transaction(
      key,
      expected,
      sessionId,
      'human',
      async (d, source) => {
        const rows = flatten(d.root);
        const selected = new Set(ids);
        if (
          !selected.size ||
          selected.has(d.root.id) ||
          rows.filter((r) => selected.has(r.node.id)).length !== selected.size
        )
          throw new MindError('CONFLICT', '请重新选择要删除的小节。');
        const roots = selectedRoots(rows, selected);
        const rootIds = roots.map((r) => r.node.id);
        const removed = new Set(
          roots.flatMap((r) => flatten(r.node).map((child) => child.node.id)),
        );
        const { pendingCount, verify } = await this.reviewDeletion(
          key,
          sessionId,
          source,
          removed,
          known,
        );
        const next = applyOperations(
          d.root,
          rootIds.map((id) => ({ type: 'delete', id })),
        );
        this.recordChange(d, next, group, '编辑 / Edit');
        receipt = { group, nodeCount: removed.size, pendingCount, parentId: roots[0].parent!.id };
        return verify;
      },
    );
    return { ...receipt!, snapshot };
  }
  async paste(
    key: string,
    expected: Version,
    sessionId: string,
    target: PasteTarget,
    command: PasteCommand,
    replace?: string,
    consent?: string,
  ) {
    let pending:
      { suggestions: ReviewedBatch[]; key: string; consent: string; count: number } | undefined;
    let receipt: PasteReceipt | undefined;
    const snapshot = await this.transaction(
      key,
      expected,
      sessionId,
      'human',
      async (d, source) => {
        let root = d.root;
        if (replace) {
          const entry = d.history[d.cursor - 1];
          if (
            d.cursor !== d.history.length ||
            !replace.startsWith('paste:') ||
            entry?.id !== replace ||
            !entry.patch
          )
            throw new MindError('CONFLICT', '粘贴之后文稿已改变，请重新粘贴');
          // Rebuild on the tree before this paste. No intermediate undo is published.
          root = applyPatch(root, entry.patch, false);
        }
        function retract() {
          d.root = root;
          d.history.pop();
          d.cursor--;
        }
        if (command.mode === 'retract') {
          if (!replace) return false;
          retract();
          return;
        }
        const node = find(root, target.id);
        const plan = planPaste(node, target.after, command);
        const fields = new Set(
          plan.operations.map((op) => (op.type === 'add' ? 'children' : 'body')),
        );
        // A suggestion can arrive between two client polls without changing the manuscript token.
        const suggestions = await this.suggestions(key, sessionId, source);
        const affected = suggestions.flatMap((b) =>
          b.entries
            .filter(
              (e) =>
                e.id === target.id &&
                (e.field === 'body' || e.field === 'children') &&
                fields.has(e.field),
            )
            .map((e) => [reviewKey(b.id, e.id), e.digest]),
        );
        if (affected.length) {
          const stamp = token(JSON.stringify(affected));
          if (consent !== stamp) {
            pending = { suggestions, key: affected[0][0], consent: stamp, count: affected.length };
            return false;
          }
        }
        const group = replace ?? 'paste:' + crypto.randomUUID();
        const next = applyOperations(root, plan.operations);
        if (replace) retract();
        this.recordChange(d, next, group, '编辑 / Edit');
        receipt = { group, ...plan.receipt };
      },
    );
    return pending ? { pending } : { snapshot, receipt };
  }
  private checkVersion(s: Version, expected: Version) {
    if (s.token !== expected.token || s.revision !== expected.revision)
      throw new MindError('CONFLICT', '文稿已被其他操作更新，请载入最新版本后重试');
  }
  private editableDocument(text: string) {
    const document = parseDocument(text);
    document.history = compactHistory(document.history);
    return document;
  }
  private recordChange(d: MindDocument, next: MindNode, group: string, label: string) {
    const patch = treePatch(d.root, next);
    if (!patch.changes.length) return false;
    const prior = d.history[d.cursor - 1];
    d.history = d.history.slice(0, d.cursor);
    if (prior?.id === group) {
      const before = prior.patch ? applyPatch(d.root, prior.patch, false) : prior.before;
      const combined = treePatch(before, next);
      if (combined.changes.length)
        d.history[d.cursor - 1] = { id: group, label, time: prior.time, patch: combined };
      else d.history.pop();
    } else d.history.push({ id: group, label, time: new Date().toISOString(), patch });
    d.cursor = d.history.length;
    d.root = next;
    return true;
  }
  async undo(
    key: string,
    expected: Version,
    sessionId: string,
    redo = false,
    aiOnly = false,
    reopenStructure = false,
  ) {
    const restored = await this.serial(key, async () => {
      this.assertWrite(key, sessionId, 'human');
      const source = await this.read(key);
      this.checkVersion(source, expected);
      const { document } = source;
      if (!redo && !document.history[document.cursor - 1]?.id.startsWith('structure:')) return;
      const history = this.structureHistory(key, sessionId, document.id);
      const commit = await this.prepare(key, source.text, sessionId);
      const image = await history.restore(source.text, redo, reopenStructure);
      if (!image) return;
      const { text, reviews } = image;
      const target = parseDocument(text);
      if (target.id !== document.id)
        throw new MindError('HISTORY_CONFLICT', '结构采用的原件不属于该文稿。');
      const queues = await this.reviewFiles(key, sessionId, source);
      if (queues.damaged) throw new MindError('SUGGESTION', queues.queueNotice ?? '待审文件损坏');
      if (reviews) {
        const saved = [...reviews.primary, ...reviews.deferred];
        if (pendingBatches(saved, document.lastAdoption, document.additionalAdoptions).length)
          throw new MindError('HISTORY_CONFLICT', '保存的待审组与本次采用记录不符。');
        const batches = new Set(saved.map((b) => b.id));
        const copies = queues.files.map((file) => file.stored.filter((b) => batches.has(b.id)));
        if (mergeBatches([...copies, saved]).conflicts.size)
          throw new MindError('CONFLICT', '待审组的另一份记录已改变，请核对后再撤销。');
      }
      const live = new Set(flatten(target.root).map(({ node }) => node.id));
      const removed = new Set(
        flatten(document.root)
          .map(({ node }) => node.id)
          .filter((id) => !live.has(id)),
      );
      // A reopened group is satisfied by its own redo. Other waiting groups still protect their nodes.
      const remaining = redo
        ? pendingBatches(queues.allBatches, target.lastAdoption, target.additionalAdoptions)
        : queues.allBatches;
      const pending = remaining.some((batch) =>
        batch.entries.some(
          (entry) =>
            removed.has(entry.id) ||
            (entry.field === 'structure' && entry.patch.changes.some((c) => removed.has(c.id))),
        ),
      );
      if (pending)
        throw new MindError('CONFLICT', '撤销或重做会移除新的待审稿所在节点，请先处理这些建议。');
      // Compact the departing manuscript's receipts on redo as well: a second
      // redo replaces its predecessor's lastAdoption and would expose it again.
      for (const file of queues.files) {
        // Undo from the review summary exposes the same stored, host-validated receipt again.
        // Global history retains its original behaviour, including on archived clients.
        const reopen =
          !redo &&
          reopenStructure &&
          (file === queues.structure || file === queues.structureDeferred);
        let left = file.stored;
        if (reopen) {
          // Later adoptions and chapter-bulk compaction may have retired these
          // entries. The current manuscript's receipts mask them until commit,
          // so a failed write can be retried without publishing half a group.
          const saved = file === queues.structure ? reviews?.primary : reviews?.deferred;
          if (saved?.length) {
            const restored = mergeBatches([file.stored, saved]);
            left = restored.batches;
          }
        } else
          left = pendingBatches(file.stored, document.lastAdoption, document.additionalAdoptions);
        if (left !== file.stored) file.text = await this.saveSuggestions(file, left, sessionId);
      }
      const latest = await Promise.all(
        queues.files.map(async (file) => (await this.disk.read(file.path)) === file.text),
      );
      if (latest.includes(false)) throw new MindError('CONFLICT', '待审队列已经改变，请重新核对。');
      await commit(text);
      this.cache.delete(key);
      return this.historySnapshot(key, sessionId, {
        document: target,
        revision: target.revision,
        token: token(text),
        text,
      });
    });
    if (restored) return { ...restored, redoneDeletion: undefined };
    let redoneDeletion: Pick<DeletionReceipt, 'nodeCount' | 'pendingCount'> | undefined;
    const snapshot = await this.transaction(
      key,
      expected,
      sessionId,
      'human',
      async (d, source) => {
        const h = d.history[redo ? d.cursor : d.cursor - 1];
        if (!h || (aiOnly && h.label !== 'AI'))
          throw new MindError('HISTORY', '没有可撤销的对应修改');
        if (isRenumberStep(h) && d.originalNumbering) {
          if (!d.originalRenumberWarning)
            throw new MindError('HISTORY_CONFLICT', '缺少原稿编号记录，无法恢复编号。');
          if (redo) delete d.originalNumbering.irregular;
          else d.originalNumbering.irregular = d.originalRenumberWarning;
          d.cursor += redo ? 1 : -1;
          return;
        }
        let review;
        if (redo && h.id.startsWith('delete:') && h.patch) {
          const removed = new Set(
            h.patch.changes.filter((c) => c.before && !c.after).map((c) => c.id),
          );
          review = await this.reviewDeletion(key, sessionId, source, removed);
          redoneDeletion = { nodeCount: removed.size, pendingCount: review.pendingCount };
        }
        d.root = h.patch
          ? applyPatch(d.root, h.patch, redo)
          : structuredClone(redo ? h.after : h.before);
        d.cursor += redo ? 1 : -1;
        return foldHistory(h) ? foldChange : review?.verify;
      },
    );
    return { ...snapshot, redoneDeletion };
  }
  async decide(
    key: string,
    expected: Version,
    sessionId: string,
    batchId: string,
    reviewed: ReviewReceipt[],
    adopt: boolean,
    edit?: SuggestionEdit,
    entireBatch = false,
  ) {
    return this.serial(key, async () => {
      this.assertWrite(key, sessionId, 'human');
      const snapshot = await this.read(key);
      this.checkVersion(snapshot, expected);
      const queues = await this.reviewFiles(key, sessionId, snapshot);
      const batch = queues.batches.find((b) => b.id === batchId);
      const receipts = new Map(reviewed.map((r) => [r.id, r.digest]));
      const entries = batch?.entries.filter((e) => receipts.has(e.id)) ?? [];
      if (
        !entries.length ||
        (entireBatch && entries.length !== batch?.entries.length) ||
        new Set(entries.map((e) => e.id)).size !== receipts.size ||
        receipts.size !== reviewed.length
      )
        throw new MindError('SUGGESTION', '该条建议已处理，请刷新建议列表');
      if (entries.some((entry) => token(JSON.stringify(entry)) !== receipts.get(entry.id)))
        throw new MindError('CONFLICT', '待审建议的内容已经改变，请重新核对后再处理');
      const hand = queues.metadata.drafts.filter(
        (r) => r.batchId === batchId && receipts.has(r.id),
      );
      if (
        hand.some(
          (r) =>
            r.value !== undefined && (!adopt || JSON.stringify(edit) !== JSON.stringify(r.value)),
        )
      )
        throw changedDraft();
      return this.commitDecision(
        key,
        sessionId,
        snapshot,
        queues,
        new Map([[batchId, entries]]),
        adopt,
        edit,
      );
    });
  }
  async decideBulk(
    key: string,
    expected: Version,
    sessionId: string,
    targets: BulkTarget[],
    adopt: boolean,
    signal?: AbortSignal,
  ) {
    let reviewed = targets;
    // A revision owns the manuscript until its turn ends. Retain the exact clicked
    // receipts and exclusions, then recheck the others without holding the serial queue.
    const attempt = () =>
      this.serial(key, async () => {
        signal?.throwIfAborted();
        const snapshot = await this.read(key);
        this.checkVersion(snapshot, expected);
        const queues = await this.reviewFiles(key, sessionId, snapshot);
        const revisions = this.revising(key);
        const { accepted, skipped, exclusions } = planBulkReview(
          snapshot.document.root,
          queues.batches.filter((b) => !queues.ambiguous.has(b.id)),
          reviewed,
          queues.metadata.drafts,
          revisions,
          (entry) => token(JSON.stringify(entry)),
        );
        const handled = [...accepted.values()].reduce((sum, entries) => sum + entries.length, 0);
        if (!handled) return { snapshot, decision: { handled, skipped } };
        const owner = [...this.protections.values()].find(
          (p) => p.scope.key === key && p.scope.revisions && this.scopes.has(p.scope.sessionId),
        );
        if (owner && !owner.scope.cancelled && !owner.unlocked.signal.aborted) {
          reviewed = reviewed.map((r) => ({
            ...r,
            skip: exclusions.get(reviewKey(r.batchId, r.id)),
          }));
          return { wait: once(owner.unlocked.signal, 'abort', { signal }) };
        }
        this.assertWrite(key, sessionId, 'human');
        const saved = await this.commitDecision(
          key,
          sessionId,
          snapshot,
          queues,
          accepted,
          adopt,
          undefined,
          signal,
        );
        return { snapshot: saved, decision: { handled, skipped } };
      });
    for (;;) {
      const result = await attempt();
      if (result.snapshot) return result;
      await result.wait;
    }
  }
  private async commitDecision(
    key: string,
    sessionId: string,
    snapshot: Snapshot,
    queues: Awaited<ReturnType<DocumentStore['reviewFiles']>>,
    groups: Map<string, Suggestion[]>,
    adopt: boolean,
    edit?: SuggestionEdit,
    signal?: AbortSignal,
  ) {
    const receipts = Array.from(groups, ([batchId, entries]) => ({
      batchId,
      ids: entries.map((e) => e.id),
    }));
    const keys = new Set(receipts.flatMap((r) => r.ids.map((id) => reviewKey(r.batchId, id))));
    const sources = queues.files.filter((file) =>
      file.batches.some((b) => b.entries.some((e) => keys.has(reviewKey(b.id, e.id)))),
    );
    const handFile = queues.metadata;
    const clearDrafts = async () => {
      const drafts = handFile.drafts.filter((r) => !keys.has(reviewKey(r.batchId, r.id)));
      if (drafts.length === handFile.drafts.length && ![...keys].some((k) => handFile.editions[k]))
        return;
      const editions = { ...handFile.editions };
      keys.forEach((k) => delete editions[k]);
      try {
        await this.disk.write(
          handFile.path,
          JSON.stringify({ drafts, editions }),
          handFile.raw,
          sessionId,
        );
      } catch {
        // The queue decision already committed. Orphan metadata grants no access.
      }
    };
    const verifyDecision = async () => {
      signal?.throwIfAborted();
      if (handFile.raw !== (await this.disk.read(handFile.path))) throw changedDraft();
      if (snapshot.text !== (await this.disk.read(key)))
        throw new MindError('CONFLICT', '主稿已更新，请重新核对建议。');
    };
    const dismiss = async () => {
      for (const file of sources)
        await this.saveSuggestions(
          file,
          pendingBatches(file.stored, receipts[0], receipts.slice(1)),
          sessionId,
          undefined,
          signal,
          verifyDecision,
          true,
        );
      await clearDrafts();
      return snapshot;
    };
    if (!adopt) return dismiss();
    const entries = [...groups.values()].flat();
    const structured = entries.filter((entry) => entry.field === 'structure');
    if (structured.length && edit !== undefined)
      throw new MindError('SUGGESTION', '请整组采用或放弃结构建议。');
    const operations = adoptionOperations(
      snapshot.document.root,
      entries.filter((e) => e.field !== 'structure'),
      edit,
    );
    let next = snapshot.document.root;
    for (let start = 0; start < operations.length; start += 1000)
      next = applyOperations(next, operations.slice(start, start + 1000));
    for (const entry of structured) {
      try {
        next = applyStructure(next, entry);
      } catch {
        throw new MindError('CONFLICT', '生成建议后，相关节点已经改变。请重新核对整组结构。');
      }
    }
    const d = this.editableDocument(snapshot.text);
    const exactUndo = sources.some(
      (file) => file === queues.structure || file === queues.structureDeferred,
    );
    const pendingOutsideDecision = queues.allBatches.some((batch) =>
      batch.entries.some(
        (other) =>
          !keys.has(reviewKey(batch.id, other.id)) &&
          structured.some((entry) => structureOverlaps(entry, other)),
      ),
    );
    if (pendingOutsideDecision)
      throw new MindError('CONFLICT', '结构组涉及其他待审稿，请先核对重叠建议。');
    const groupId = (exactUndo ? 'structure:' : '') + crypto.randomUUID();
    if (!this.recordChange(d, next, groupId, 'AI')) return dismiss();
    const commit = await this.prepare(key, snapshot.text, sessionId);
    await this.protectOriginals(key, sessionId, snapshot.text, d, sources);
    for (const file of queues.files) {
      if (file.corrupt) continue;
      const pending = pendingBatches(file.stored, d.lastAdoption, d.additionalAdoptions);
      if (pending !== file.stored) {
        file.text = await this.saveSuggestions(file, pending, sessionId);
        file.stored = pending;
      } else if (file.text !== (await this.disk.read(file.path)))
        throw new MindError('CONFLICT', '待审建议已被其他程序修改');
    }
    await verifyDecision();
    d.lastAdoption = receipts[0];
    if (receipts.length > 1) d.additionalAdoptions = receipts.slice(1);
    else delete d.additionalAdoptions;
    const saved = await this.save(
      key,
      sessionId,
      exactUndo
        ? async (text, check, abort) => {
            const included = (file: SuggestionFile) =>
              file.batches.flatMap((batch) => {
                const entries = batch.entries.filter((entry) =>
                  keys.has(reviewKey(batch.id, entry.id)),
                );
                return entries.length ? [{ ...batch, entries }] : [];
              });
            await this.structureHistory(key, sessionId, d.id).record(snapshot.text, text, {
              primary: included(queues.structure),
              deferred: included(queues.structureDeferred),
            });
            await verifyDecision();
            await commit(text, check, abort);
          }
        : commit,
      d,
      () => signal?.throwIfAborted(),
      signal,
    );
    // Archived hosts understand the first receipt. Compact the others after the guarded commit.
    // If interrupted, the optional receipts still cover the entire chapter on the next open.
    if (d.additionalAdoptions) {
      try {
        for (const file of sources) {
          const pending = pendingBatches(file.stored, undefined, d.additionalAdoptions);
          if (pending !== file.stored) await this.saveSuggestions(file, pending, sessionId);
        }
      } catch (error) {
        throw new MindError(
          'SUGGESTION',
          '本次采用已写入主稿，可一步撤销。待审文件整理未完成，回退版本前请保留主稿和 .mindwrite/。' +
            (error instanceof Error ? ' ' + error.message : ''),
        );
      }
    }
    await clearDrafts();
    return saved;
  }
  async setProfile(
    key: string,
    expected: Version,
    sessionId: string,
    documentType: DocumentType,
    numberingScheme: Numbering,
  ) {
    return this.transaction(key, expected, sessionId, 'human', (d) => {
      if (d.originalNumbering)
        throw new MindError('PROFILE', '请先确认转为智能整理，再切换文种或编号。');
      if (d.documentType === documentType && d.numberingScheme === numberingScheme) return false;
      d.documentType = documentType;
      d.numberingScheme = numberingScheme;
    });
  }
  async renumberOriginal(key: string, expected: Version, sessionId: string) {
    return this.transaction(key, expected, sessionId, 'human', (d) => {
      if (!d.originalNumbering?.irregular) return false;
      d.originalRenumberWarning = d.originalNumbering.irregular;
      d.history.splice(d.cursor, Infinity, {
        id: renumberStepId,
        label: '按原写法重排 / Renumber',
        time: new Date().toISOString(),
        patch: { rootId: d.root.id, changes: [] },
      });
      d.cursor++;
      delete d.originalNumbering.irregular;
    });
  }
  async convertOriginal(key: string, expected: Version, sessionId: string) {
    return this.transaction(key, expected, sessionId, 'human', async (d, source) => {
      if (!d.originalNumbering) return false;
      if (this.disk.backups) {
        const fileKey = await this.disk.backups.fileKey(key, sessionId, d.id);
        await this.copy(fileKey, source.text, sessionId);
      }
      // Detect against the current document, including edits made since import.
      // Preserve the original token index so existing undo entries and queued
      // title edits still refer to the same underlying strings.
      const headings = numberedTitles(d.root, profileFor(d));
      const evidence: ImportParagraphEvidence[] = [...headings.values()].map((h, i) => ({
        paragraph: i + 1,
        text: h.heading,
        nodeId: h.id,
        kind: 'heading',
        evidence: h.depth ? 'explicit-heading' : 'document-title',
        numbering: h.prefix ? readMarker(h.prefix) : undefined,
      }));
      const analysis = analyzeImportNumbering(
        d.root,
        evidence,
        d.importNumbering?.prefixes ?? {},
        d.root.title,
        d.sourceFile?.path.split(/[\\/]/u).at(-1) ?? '',
      );
      d.documentType = analysis.detection.documentType;
      d.numberingScheme = analysis.detection.numberingScheme;
      d.importNumbering = analysis.importNumbering;
      // Conversion retires numbering-only steps. Ordinary edits remain undoable.
      d.cursor -= d.history.slice(0, d.cursor).filter(isRenumberStep).length;
      d.history = d.history.filter((h) => !isRenumberStep(h));
      delete d.originalRenumberWarning;
      delete d.originalNumbering;
    });
  }
  async setExpansion(
    key: string,
    expected: Version,
    sessionId: string,
    expansion: MindDocument['expansionDefault'],
  ) {
    return this.transaction(key, expected, sessionId, 'human', (d) => {
      if ((d.expansionDefault ?? 'one') === expansion) return false;
      d.expansionDefault = expansion;
    });
  }
  private async transaction(
    key: string,
    expected: Version,
    sessionId: string,
    actor: 'human' | 'ai',
    mutate: (d: MindDocument, source: Snapshot) => MutationResult | Promise<MutationResult>,
    authorization?: { scope?: Scope; signal: AbortSignal },
  ): Promise<Snapshot> {
    return this.serial(key, async () => {
      const check = () => {
        authorization?.signal.throwIfAborted();
        if (authorization?.scope?.cancelled)
          throw new MindError('CANCELLED', '本次 AI 操作已取消，未执行后续写入');
        if (this.assertWrite(key, sessionId, actor) && actor === 'ai')
          throw new MindError('LOCKED', '选区任务只允许暂存建议');
      };
      check();
      const previous = await this.disk.read(key);
      const protection = this.protections.get(sessionId);
      if (protection && (await this.verifyProtected(protection, { text: previous })))
        throw new MindError('INTEGRITY', this.alerts.get(sessionId)!.message);
      if (previous === undefined) throw new MindError('NOT_FOUND', '导图不存在');
      const d = this.editableDocument(previous);
      this.checkVersion({ revision: d.revision, token: token(previous) }, expected);
      const source = { document: d, revision: d.revision, token: expected.token, text: previous };
      const change = await mutate(d, source);
      if (change === false) return source;
      check();
      const commit = await this.prepare(key, previous, sessionId);
      await this.protectOriginals(key, sessionId, previous, d);
      if (typeof change === 'function') await change();
      return this.save(
        key,
        sessionId,
        commit,
        d,
        check,
        authorization?.signal,
        change === foldChange ? expected.token : undefined,
      );
    });
  }
  private async save(
    key: string,
    sessionId: string,
    commit: Commit,
    d: MindDocument,
    check?: () => void,
    signal?: AbortSignal,
    previousFoldToken?: string,
  ) {
    const last = d.history.at(-1);
    const removed = trimHistory(
      d.history,
      last?.label === foldLabel ||
        !!last?.id.startsWith('paste:') ||
        !!last?.id.startsWith('delete:') ||
        (!!d.lastAdoption && last?.label === 'AI'),
    );
    d.cursor = Math.max(0, d.cursor - removed);
    if (d.originalRenumberWarning && !d.history.some(isRenumberStep))
      delete d.originalRenumberWarning;
    if (removed) d.historyLimited = true;
    if (d.deletedReviewTargets?.length) {
      // A restored target needs its marker only while a previous reader could redo that deletion.
      const live = new Set(flatten(d.root).map((r) => r.node.id));
      for (const h of d.history.slice(d.cursor))
        for (const c of h.patch?.changes ?? []) if (c.before && !c.after) live.delete(c.id);
      d.deletedReviewTargets = d.deletedReviewTargets.filter((id) => !live.has(id));
      if (!d.deletedReviewTargets.length) delete d.deletedReviewTargets;
    }
    d.revision++;
    const text = JSON.stringify(d, null, 2) + '\n';
    const nextToken = token(text);
    if (previousFoldToken) await this.prepareFoldQuotes?.(key, previousFoldToken, nextToken);
    this.cache.delete(key);
    try {
      await commit(text, check, signal);
    } catch (error) {
      if (!(error instanceof MindError && error.code === 'WRITE_UNVERIFIED')) throw error;
      let recovery = '请保留本地草稿，并检查首次覆盖备份。';
      if (this.disk.backups && d.backupReceipt073) {
        try {
          const copy = await this.copy(d.backupReceipt073.fileKey, text, sessionId);
          recovery = `本次待保存的完整文稿已恢复到 .mindwrite/backups/${this.copyName(copy)}。`;
        } catch {
          // Do not report a recovery file unless it was verified.
        }
      }
      const message = '保存告警：' + error.message + ' 已保留磁盘现场。' + recovery;
      const alert = { id: crypto.randomUUID(), kind: 'failed' as const, message };
      this.alerts.set(sessionId, alert);
      this.onIntegrityAlert?.(sessionId, alert);
      throw new MindError('WRITE_UNVERIFIED', message);
    }
    return { document: d, revision: d.revision, token: nextToken, text };
  }
}
