import {
  changedDraft,
  processedSuggestion,
  updatedSuggestion,
  verifyOriginal,
  revisionBase,
} from '../continuation.ts';
import { outlineText, type RevisionPin, type ReviewedSuggestion } from '../suggestions.ts';
import type { Scope, Expansion } from '../model.ts';
import {
  scopeModel,
  referenceCharacterLimit,
  isBranch,
  checkScopeConflicts,
  forPanelAction,
  authorizeScopes,
  fieldForMode,
  scopeChanged,
  type FrozenScope,
  type ScopeKind,
} from '../selection-scope.ts';
import { numberingSchemes, profileFor } from '../document-profile.ts';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/cordis-plugin-loader';
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { paragraphSelection } from '../paragraphs.ts';
import { find, flatten, MindError, type MindDocument } from '../model.ts';
import type { Numbering } from '../format.ts';
import {
  makeBlockQuote,
  makeScopeQuote,
  isReferenceQuote,
  hasQuoteMarker,
  makeReviewQuote,
  makeReference,
  parseQuoteRequest,
  quoteLines,
  QUOTE_NOTICE,
  type BlockQuote,
  type ResolvedQuote,
} from '../quotes.ts';
import type { Files } from './files.ts';
import type { Version } from '../store.ts';
import type { createScopeLock } from './scope-lock.ts';

export const quoteScheme = z.enum(numberingSchemes);
export const scopeKindSchema = z.enum(['document', 'branch', 'node', 'paragraph']);
type QuoteVersion = Version & { fresh?: boolean; scopeKind?: ScopeKind; anchors?: string[] };
const frozenSchema = z.object({
  nodeId: z.string(),
  scopeKind: scopeKindSchema,
  field: z.enum(['body', 'title', 'note', 'children']),
  readOnly: z.boolean(),
  anchors: z.array(z.string()),
  structure: z
    .array(
      z.object({ nodeId: z.string(), title: z.string(), note: z.string(), children: z.string() }),
    )
    .optional(),
  members: z.array(
    z.object({
      nodeId: z.string(),
      paragraph: z.number().int().positive().optional(),
      original: z.string(),
    }),
  ),
});
const binding = z.object({
  code: z.string().regex(/^(?:[A-Z2-9]{8}|[a-f0-9]{24}|[a-f0-9]{32})$/),
  sessionId: z.string(),
  key: z.string(),
  path: z.string(),
  documentId: z.string(),
  nodeId: z.string(),
  token: z.string(),
  foldBase: z.string().optional(),
  revision: z.number().int(),
  mode: z.enum(['polish', 'reference']),
  frozen: frozenSchema.optional(),
  paragraph: z.number().int().positive().optional(),
  original: z.string().optional(),
  scheme: quoteScheme.optional(),
  text: z.string(),
  summary: z
    .object({
      label: z.string(),
      body: z.string(),
      title: z.string(),
      detail: z.string().optional(),
    })
    .optional(),
  claim: z.object({ messageId: z.string(), turn: z.number().int() }).optional(),
});
type Binding = z.infer<typeof binding> & {
  pins?: RevisionPin[];
  review?: { entry: ReviewedSuggestion; card: BlockQuote };
};
// rc.3 pins its own Zod patch release. Only parse() crosses the domain boundary.
type HostSchema<T> = Parameters<typeof domainTable<string, T>>[0];
// A document gets one trusted receipt for the last uninterrupted run of human folds.
const foldReceipt = z.object({ previous: z.string(), current: z.string(), base: z.string() });
const foldSpec = defineDomain({
  name: 'mindwrite_fold_versions',
  version: 1,
  layout: 'per-record',
  tables: {
    documents: domainTable<string, z.infer<typeof foldReceipt>>(
      foldReceipt as unknown as HostSchema<z.infer<typeof foldReceipt>>,
    ),
  },
});
const sessionRows = domainTable<string, Binding[]>(
  z.array(binding) as unknown as HostSchema<Binding[]>,
);
const spec = defineDomain({
  name: 'mindwrite_quotes',
  version: 1,
  layout: 'per-record',
  tables: { sessions: sessionRows },
});
const paragraphSpec = defineDomain({ ...spec, name: 'mindwrite_paragraph_quotes' });
// Archived hosts must never load a branch record as a grant for another kind of card.
const scopeSpec = defineDomain({ ...spec, name: 'mindwrite_scope_quotes' });

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    [QUOTE_NOTICE]: { message: string };
  }
}
const directText = (m: UserMessage) =>
  m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
const freshQuote = '请在当前文稿的全文中重新引用，再单独发送。';
const marked = (m: UserMessage) => {
  const text = directText(m);
  return (
    hasQuoteMarker(text) && [...quoteLines(text)].some((line) => line.canonical || line.reference)
  );
};

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'mindwrite-reference': { kind: 'mindwrite-reference'; form: 'instructions'; scoped?: true };
  }
}
const queueSchema = z.object({
  pending: z.array(z.string()),
  claimed: z.string().nullable(),
  quoted: z.boolean(),
  failedQuote: z.object({ turn: z.number().int(), staged: z.boolean() }).nullable(),
  reading: z.boolean(),
});
type QuoteQueue = z.infer<typeof queueSchema>;

// Only next-turn removals without a cancellation outcome are claims. The host
// replays the same fold on resume, including edits and transfers to next-step.
function foldQueue(state: QuoteQueue, e: SessionEvent): QuoteQueue {
  if (e.type === 'agent/inbox/spliced' && e.data.target === 'next-turn') {
    const { start, inserted, removedCount = 0, outcome } = e.data;
    const pending = [...state.pending];
    const removed = pending.splice(start, removedCount, ...inserted.map((m) => m.id));
    return { ...state, pending, claimed: (!outcome && removed[0]) || state.claimed };
  }
  if (e.type === 'turn/start') return { ...state, quoted: false, claimed: null, reading: false };
  if (
    e.type === 'user/message' &&
    e.surfaceOp === 'append' &&
    e.data.source.kind === 'mindwrite-reference' &&
    !e.data.source.scoped
  )
    return { ...state, reading: true };
  if (e.type === 'step/start' && state.failedQuote) return { ...state, failedQuote: null };
  if (
    e.type === 'user/message' &&
    e.surfaceOp === 'append' &&
    e.data.source.kind === 'mindwrite-suggestions' &&
    e.data.source.count > 0 &&
    state.failedQuote?.turn === e.data.source.turn
  )
    return { ...state, failedQuote: { turn: e.data.source.turn, staged: true } };
  if (
    e.type === 'user/message' &&
    e.surfaceOp === 'append' &&
    e.data.source.kind === 'user' &&
    !state.quoted &&
    marked(e.data)
  )
    return { ...state, quoted: true };
  if (e.type === 'turn/end' && state.quoted)
    return {
      ...state,
      quoted: false,
      failedQuote: e.data.reason.kind === 'error' ? { turn: e.data.turn, staged: false } : null,
    };
  return state;
}

export function registerQuotes(
  ctx: Context,
  files: Files,
  lock: ReturnType<typeof createScopeLock>,
) {
  // A profile package can have its own copy of dsh-session. Plugin records
  // must be appended by the module that constructed the host's Session.
  const runtime: Promise<typeof import('@deepseek-ai/dsh-session')> = ctx.loader.import(
    '@deepseek-ai/dsh-session',
  );
  const queue = ctx.sessionProjections.register({
    key: 'mindwriteQuoteQueue',
    stateVersion: 3,
    stateSchema: queueSchema as unknown as ProjectionDefinition<
      'mindwriteQuoteQueue',
      QuoteQueue
    >['stateSchema'],
    init: (): QuoteQueue => ({
      pending: [],
      claimed: null,
      quoted: false,
      failedQuote: null,
      reading: false,
    }),
    apply: foldQueue,
  });
  const domains = new Map<boolean | 'scope', Promise<Domain<typeof spec>>>();
  async function table(isolated: boolean | 'scope') {
    let storage = domains.get(isolated);
    if (!storage) {
      storage = ctx.storageDomain
        .open(isolated === 'scope' ? scopeSpec : isolated ? paragraphSpec : spec)
        .catch((error) => {
          domains.delete(isolated);
          throw error;
        });
      domains.set(isolated, storage);
    }
    return (await storage).table('sessions');
  }
  let foldStorage: Promise<Domain<typeof foldSpec>> | undefined;
  async function receipt(key: string, token: string) {
    foldStorage ??= ctx.storageDomain.open(foldSpec).catch((error) => {
      foldStorage = undefined;
      throw error;
    });
    const table = (await foldStorage).table('documents');
    const id = createHash('sha256').update(key).digest('hex');
    const record = table.get(id);
    const base =
      record && (record.current === token || record.previous === token) ? record.base : token;
    return { table, id, base };
  }
  files.store.prepareFoldQuotes = async (key, previous, current) => {
    const { table, id, base } = await receipt(key, previous);
    // Keep the confirmed predecessor valid if the subsequent conditional file write fails.
    await table.put(id, { previous, current, base });
  };
  function matchesVersion(row: Binding, s: Version, base: string) {
    return (
      (row.token === s.token && row.revision === s.revision) ||
      (base !== s.token && (row.foldBase ?? row.token) === base)
    );
  }
  ctx.effect(() => async () => {
    if (foldStorage) await (await foldStorage).close();
    for (const storage of domains.values()) await (await storage).close();
  });
  // A restored composer must explicitly pick the current suggestion after a host restart.
  // Older hosts cannot load these grants as ordinary whole-node quotes.
  const reviewRows = new Map<string, Binding[]>();
  const reviewTable = {
    put: async (id: string, rows: Binding[]) => {
      reviewRows.set(id, rows);
    },
  };
  // Native send has no confirmation field. Bind the author's click to these exact
  // writable receipts and this revision. A restart requires a new confirmation.
  const nativeConsent = new Map<string, string>();
  const consentKey = (key: string, token: string, codes: string[]) =>
    JSON.stringify([key, token, [...codes].sort()]);
  const forget = (sessionId: string) => {
    nativeConsent.delete(sessionId);
    reviewRows.delete(sessionId);
  };
  ctx.on('session/disposed', (s) => forget(s.id));
  async function registries(sessionId: string) {
    const ordinary = await Promise.all(
      ([false, true, 'scope'] as const).map(async (isolated) => {
        const registry = await table(isolated);
        return { isolated, registry, records: registry.get(sessionId) ?? [] };
      }),
    );
    return [
      ...ordinary,
      { isolated: null, registry: reviewTable, records: reviewRows.get(sessionId) ?? [] },
    ];
  }
  const serialize = <T>(id: string, work: () => Promise<T>) =>
    files.store.serial('quote-registry:' + id, work);
  async function issue(
    sessionId: string,
    key: string,
    path: string,
    version: QuoteVersion,
    nodeId: string,
    scheme: Numbering = 'official',
    paragraph?: number,
    readOnly = false,
  ) {
    return serialize(sessionId, async () => {
      const s = await files.store.read(key);
      if (
        s.token !== version.token ||
        s.revision !== version.revision ||
        (await files.keyOf(sessionId)).key !== key
      )
        throw new MindError('CONFLICT', '文稿已更新，请重新引用。');
      const profile = profileFor(s.document, scheme);
      scheme = profile.scheme;
      const model = scopeModel(s.document.root);
      const item = {
        nodeId,
        scopeKind: version.scopeKind,
        paragraph,
        version: s.token,
        ...(version.anchors && { anchors: version.anchors }),
        ...(readOnly && { readOnly: true as const }),
      };
      if (profile.legacy && paragraph !== undefined && version.scopeKind !== 'paragraph')
        throw scopeChanged();
      const frozen = version.scopeKind ? model.freeze(item) : undefined;
      const original =
        paragraph === undefined
          ? undefined
          : paragraphSelection(find(s.document.root, nodeId).body, [paragraph]);
      const pins = readOnly
        ? []
        : await files.store.quoteOverlaps(
            key,
            sessionId,
            s,
            frozen && isBranch(frozen) ? frozen.members.map((m) => m.nodeId) : nodeId,
            paragraph,
          );
      const mode = readOnly ? 'reference' : 'polish';
      const make = (code: string) =>
        frozen
          ? makeScopeQuote(s.document.root, item, code, scheme, profile, model)
          : (readOnly ? makeReference : makeBlockQuote)(
              s.document.root,
              nodeId,
              code,
              scheme,
              profile,
              paragraph,
            );
      // 0.8.2 only understands whole-node grants and cannot parse decimal schemes.
      const queues = await registries(sessionId);
      const { registry: t, records } = queues.find(
        (q) =>
          q.isolated ===
          (pins.length
            ? null
            : frozen
              ? 'scope'
              : readOnly || paragraph !== undefined || scheme === 'decimal'),
      )!;
      const { base } = await receipt(key, s.token);
      const existing =
        !version.fresh &&
        records.findLast(
          (row) =>
            !row.review &&
            JSON.stringify(row.pins ?? []) === JSON.stringify(pins) &&
            row.key === key &&
            matchesVersion(row, s, base) &&
            row.nodeId === nodeId &&
            row.mode === mode &&
            row.paragraph === paragraph &&
            (!frozen || row.token === s.token) &&
            row.frozen?.scopeKind === frozen?.scopeKind &&
            JSON.stringify(row.frozen?.anchors) === JSON.stringify(frozen?.anchors) &&
            !row.claim &&
            (row.scheme ?? 'official') === scheme,
        );
      if (existing) {
        const card = make(existing.code);
        // A different app version can display the same unchanged file differently.
        // Each signed line must continue to match its own stored grant.
        if (
          card.text === existing.text &&
          (!frozen ||
            (card.summary.label === existing.summary?.label &&
              card.summary.body === existing.summary.body &&
              card.summary.detail === existing.summary.detail))
        )
          return card;
      }
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code: string;
      do {
        code =
          pins.length || (frozen && !readOnly)
            ? randomBytes(16).toString('hex')
            : readOnly
              ? randomBytes(12).toString('hex')
              : Array.from(randomBytes(8), (byte) => alphabet[byte & 31]).join('');
      } while (queues.some((q) => q.records.some((r) => r.code === code)));
      const quote = make(code);
      await t.put(sessionId, [
        // An unsent card can survive a save or a restored draft. Keep its signed line for replacement.
        ...records.filter((r) => !r.claim || r.key !== key || r.token === s.token),
        {
          code,
          sessionId,
          key,
          path,
          documentId: s.document.id,
          nodeId,
          revision: s.revision,
          token: s.token,
          ...(base !== s.token && { foldBase: base }),
          mode,
          paragraph,
          ...(pins.length && { pins }),
          original,
          frozen,
          scheme,
          text: quote.text,
          summary: quote.summary,
        },
      ]);
      return quote;
    });
  }

  async function issueReview(
    sessionId: string,
    key: string,
    path: string,
    version: QuoteVersion,
    pin: RevisionPin,
    scheme: Numbering = 'official',
    readOnly = false,
  ) {
    return serialize(sessionId, () =>
      files.store.serial(key, async () => {
        const s = await files.store.read(key);
        if (
          (await files.keyOf(sessionId)).key !== key ||
          s.token !== version.token ||
          s.revision !== version.revision
        )
          throw updatedSuggestion();
        const batches = await files.store.suggestions(key, sessionId, s);
        const entry = batches
          .find((b) => b.id === pin.batchId)
          ?.entries.find((e) => e.id === pin.id);
        if (!entry) throw processedSuggestion();
        if (entry.digest !== pin.digest) throw updatedSuggestion();
        verifyOriginal(s.document.root, entry);
        const { reviewDrafts } = await files.store.draftState(key, sessionId, s);
        const draft = reviewDrafts?.find((d) => d.batchId === pin.batchId && d.id === pin.id);
        if (draft?.stamp !== pin.draftStamp) throw changedDraft();
        const value = revisionBase(entry, draft?.value);
        const mode = readOnly ? 'reference' : 'polish';
        const rows = reviewRows.get(sessionId) ?? [];
        const { base } = await receipt(key, s.token);
        const prior = rows.find(
          (r) =>
            !r.claim &&
            r.review &&
            r.mode === mode &&
            r.key === key &&
            matchesVersion(r, s, base) &&
            r.pins?.[0].batchId === pin.batchId &&
            r.pins[0].id === pin.id &&
            r.pins[0].digest === pin.digest &&
            r.pins[0].draftStamp === pin.draftStamp,
        );
        if (!version.fresh && prior?.review) return prior.review.card;
        const code = randomBytes(readOnly ? 12 : 16).toString('hex');
        const profile = profileFor(s.document, scheme);
        const card = makeReviewQuote(
          s.document.root,
          entry,
          pin.batchId,
          code,
          profile.scheme,
          profile,
          readOnly,
        );
        card.reviewPin = {
          batchId: pin.batchId,
          id: pin.id,
          digest: pin.digest,
          draftStamp: pin.draftStamp,
        };
        reviewRows.set(sessionId, [
          ...(version.fresh
            ? rows
            : rows.filter(
                (r) =>
                  !(
                    r.key === key &&
                    r.mode === mode &&
                    r.pins?.some((p) => p.id === pin.id && p.batchId === pin.batchId) &&
                    r.review
                  ),
              )),
          {
            code,
            sessionId,
            key,
            path,
            token: s.token,
            ...(base !== s.token && { foldBase: base }),
            revision: s.revision,
            documentId: s.document.id,
            nodeId: entry.id,
            mode,
            ...(readOnly && {
              original:
                typeof value !== 'string'
                  ? outlineText(value)
                  : entry.field === 'body' && entry.paragraphs
                    ? paragraphSelection(value, entry.paragraphs)
                    : value,
            }),
            pins: [pin],
            review: { entry, card },
            text: card.text,
          },
        ]);
        return card;
      }),
    );
  }
  // This address can only resolve a node in the session's current file. It is never
  // registered in the write-grant table, including when the user copies its text.
  function marker(
    sessionId: string,
    key: string,
    docId: string,
    nodeId: string,
    scheme: Numbering,
  ) {
    const address = [sessionId, key, docId, nodeId];
    if (scheme !== 'official') address.push(scheme);
    return createHash('sha256').update(JSON.stringify(address)).digest('hex').slice(0, 24);
  }
  async function reference(
    sessionId: string,
    key: string,
    version: QuoteVersion,
    id: string,
    scheme: Numbering = 'official',
    paragraph?: number,
  ) {
    if (paragraph !== undefined || version.fresh || version.scopeKind)
      return issue(
        sessionId,
        key,
        (await files.keyOf(sessionId)).path,
        version,
        id,
        scheme,
        paragraph,
        true,
      );
    const s = await files.store.read(key);
    if (s.token !== version.token || (await files.keyOf(sessionId)).key !== key)
      throw new MindError('CONFLICT', '文稿已切换，请重新选择参考条款。');
    const profile = profileFor(s.document, scheme);
    scheme = profile.scheme;
    return makeReference(
      s.document.root,
      id,
      marker(sessionId, key, s.document.id, id, scheme),
      scheme,
      profile,
    );
  }
  function* referenceNodes(sessionId: string, key: string, doc: MindDocument, codes: string[]) {
    const wanted = new Set(codes.filter((code) => code.length === 24));
    if (!wanted.size) return;
    for (const { node } of flatten(doc.root)) {
      for (const scheme of quoteScheme.options) {
        const code = marker(sessionId, key, doc.id, node.id, scheme);
        if (wanted.delete(code)) yield { code, node, scheme };
      }
      if (!wanted.size) return;
    }
  }
  async function referenceContext(
    sessionId: string,
    key: string,
    snapshot: Awaited<ReturnType<Files['store']['read']>>,
    refs: string[],
    scoped: boolean,
    signedLines?: Set<string>,
  ) {
    const { document } = snapshot;
    const model = scopeModel(document.root);
    const scopes: FrozenScope[] = [];
    const { base } = await receipt(key, snapshot.token);
    const wanted = new Set(refs);
    const materials = new Map<
      string,
      { access: string; label: string; title: string; body: string }
    >();
    const records = (await registries(sessionId))
      .flatMap((q) => q.records)
      .filter((row) => !row.review);
    const reviews = (reviewRows.get(sessionId) ?? []).filter(
      (r) => r.review && r.mode === 'reference' && r.key === key && wanted.has(r.code),
    );
    if (reviews.length) {
      const current = await resolve(
        sessionId,
        key,
        reviews.map((r) => r.code),
      );
      for (const row of reviews) {
        const card = current.find((q) => q.code === row.code);
        if (!card?.summary || card.stale || row.original === undefined) throw updatedSuggestion();
        scopes.push(model.freeze({ nodeId: row.nodeId, readOnly: true }));
        materials.set(row.code, {
          access: '仅作参考',
          label: card.summary.label,
          title: card.summary.body,
          body: row.original,
        });
      }
    }
    for (const row of records) {
      if (
        !wanted.has(row.code) ||
        row.mode !== 'reference' ||
        row.key !== key ||
        row.documentId !== document.id ||
        row.sessionId !== sessionId
      )
        continue;
      if (row.frozen) {
        if (signedLines && !signedLines.has(row.text)) throw scopeChanged();
        if (row.claim || !matchesVersion(row, snapshot, base)) throw scopeChanged();
        model.verify(row.frozen);
        scopes.push(row.frozen);
        const body = row.frozen.members.map((m) => m.original).join('\n');
        materials.set(row.code, {
          access: '仅作参考',
          label: row.summary!.label,
          title: find(document.root, row.nodeId).title,
          body,
        });
        continue;
      }
      scopes.push(model.freeze({ nodeId: row.nodeId, paragraph: row.paragraph, readOnly: true }));
      const node = find(document.root, row.nodeId);
      const body =
        row.paragraph === undefined ? node.body : paragraphSelection(node.body, [row.paragraph]);
      if (row.paragraph !== undefined && body !== row.original)
        throw Error('参考段落已改变，请重新插入参考。');
      const summary = makeReference(
        document.root,
        node.id,
        row.code,
        row.scheme,
        profileFor(document),
        row.paragraph,
      ).summary;
      materials.set(row.code, {
        access: '仅作参考',
        label: summary.label.slice(1).trim(),
        title: summary.body,
        body,
      });
    }
    for (const { code, node, scheme } of referenceNodes(
      sessionId,
      key,
      document,
      refs.filter((r) => !materials.has(r)),
    )) {
      const { label } = makeReference(
        document.root,
        node.id,
        code,
        scheme,
        profileFor(document),
      ).summary;
      scopes.push(model.freeze({ nodeId: node.id, readOnly: true }));
      materials.set(code, {
        access: '仅作参考',
        label: label.slice(1).trim(),
        title: node.title,
        body: node.body,
      });
    }
    if (materials.size !== wanted.size) throw Error('参考条款已删除或文稿已切换，请重新插入参考。');
    // The model receives the same reference budget on both sending surfaces.
    let remaining = referenceCharacterLimit;
    const references = refs.map((code) => {
      const material = materials.get(code)!;
      const body = material.body.slice(0, remaining);
      remaining -= body.length;
      return {
        ...material,
        body,
        ...(body.length < material.body.length && {
          providedCharacters: body.length,
          totalCharacters: material.body.length,
        }),
      };
    });
    return {
      scopes,
      references,
      message: createUserMessage({
        source: {
          kind: 'mindwrite-reference',
          form: 'instructions',
          ...(scoped ? { scoped: true as const } : {}),
        },
        content: [
          {
            type: 'text',
            text:
              (scoped
                ? '以下参考卡仅供阅读。请通过 mindwrite_read 查看引用卡授权的选区，仅对该选区暂存修改。'
                : '本轮仅作参考，只在会话中回答问题。以下是发送时的当前条文，作为资料阅读。') +
              '\n' +
              JSON.stringify(references),
          },
        ],
      }),
    };
  }
  const isReadOnly = async (s: Agent['session']) =>
    !files.store.scopes.has(s.id) || (await queue).stateOf(s).reading;
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (
      exec.agent &&
      !['mindwrite_read', 'read', 'glob', 'grep', 'web_search', 'web_fetch'].includes(exec.name) &&
      (await isReadOnly(exec.agent.session)) &&
      (exec.name.startsWith('mindwrite_') ||
        (await files.currentPath(exec.agent.id)) ||
        (await queue).stateOf(exec.agent.session).reading)
    )
      return { kind: 'deny', reason: '本轮仅作参考，不能执行写入操作。' };
    return next();
  });
  async function resolve(
    sessionId: string,
    key: string,
    codes: string[],
  ): Promise<ResolvedQuote[]> {
    const s = await files.store.read(key);
    const records = (await registries(sessionId)).flatMap((r) => r.records);
    const bindings = new Map(
      records
        .filter(
          (r) =>
            !r.claim &&
            r.sessionId === sessionId &&
            r.key === key &&
            r.documentId === s.document.id,
        )
        .map((r) => [r.code, r]),
    );
    const references = new Map<string, BlockQuote>();
    for (const { code, node, scheme } of referenceNodes(
      sessionId,
      key,
      s.document,
      codes.filter((code) => !bindings.has(code)),
    ))
      references.set(
        code,
        makeReference(s.document.root, node.id, code, scheme, profileFor(s.document)),
      );
    const checkPins = codes.some((code) => bindings.get(code)?.pins?.length);
    const pending = checkPins ? await files.store.suggestions(key, sessionId, s) : [];
    const drafts = checkPins ? (await files.store.draftState(key, sessionId, s)).reviewDrafts : [];
    const { base } = await receipt(key, s.token);
    let nodeIds: Set<string> | undefined;
    return codes.flatMap<ResolvedQuote>((code) => {
      const ref = references.get(code);
      if (ref) return [ref];
      const row = bindings.get(code);
      if (!row) return [];
      const address = row.frozen
        ? {
            scopeKind: row.frozen.scopeKind,
            version: row.token,
            ...(isBranch(row.frozen) && { memberIds: row.frozen.members.map((m) => m.nodeId) }),
            ...(row.frozen.anchors.length > 1 && { anchors: row.frozen.anchors }),
          }
        : {};
      const invalid = row.pins?.some((pin) => {
        const e = pending.find((b) => b.id === pin.batchId)?.entries.find((e) => e.id === pin.id);
        const d = drafts?.find((d) => d.batchId === pin.batchId && d.id === pin.id);
        return e?.digest !== pin.digest || d?.stamp !== pin.draftStamp;
      });
      if (invalid || !matchesVersion(row, s, base)) {
        nodeIds ??= new Set(flatten(s.document.root).map(({ node }) => node.id));
        return [
          {
            code,
            nodeId: row.nodeId,
            ...address,
            ...(row.paragraph && { paragraph: row.paragraph }),
            text: row.text,
            summary: row.review?.card.summary ?? row.summary,
            ...(row.review && { reviewBatch: row.review.card.reviewBatch }),
            stale: !nodeIds.has(row.nodeId)
              ? 'deleted'
              : (row.frozen || row.pins?.length) && !invalid
                ? 'version'
                : true,
          },
        ];
      }
      if (row.review) return [row.review.card];
      if (row.frozen)
        return [
          {
            code,
            nodeId: row.nodeId,
            ...address,
            ...(row.paragraph && { paragraph: row.paragraph }),
            text: row.text,
            summary: row.summary,
          },
        ];
      const make = row.mode === 'reference' ? makeReference : makeBlockQuote;
      return [
        {
          ...make(
            s.document.root,
            row.nodeId,
            code,
            row.scheme,
            profileFor(s.document),
            row.paragraph,
          ),
          text: row.text,
        },
      ];
    });
  }

  type Snapshot = Awaited<ReturnType<Files['store']['read']>>;
  type References = Awaited<ReturnType<typeof referenceContext>>;
  async function grantTask(
    sessionId: string,
    key: string,
    s: Snapshot,
    rows: Binding[],
    context: References | undefined,
    instruction: string,
    panelMode?: Scope['mode'],
    confirmed = false,
  ) {
    const first = rows[0];
    if (
      !first ||
      rows.some(
        (r) =>
          r.claim ||
          r.key !== key ||
          r.documentId !== s.document.id ||
          r.sessionId !== sessionId ||
          r.mode !== 'polish',
      )
    )
      throw scopeChanged();
    const { base } = await receipt(key, s.token);
    const current = rows.every((row) => matchesVersion(row, s, base));
    // A pinned review can supply a more specific diagnostic from prepareScope before version rejection.
    if (
      !current &&
      (rows.some((r) => r.frozen || !r.pins?.length) ||
        rows.some((r) => r.token !== first.token || r.revision !== first.revision))
    )
      throw scopeChanged();
    const model = scopeModel(s.document.root);
    const entryMode = (r: Binding): Scope['mode'] => {
      const field = r.review?.entry.field ?? 'body';
      return field === 'children' ? 'expand' : field === 'body' ? 'polish' : field;
    };
    const mode = panelMode ?? entryMode(first);
    const grants = rows.map((row) => {
      const field = fieldForMode(entryMode(row));
      if ((row.review || !panelMode) && field !== fieldForMode(mode))
        throw Error('请分别发送不同字段的待审稿。');
      const entry = row.review?.entry;
      if (entry) verifyOriginal(s.document.root, entry);
      if (row.frozen) model.verify(row.frozen);
      const saved =
        row.frozen ?? model.freeze({ nodeId: row.nodeId, paragraph: row.paragraph }, field);
      if (entry?.field === 'body' && entry.paragraphs)
        saved.members = entry.paragraphs.map((ordinal) => ({
          nodeId: row.nodeId,
          paragraph: ordinal,
          original: paragraphSelection(entry.before, [ordinal]),
        }));
      return saved;
    });
    const size = model.resolve(
      grants.flatMap<import('../selection-scope.ts').ScopeItem>((g) =>
        g.scopeKind === 'paragraph'
          ? g.members.map((m) => ({
              nodeId: m.nodeId,
              paragraph: m.paragraph,
              scopeKind: 'paragraph' as const,
            }))
          : [{ nodeId: g.nodeId, scopeKind: g.scopeKind }],
      ),
    );
    if (size.guard === 'confirm' && !confirmed)
      throw new MindError('CONFIRM_SCOPE', '范围较大，请先在底栏选一章或确认处理此范围。');
    const all = [...grants, ...(context?.scopes ?? [])];
    if (panelMode && mode !== 'polish') {
      checkScopeConflicts(all);
      if (all.some((c) => c.scopeKind === 'paragraph')) throw scopeChanged();
    }
    const permission = authorizeScopes(
      panelMode ? all.map((c) => forPanelAction(c, mode)) : all,
      mode,
    );
    // A body suggestion on a covered child does not pin a title action on its parent.
    const pins = rows.filter((row) => entryMode(row) === mode).flatMap((row) => row.pins ?? []);
    if (
      pins.some((p) =>
        pins.some(
          (q) =>
            p.id === q.id &&
            p.batchId === q.batchId &&
            (p.digest !== q.digest || p.draftStamp !== q.draftStamp),
        ),
      )
    )
      throw updatedSuggestion();
    return {
      ids: permission.ids,
      mode,
      pins,
      explicitReview: rows.every((r) => !!r.review),
      expansion:
        first.review?.entry.field === 'children' ? first.review.entry.expansion : undefined,
      ...(permission.paragraphs.length && { paragraphs: permission.paragraphs }),
      references: context?.references,
      instruction,
      revision: current ? s.revision : first.revision,
      token: current ? s.token : first.token,
    };
  }

  async function claim(
    agent: Agent,
    message: UserMessage,
    turn: number,
    signal: AbortSignal,
    request: ReturnType<typeof parseQuoteRequest>,
    { key, path }: Awaited<ReturnType<Files['keyOf']>>,
    s: Snapshot,
    context?: References,
  ) {
    const { codes, lines, instruction } = request;
    const queues = await registries(agent.id);
    const records = queues.flatMap((q) => q.records);
    const rows = codes.map((code, i) => {
      const row = records.find((r) => r.code === code && r.sessionId === agent.id);
      if (!row || row.mode !== 'polish' || row.text !== lines[i])
        throw new Error('编号不属于本会话，或引用文字已经改变。');
      return row;
    });
    const first = rows[0];
    const previous = first.claim;
    if (
      previous &&
      rows.every((r) => r.claim?.messageId === message.id) &&
      previous.turn === turn &&
      files.store.scopes.get(agent.id)?.quoteMessage === message.id
    )
      return;
    if (rows.some((r) => r.claim)) throw new Error('此引用已经发送。');
    if (rows.some((r) => r.key !== key || r.documentId !== s.document.id || r.mode !== first.mode))
      throw new Error('当前文稿或引用版本已经改变。');
    const confirmed = nativeConsent.get(agent.id) === consentKey(key, s.token, codes);
    const task = await grantTask(
      agent.id,
      key,
      s,
      rows,
      context,
      instruction,
      undefined,
      confirmed,
    );
    const { scope } = await lock.acquire(agent, key, path, task, turn, signal);
    try {
      signal.throwIfAborted();
      nativeConsent.delete(agent.id);
      scope.quoteMessage = message.id;
      const accepted = new Set(codes);
      for (const queue of queues) {
        if (queue.records.some((r) => accepted.has(r.code)))
          await queue.registry.put(
            agent.id,
            queue.records.map((r) =>
              accepted.has(r.code) ? { ...r, claim: { messageId: message.id, turn } } : r,
            ),
          );
      }
    } catch (error) {
      files.store.cancelScope(agent.id);
      await lock.finish(agent.id, turn);
      throw error;
    }
  }

  ctx.on(
    'agent/pre-step',
    async ({ agent, messages, turn, step, signal }, next) => {
      const decision = await next();
      if (decision.kind !== 'enter') return decision;
      const state = (await queue).stateOf(agent.session);
      if (
        state.failedQuote &&
        [...messages, ...decision.messages].some(
          (m) => m.source.kind === 'retry' && !m.content.length,
        )
      ) {
        (await runtime).appendPluginRecord(agent.session, QUOTE_NOTICE, {
          message: state.failedQuote.staged
            ? '上轮的建议已暂存，收尾说明未完成。请在右栏审阅，需要补充时可选择“修改后采用”。'
            : '上轮引用改写失败。' + freshQuote,
        });
        return { kind: 'reject' };
      }
      const direct = messages.filter((m) => m.source.kind === 'user');
      const final = decision.messages.filter((m) => m.source.kind === 'user');
      const markedIds = new Set([...direct, ...final].filter(marked).map((m) => m.id));
      const requests = decision.messages.filter((m) => markedIds.has(m.id));
      if (!requests.length) {
        if (step > 1 && direct.length && files.store.scopes.has(agent.id)) {
          (await runtime).appendPluginRecord(agent.session, QUOTE_NOTICE, {
            message: '请在当前改写结束后单独发送问题，或选择排队发送。',
          });
          const steered = new Set(direct.map((m) => m.id));
          return { ...decision, messages: decision.messages.filter((m) => !steered.has(m.id)) };
        }
        return decision;
      }
      const original = direct[0];
      const independent = step === 1 && direct.length === 1 && state.claimed === original.id;
      try {
        if (!independent || final.length !== 1 || requests.length !== 1 || requests[0] !== final[0])
          throw new Error('请单独发送引用改写请求。请等待当前回复结束，或选择排队发送。');
        const delivered = final[0];
        if (
          delivered.id !== original.id ||
          !('rpcId' in original.source) ||
          !('rpcId' in delivered.source) ||
          original.source.rpcId !== delivered.source.rpcId
        )
          throw new Error('无法确认这条引用来自会话输入框。');
        const canonicalLines = (message: UserMessage) =>
          new Set([...quoteLines(directText(message))].flatMap((q) => q.canonical ?? []));
        const issued = canonicalLines(original);
        const request = parseQuoteRequest(directText(delivered));
        const received = canonicalLines(delivered);
        if (
          !issued.size ||
          issued.size !== received.size ||
          [...issued].some((line) => !received.has(line))
        )
          throw new Error('发送时引用范围已经改变。');
        return await serialize(agent.id, async () => {
          const file = await files.keyOf(agent.id);
          const snapshot = await files.store.read(file.key);
          const scoped = request.codes.length > 0;
          if (!scoped && files.store.scopes.has(agent.id))
            throw Error('请在当前改写结束后发送只读提问。');
          const context = request.references.length
            ? await referenceContext(
                agent.id,
                file.key,
                snapshot,
                request.references,
                scoped,
                received,
              )
            : undefined;
          if (scoped) await claim(agent, delivered, turn, signal, request, file, snapshot, context);
          return context
            ? { ...decision, messages: [...decision.messages, context.message] }
            : decision;
        });
      } catch (error) {
        signal.throwIfAborted();
        const summary = error instanceof Error ? error.message : '引用未生效。';
        const originalText = direct
          .filter((m) => markedIds.has(m.id))
          .map(directText)
          .join('\n')
          .slice(0, 5000);
        (await runtime).appendPluginRecord(agent.session, QUOTE_NOTICE, {
          message: `${summary}${freshQuote}\n原要求：\n${originalText}`,
        });
        // Reject a standalone invalid request before the model runs. A steer must not
        // cancel existing work or authorize another operation in the ongoing turn.
        return independent
          ? { kind: 'reject' }
          : {
              ...decision,
              messages: decision.messages.filter((m) => !requests.some((q) => q.id === m.id)),
            };
      }
    },
    { prepend: true },
  );
  async function startPanel(
    sessionId: string,
    key: string,
    path: string,
    request: Version & {
      documentId: string;
      cards: string[];
      mode: Scope['mode'];
      instruction: string;
      expansion?: Expansion;
      confirmed?: boolean;
    },
  ) {
    return serialize(sessionId, async () => {
      const s = await files.store.read(key);
      if (
        (await files.keyOf(sessionId)).key !== key ||
        s.document.id !== request.documentId ||
        s.token !== request.token ||
        s.revision !== request.revision
      )
        throw scopeChanged();
      const cards = await resolve(sessionId, key, request.cards);
      if (cards.length !== request.cards.length || cards.some((c) => c.stale)) throw scopeChanged();
      const all = (await registries(sessionId)).flatMap((q) => q.records);
      const rows: Binding[] = [],
        refs: string[] = [];
      for (const c of cards) {
        if (isReferenceQuote(c)) refs.push(c.code);
        else {
          const row = all.find((r) => r.code === c.code);
          if (!row) throw scopeChanged();
          rows.push(row);
        }
      }
      const context = refs.length
        ? await referenceContext(sessionId, key, s, refs, true)
        : undefined;
      const task = await grantTask(
        sessionId,
        key,
        s,
        rows,
        context,
        request.instruction,
        request.mode,
        request.confirmed,
      );
      return lock.start(sessionId, key, path, {
        ...task,
        expansion: request.expansion ?? task.expansion ?? s.document.expansionDefault,
      });
    });
  }
  return {
    issue,
    startPanel,
    confirmCards: (sessionId: string, key: string, version: Version, codes: string[]) =>
      serialize(sessionId, async () => {
        const s = await files.store.read(key);
        if (
          s.token !== version.token ||
          s.revision !== version.revision ||
          (await files.keyOf(sessionId)).key !== key
        )
          throw scopeChanged();
        const cards = await resolve(sessionId, key, codes);
        if (cards.length !== codes.length || cards.some((q) => q.stale || isReferenceQuote(q)))
          throw scopeChanged();
        nativeConsent.set(sessionId, consentKey(key, s.token, codes));
        return true;
      }),
    issueReview,
    forget,
    resolve,
    reference,
    isReadOnly,
    ready: Promise.all([queue, runtime]).then(() => {}),
  };
}
