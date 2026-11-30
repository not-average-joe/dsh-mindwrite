import { creationParent } from './creation-request.ts';
import {
  documentTypes,
  numberingSchemes,
  profileFor,
  type SourceFile,
} from './document-profile.ts';
import { freezeWord, originalExport, originalTableRows } from './host/original-export.ts';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { manuscriptSource } from './manuscript-source.ts';
import { importMarkdownDetailed } from './import.ts';
import { readableError } from './host/errors.ts';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-system-prompt';
import type {} from '@deepseek-ai/dsh-fs';
import type {} from '@deepseek-ai/dsh-client-connection';
import type {} from '@deepseek-ai/dsh-session-persistence';
import type {} from '@deepseek-ai/dsh-sandbox-policy';
import { z } from 'zod';
import { scopeModel, authorizeScopes, fieldForMode } from './selection-scope.ts';
import { MindError, maxWritingInstruction, operationSchema, type Scope } from './model.ts';
import { fullText, markdown } from './format.ts';
import { exportDocx, exportRevisionDocx, importDocxDetailed } from './office.ts';
import { createFiles, ImportNameConflict, snapshotView as view } from './host/files.ts';
import { registerTools, versionFields } from './host/tools.ts';
import { scopeKindSchema, quoteScheme, registerQuotes } from './host/quotes.ts';
import { createScopeLock } from './host/scope-lock.ts';
import { WRITING_PROMPT } from './host/prompt.ts';
import { bulkTargetSchema, editsSchema } from './suggestions.ts';
import { exportCheck } from './export-check.ts';
import { documentHealth, healthFixes } from './health.ts';
import { treePatch } from './history.ts';
import type { Snapshot } from './store.ts';
import { pasteTextLimit } from './paste-tree.ts';
import { revisionRows } from './revisions.ts';

export const name = 'mindwrite';
export const inject = [
  'loader',
  'tools',
  'systemPrompt',
  'agents',
  'sessions',
  'sessionProjections',
  'storageDomain',
  'sessionPersistence',
  'sessionQuery',
  'fs',
  'sandboxPolicy',
  'connection',
  'webServer',
];
const common = z.object({
  sessionId: z.string().min(1).max(160),
  path: z.string().max(1000).optional(),
});
const reviewPin = common.extend({
  ...versionFields,
  batchId: z.string(),
  id: z.string(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  draftStamp: z.string().optional(),
});
const expansion = z.enum(['one', 'articles', 'unlimited']);
const modes = z.enum(numberingSchemes);

function scopeView(scope: Scope) {
  return {
    mode: scope.mode,
    ids: scope.ids,
    creatingParentId: creationParent(
      scope.mode,
      scope.instruction,
      scope.mode === 'expand' ? scope.ids : (scope.structureIds ?? []),
    ),
    ...(scope.paragraphs?.length && {
      paragraphs: scope.paragraphs.map(({ nodeId, ordinal }) => ({ nodeId, ordinal })),
    }),
  };
}

export function apply(ctx: Context) {
  const files = createFiles(ctx);
  ctx.on('session/disposed', (session) => files.forgetWorkspace(session.id));
  const { store, workspace, keyOf, currentPath, setCurrent, create } = files;
  const scopeLock = createScopeLock(ctx, files);
  const quotes = registerQuotes(ctx, files, scopeLock);
  registerTools(ctx, files, quotes);
  ctx.effect(() =>
    ctx.systemPrompt.section({ name: 'mindwrite', order: 3100, text: WRITING_PROMPT }),
  );
  async function rpc(endpoint: string, payload: unknown, signal: AbortSignal): Promise<unknown> {
    const a = common.parse(payload);
    const { sessionId } = a;
    await workspace(sessionId);
    signal.throwIfAborted();
    if (endpoint === 'state') {
      const q = common
        .extend({
          known: z.string().optional(),
          knownPath: z.string().optional(),
          knownSuggestions: z.string().optional(),
          knownDrafts: z.string().optional(),
          knownProgress: z.string().optional(),
        })
        .parse(payload);
      const boundPath = await currentPath(sessionId);
      const path = q.path ?? boundPath;
      const integrity = await store.verifyScope(sessionId);
      const available = await files.files(sessionId);
      if (!path) return { files: available, snapshot: null, locked: false };
      const { key } = await keyOf(sessionId, path);
      const protectedScope = store.scopes.get(sessionId);
      if (protectedScope?.key === key && integrity?.kind === 'failed')
        return {
          files: available,
          locked: true,
          scope: scopeView(protectedScope),
          alert: integrity,
        };
      let s: Snapshot;
      try {
        s = await store.read(key);
      } catch (error) {
        if ((error as MindError).code === 'NOT_FOUND' && protectedScope?.key !== key) {
          const removedTitle = files.removedTitleOf(key, path);
          if (boundPath === path) {
            await files.clearCurrent(sessionId, true);
            quotes.forget(sessionId);
          }
          await files.invalidateFiles(sessionId);
          return {
            files: await files.files(sessionId),
            snapshot: null,
            locked: false,
            removedPath: path,
            removedTitle,
          };
        }
        throw error;
      }
      const [queue, drafts, snapshot] = await Promise.all([
        store.suggestionState(key, sessionId, s, q.knownSuggestions),
        store.draftState(key, sessionId, s, q.knownDrafts),
        q.known === s.token && (!q.knownPath || q.knownPath === path)
          ? undefined
          : store.historySnapshot(key, sessionId, s).then((saved) => view(saved, path)),
      ]);
      // Publication and turn completion can run during the disk reads above.
      // Sample the real write lock at the same point as the outgoing receipt.
      const scope = store.scopes.get(sessionId);
      const active = scope?.key === key ? scopeView(scope) : null;
      return {
        ...queue,
        ...drafts,
        revising: store.revising(key).map(({ batchId, id }) => ({ batchId, id })),
        files: available,
        snapshot,
        locked: !!scope,
        // The pathless tab-discovery poll only needs the active file.
        progress:
          active && q.path ? store.generationProgress(sessionId, key, q.knownProgress) : undefined,
        scope: active,
        alert: store.alerts.get(sessionId) ?? null,
      };
    }
    if (endpoint === 'close') {
      if (store.scopes.has(sessionId))
        throw new MindError('LOCKED', 'AI 改写进行中，完成后方可关闭当前文稿。');
      await files.clearCurrent(sessionId);
      quotes.forget(sessionId);
      await files.invalidateFiles(sessionId);
      return { files: await files.files(sessionId), snapshot: null, locked: false };
    }
    if (endpoint === 'remove') {
      const q = common.extend(versionFields).parse(payload);
      const removed = await files.removeFile(sessionId, a.path, q, signal);
      quotes.forget(sessionId);
      return {
        ...removed,
        files: await files.files(sessionId),
        snapshot: null,
        locked: false,
      };
    }
    if (endpoint === 'create') {
      const q = common
        .extend({ title: z.string().min(1), filename: z.string().optional() })
        .parse(payload);
      const result = await create(sessionId, q.title, q.filename, []);
      quotes.forget(sessionId);
      return result;
    }
    const source = endpoint === 'workspace-file' ? manuscriptSource(a.path ?? '') : undefined;
    if (endpoint === 'workspace-file' && !source)
      throw new MindError('FILE', '请选择 Word、Markdown 或导图文稿。');
    if (endpoint === 'select' || source === 'document') {
      const target = source ? await files.workspacePath(a.path!, sessionId) : a.path;
      const { key, path } = await keyOf(sessionId, target);
      const s = await store.read(key);
      const changed = (await currentPath(sessionId)) !== path;
      if (changed && store.scopes.has(sessionId))
        throw new MindError('LOCKED', '请先结束当前选区任务再切换文稿。');
      await setCurrent(sessionId, path);
      if (changed) quotes.forget(sessionId);
      return view(await store.historySnapshot(key, sessionId, s), path);
    }
    if (endpoint === 'import' || source) {
      const options = common
        .extend({
          importMode: z.enum(['original', 'smart']).default('original'),
          askOnConflict: z.boolean().optional(),
        })
        .parse(payload);
      if (store.scopes.has(sessionId))
        throw new MindError('SCOPE_VIOLATION', '请先结束当前选区任务再导入文稿。');
      let filename: string, sourcePath: string, bytes: Buffer;
      if (source) {
        const target = await files.resolveTarget(sessionId, a.path!);
        const resolved = ctx.fs.processPath(target);
        if (manuscriptSource(resolved) !== source)
          throw new MindError('FILE', '文件位置或类型已经改变。');
        filename = basename(resolved);
        sourcePath = await files.workspacePath(resolved, sessionId);
        bytes = Buffer.from(await ctx.fs.readBytes(target, signal, 21_000_000));
      } else {
        const q = common
          .extend({
            filename: z.string().min(1).max(1000),
            content: z.string().max(28000000),
            contentEncoding: z.literal('base64').optional(),
            sourcePath: z.string().min(1).max(1000).optional(),
          })
          .parse(payload);
        filename = q.filename;
        sourcePath = q.sourcePath ?? filename;
        bytes = Buffer.from(
          q.content,
          q.contentEncoding ?? (/\.docx$/i.test(filename) ? 'base64' : 'utf8'),
        );
      }
      const title = filename.replace(/\.(md|docx)$/i, '');
      const sourceFile: SourceFile = {
        path: sourcePath,
        location: source ? 'workspace' : 'upload',
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      const imported = /\.docx$/i.test(filename)
        ? await importDocxDetailed(bytes, title, options.importMode)
        : importMarkdownDetailed(
            new TextDecoder('utf-8', { fatal: true }).decode(bytes),
            title,
            options.importMode,
          );
      signal.throwIfAborted();
      try {
        const result = await files.importFile(
          sessionId,
          imported.root.title,
          imported,
          !!source && options.askOnConflict,
          sourceFile,
          imported.originalNumbering && imported.report.source === 'docx'
            ? () => freezeWord(files, sessionId, bytes, imported)
            : undefined,
        );
        quotes.forget(sessionId);
        return result;
      } catch (error) {
        if (error instanceof ImportNameConflict) return { existingPath: error.existingPath };
        throw error;
      }
    }
    const { key, path } = await keyOf(sessionId, a.path);
    if (endpoint === 'original-tables') {
      const { document } = await store.read(key);
      return { id: document.id, rows: await originalTableRows(files, sessionId, document) };
    }
    if (endpoint === 'review-quote') {
      const q = reviewPin
        .extend({
          scheme: quoteScheme.optional(),
          fresh: z.boolean().optional(),
          readOnly: z.boolean().optional(),
        })
        .parse(payload);
      return quotes.issueReview(sessionId, key, path, q, q, q.scheme, q.readOnly);
    }
    if (endpoint === 'review-draft') {
      const q = reviewPin
        .extend({ value: editsSchema.optional(), baseDigest: reviewPin.shape.digest.optional() })
        .parse(payload);
      return store.setReviewDraft(key, sessionId, q, q, q.value, q.baseDigest);
    }
    if (endpoint === 'quote' || endpoint === 'reference') {
      const q = common
        .extend({
          ...versionFields,
          nodeId: z.string().min(1),
          scheme: quoteScheme.optional(),
          paragraph: z.number().int().positive().optional(),
          fresh: z.boolean().optional(),
          scopeKind: scopeKindSchema.optional(),
          anchors: z.array(z.string()).max(3000).optional(),
        })
        .parse(payload);
      if (endpoint === 'reference')
        return quotes.reference(sessionId, key, q, q.nodeId, q.scheme, q.paragraph);
      return quotes.issue(sessionId, key, path, q, q.nodeId, q.scheme, q.paragraph);
    }
    if (endpoint === 'quote-state') {
      const q = common
        .extend({
          codes: z.array(z.string().regex(/^(?:[A-Z2-9]{8}|[a-f0-9]{24}|[a-f0-9]{32})$/)).max(3000),
        })
        .parse(payload);
      return quotes.resolve(sessionId, key, q.codes);
    }
    if (endpoint === 'ai-history') {
      const { document } = await store.read(key);
      return document.history
        .slice(0, document.cursor)
        .filter((entry) => entry.label === 'AI')
        .reverse()
        .map((entry) => ({
          id: entry.id,
          time: entry.time,
          changes: (entry.patch ?? treePatch(entry.before, entry.after)).changes
            .filter((change) => change.after)
            .map(({ id, before, after }) => ({
              id,
              title: after!.title,
              fields: (['title', 'body', 'note'] as const)
                .filter((field) => (before?.[field] ?? '') !== (after![field] ?? ''))
                .map((field) => ({
                  field,
                  before: before?.[field] ?? '',
                  after: after![field] ?? '',
                })),
            }))
            .filter((change) => change.fields.length),
        }));
    }
    if (endpoint === 'manuscript') {
      const version = common.extend(versionFields).parse(payload);
      const s = await store.read(key);
      if (s.token !== version.token || s.revision !== version.revision)
        throw new MindError('CONFLICT', '文稿已更新，请重新另存');
      return { text: s.text };
    }
    if (endpoint === 'change') {
      const q = common
        .extend({ ...versionFields, operations: z.array(operationSchema) })
        .parse(payload);
      return view(await store.change(key, q, sessionId, 'human', q.operations), path);
    }
    async function withReviews(s: Snapshot, keyName: 'deletionReviews' | 'historyReviews') {
      const snapshot = view(s, path);
      try {
        return { ...snapshot, [keyName]: await store.suggestionState(key, sessionId, s) };
      } catch {
        // The manuscript write succeeded. The regular state poll retries an unavailable review list.
        return snapshot;
      }
    }
    if (endpoint === 'delete-sections') {
      const q = common
        .extend({
          ...versionFields,
          ids: z.array(z.string()).min(1).max(3000),
          knownSuggestions: z.string().optional(),
          knownDrafts: z.string().optional(),
        })
        .parse(payload);
      const { snapshot, ...receipt } = await store.deleteSections(key, q, sessionId, q.ids, q);
      return { ...receipt, snapshot: await withReviews(snapshot, 'deletionReviews') };
    }
    if (endpoint === 'paste') {
      const text = z.string().max(pasteTextLimit),
        title = z.string().min(1).max(500);
      const q = common
        .extend({
          ...versionFields,
          id: z.string(),
          after: z.number().int().nonnegative().optional(),
          replace: z.string().optional(),
          consent: z.string().optional(),
          command: z.discriminatedUnion('mode', [
            z.object({ mode: z.literal('auto'), text, copiedTitle: title.optional() }),
            z.object({ mode: z.literal('body'), text }),
            z.object({ mode: z.literal('section'), title, text }),
            z.object({ mode: z.literal('retract') }),
          ]),
        })
        .parse(payload);
      const result = await store.paste(key, q, sessionId, q, q.command, q.replace, q.consent);
      return result.pending
        ? { pending: result.pending }
        : { snapshot: view(result.snapshot!, path), receipt: result.receipt };
    }
    if (endpoint === 'undo') {
      const q = common
        .extend({
          ...versionFields,
          redo: z.boolean().optional(),
          aiOnly: z.boolean().optional(),
          reopenStructure: z.boolean().optional(),
        })
        .parse(payload);
      const s = await store.undo(key, q, sessionId, q.redo, q.aiOnly, q.reopenStructure);
      const d = s.document;
      const step = d.history[q.redo ? d.cursor - 1 : d.cursor];
      if (q.reopenStructure || (q.redo && step?.id.startsWith('structure:')))
        return { ...(await withReviews(s, 'historyReviews')), redoneDeletion: s.redoneDeletion };
      return step?.id.startsWith('delete:')
        ? { ...(await withReviews(s, 'deletionReviews')), redoneDeletion: s.redoneDeletion }
        : view(s, path);
    }
    if (endpoint === 'suggestion-bulk') {
      const q = common
        .extend({
          ...versionFields,
          targets: z.array(bulkTargetSchema).min(1),
          adopt: z.boolean(),
        })
        .parse(payload);
      const { snapshot, decision } = await store.decideBulk(
        key,
        q,
        sessionId,
        q.targets,
        q.adopt,
        signal,
      );
      await files.invalidateFiles(sessionId);
      return {
        snapshot: view(snapshot, path),
        decision,
        ...(await store.suggestionState(key, sessionId, snapshot)),
      };
    }
    if (endpoint === 'suggestion') {
      const q = common
        .extend({
          ...versionFields,
          batchId: z.string(),
          reviewed: z
            .array(z.object({ id: z.string(), digest: z.string().regex(/^[a-f0-9]{64}$/) }))
            .min(1)
            .max(3000),
          adopt: z.boolean(),
          edit: editsSchema.optional(),
          entireBatch: z.boolean().optional(),
        })
        .parse(payload);
      const s = await store.decide(
        key,
        q,
        sessionId,
        q.batchId,
        q.reviewed,
        q.adopt,
        q.edit,
        q.entireBatch,
      );
      await files.invalidateFiles(sessionId);
      return { snapshot: view(s, path), ...(await store.suggestionState(key, sessionId, s)) };
    }
    if (endpoint === 'original-renumber' || endpoint === 'original-convert') {
      const q = common.extend(versionFields).parse(payload);
      const next =
        endpoint === 'original-renumber'
          ? await store.renumberOriginal(key, q, sessionId)
          : await store.convertOriginal(key, q, sessionId);
      return view(next, path);
    }
    if (endpoint === 'profile') {
      const q = common
        .extend({ ...versionFields, documentType: z.enum(documentTypes), numberingScheme: modes })
        .parse(payload);
      return view(
        await store.setProfile(key, q, sessionId, q.documentType, q.numberingScheme),
        path,
      );
    }
    if (endpoint === 'expansion-default') {
      const q = common.extend({ ...versionFields, expansion }).parse(payload);
      return view(await store.setExpansion(key, q, sessionId, q.expansion), path);
    }
    if (endpoint === 'health' || endpoint === 'health-fix') {
      const s = await store.read(key);
      const { scheme } = common.extend({ scheme: modes.optional() }).parse(payload);
      const profile = profileFor(s.document, scheme);
      if (endpoint === 'health')
        return {
          issues: documentHealth(s.document.root, s.document.importReport, profile),
          token: s.token,
        };
      const q = common.extend(versionFields).parse(payload),
        operations = healthFixes(s.document.root, profile);
      return operations.length
        ? view(await store.change(key, q, sessionId, 'human', operations), path)
        : view(s, path);
    }
    if (endpoint === 'revisions' || endpoint === 'export-revisions') {
      const s = await store.read(key);
      if (endpoint === 'revisions')
        return {
          rows: revisionRows(s.document),
          token: s.token,
          hasSource: !!s.document.sourceRoot,
        };
      const q = common
        .extend({
          ...versionFields,
          onlyChanges: z.boolean().default(false),
          filename: z.string().min(1).max(1000).optional(),
        })
        .parse(payload);
      if (q.token !== s.token || q.revision !== s.revision)
        throw new MindError('CONFLICT', '文稿已更新，请刷新修订对照表后重新导出');
      const bytes = await exportRevisionDocx(s.document, q.onlyChanges),
        filename = await files.exportFile(
          sessionId,
          q.filename ?? s.document.root.title + '-修订对照表',
          'docx',
          bytes,
        );
      return {
        filename,
        base64: bytes.toString('base64'),
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
    }
    if (endpoint === 'ai-scope') {
      const q = common
        .extend({
          ...versionFields,
          documentId: z.string(),
          cards: z.array(z.string()).min(1).max(3000),
          mode: z.enum(['polish', 'title', 'note', 'expand']).optional(),
          instruction: z.string().max(maxWritingInstruction),
          expansion: expansion.optional(),
        })
        .parse(payload);
      return quotes.startPanel(sessionId, key, path, q);
    }
    if (endpoint === 'ai') {
      const q = common
        .extend({
          ...versionFields,
          ids: z.array(z.string()).min(1),
          mode: z.enum(['polish', 'expand', 'title', 'note']),
          instruction: z.string().max(maxWritingInstruction),
          expansion: expansion.optional(),
        })
        .strict()
        .parse(payload);
      // Old panels explicitly requested individual nodes. Keep that wire format node-only.
      const saved = await store.read(key);
      const model = scopeModel(saved.document.root);
      const grants = q.ids.map((nodeId) => model.freeze({ nodeId }, fieldForMode(q.mode)));
      const { ids } = authorizeScopes(grants, q.mode);
      return scopeLock.start(sessionId, key, path, {
        ...q,
        ids,
        expansion: q.expansion ?? saved.document.expansionDefault,
      });
    }
    if (endpoint === 'retry-staging') return scopeLock.retry(sessionId);
    if (endpoint === 'cancel') return scopeLock.cancel(sessionId);
    if (endpoint === 'export' || endpoint === 'export-check') {
      const q = common
        .extend({
          scheme: modes.optional(),
          layout: z.enum(['standard', 'official']).optional(),
          format: z.enum(['docx', 'pdf', 'md', 'text']).default('text'),
          preserveOriginal: z.boolean().default(true),
          trackChanges: z.boolean().default(false),
          sourceChoice: z.enum(['baseline', 'realign']).optional(),
          sourceDigest: z.string().max(64).optional(),
          sourceContent: z.string().max(28000000).optional(),
          acknowledged: z.string().optional(),
          suggestionToken: z.string().optional(),
          fontSize: z.union([z.literal(14), z.literal(16)]).default(16),
          articleTitle: z.enum(['omit', 'bracket', 'separate']).default('omit'),
          filename: z.string().min(1).max(1000).optional(),
        })
        .parse(payload);
      const s = await store.read(key);
      const root = s.document.root;
      const profile = profileFor(s.document, q.scheme);
      const sectionHeadings = profile.type !== 'regulation';
      const check = exportCheck(root, profile, q.articleTitle, s.document.importReport);
      const queue = await store.suggestionState(
        key,
        sessionId,
        s,
        endpoint === 'export' ? q.suggestionToken : undefined,
      );
      const pendingCount = queue.suggestions?.reduce((sum, b) => sum + b.entries.length, 0) ?? 0;
      if (endpoint === 'export-check')
        return { ...check, token: s.token, suggestionToken: queue.suggestionToken, pendingCount };
      const recheck = () =>
        new MindError('EXPORT_RECHECK', '文稿或待审队列已更新，请重新核对导出检查');
      if (
        (q.acknowledged && q.acknowledged !== s.token) ||
        ((q.suggestionToken || pendingCount) && q.suggestionToken !== queue.suggestionToken) ||
        ((pendingCount || q.suggestionToken) && q.acknowledged !== s.token)
      )
        throw recheck();
      if ((check.unresolved.length || check.health.length) && q.acknowledged !== s.token)
        throw new MindError(
          'EXPORT_REVIEW',
          '请先核对导出检查中的不导出内容和未解决引用，再确认导出',
        );
      if (q.format === 'text')
        return { text: fullText(root, profile, q.articleTitle, sectionHeadings) };
      const original =
        q.format !== 'md' &&
        q.preserveOriginal &&
        s.document.originalNumbering &&
        s.document.importReport?.source === 'docx' &&
        s.document.sourceFile;
      const output = original
        ? await originalExport(ctx, files, sessionId, s.document, q, signal)
        : undefined;
      if (output && !('bytes' in output)) return output;
      let bytes =
        output?.bytes ??
        (q.format === 'md'
          ? Buffer.from(markdown(root, profile, q.articleTitle, sectionHeadings), 'utf8')
          : await exportDocx(
              root,
              profile,
              q.fontSize,
              q.articleTitle,
              q.layout ?? profile.layout,
              sectionHeadings,
            ));
      const pdf = q.format === 'pdf' ? await files.wordToPdf(sessionId, bytes, signal) : undefined;
      if (pdf) bytes = pdf.bytes;
      const challenge = await output?.recheck();
      if (challenge) return challenge;
      signal.throwIfAborted();
      // Word packing is asynchronous. Check the exact snapshot and queue again before publishing.
      const latest = await store.read(key);
      if (
        latest.token !== s.token ||
        (await store.suggestionState(key, sessionId, latest, queue.suggestionToken))
          .suggestionToken !== queue.suggestionToken
      )
        throw recheck();
      const defaultName = original
        ? original.path
            .split(/[\\/]/u)
            .at(-1)!
            .replace(/\.docx$/iu, '') + '-修改'
        : root.title;
      const filename = await files.exportFile(
        sessionId,
        q.filename ?? defaultName,
        q.format,
        bytes,
        !!original,
      );
      return {
        filename,
        ...(output && { fallbacks: output.fallbacks }),
        ...(pdf?.missingFonts.length && { missingFonts: pdf.missingFonts }),
        base64: bytes.toString('base64'),
        mime:
          q.format === 'pdf'
            ? 'application/pdf'
            : q.format === 'md'
              ? 'text/markdown;charset=utf-8'
              : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
    }
    throw new MindError('ENDPOINT', '未知操作');
  }
  for (const endpoint of [
    'state',
    'create',
    'select',
    'close',
    'remove',
    'import',
    'workspace-file',
    'change',
    'delete-sections',
    'paste',
    'undo',
    'ai',
    'ai-scope',
    'cancel',
    'retry-staging',
    'export',
    'export-check',
    'manuscript',
    'ai-history',
    'quote',
    'reference',
    'quote-state',
    'review-quote',
    'review-draft',
    'suggestion',
    'suggestion-bulk',
    'profile',
    'original-renumber',
    'original-tables',
    'original-convert',
    'expansion-default',
    'health',
    'health-fix',
    'revisions',
    'export-revisions',
  ]) {
    ctx.effect(() =>
      ctx.connection.fetch.register({
        path: `/api/mindwrite/${endpoint}`,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          const started = performance.now();
          const message = z
            .object({
              type: z.literal('client-request'),
              rpcId: z.string(),
              method: z.literal(`mindwrite/${endpoint}`),
              payload: z.unknown(),
            })
            .parse(await request.json());
          let result;
          try {
            result = {
              ok: true,
              value: await files.withRequest(() => rpc(endpoint, message.payload, request.signal)),
            };
          } catch (error) {
            result = {
              ok: false,
              error: readableError(error),
            };
          }
          const response = Response.json({ type: 'server-response', rpcId: message.rpcId, result });
          response.headers.set(
            'Server-Timing',
            `mindwrite;dur=${(performance.now() - started).toFixed(3)}`,
          );
          return response;
        },
      }),
    );
  }
  return quotes.ready;
}
