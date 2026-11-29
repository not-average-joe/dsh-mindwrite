import { scopeKindOf } from '../../selection-scope.ts';
import { useSelectionQuotes } from './useSelectionQuotes.ts';
import { hasQuoteMarker, isReferenceQuote } from '../../quotes.ts';
import type { RevisionPin } from '../../suggestions.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { InputState } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { BlockQuote, ResolvedQuote } from '../../quotes.ts';
import { quoteItem } from '../previous-quotes.ts';
import { itemKey, type SelectionItem } from '../selection.ts';
import { documentKey, type EditorProps } from '../types.ts';
import type { EditorController } from './useEditor.ts';
import { selectionAtoms, draftQuotes, type ComposerDraft } from '../quote-draft.ts';

const noInput = () => '';
const selectDraft = (s: InputState) => s.draft;
const selectPhase = (s: InputState) => s.phase;
const selectRevision = (s: InputState) => s.draftRev;
type QuoteKind = 'reference' | 'quote' | 'review-quote';
type QuoteRequest = {
  item: SelectionItem;
  original?: string;
  paragraph?: number;
  kind?: QuoteKind;
  pin?: RevisionPin;
  cancelled: boolean;
};
type Targets = ReturnType<typeof draftQuotes>['targets'];

export function useBlockQuotes(c: EditorController, composer: EditorProps, covered: boolean) {
  const useDraft = composer.useInput ?? noInput;
  const draft = useDraft(selectDraft);
  const phase = useDraft(selectPhase);
  useDraft(selectRevision);
  const read = () => composer.readComposer?.(composer.sessionId);
  const snapshot = hasQuoteMarker(draft) ? read() : undefined;
  const document = snapshot?.document.text === draft ? snapshot.document : undefined;
  const { targets } = draftQuotes(document ?? { text: draft, references: [] });
  const texts = new Set(targets.map((q) => q.text));
  const signature = [...new Set(targets.map((q) => q.code))].join(',');
  // The native Lexical quote keeps its rendering and remove control. Decorate only atoms
  // whose signed text belongs to a pending card in this composer's semantic snapshot.
  useLayoutEffect(() => {
    if (!draft.includes('〔待审·') || typeof MutationObserver === 'undefined') return;
    const input = globalThis.document.querySelector('[data-composer-input=true]');
    if (!input) return;
    const mark = () => {
      const atoms = read()?.document.quotes ?? [];
      const chips = input.querySelectorAll('[data-composer-quote]');
      if (chips.length === atoms.length)
        chips.forEach((chip, i) =>
          chip.toggleAttribute('data-mw-review-quote', atoms[i].text.includes('〔待审·')),
        );
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(input, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      input
        .querySelectorAll('[data-mw-review-quote]')
        .forEach((chip) => chip.removeAttribute('data-mw-review-quote'));
    };
  }, [draft, composer.sessionId]);
  const [resolved, renderResolved] = useState<ResolvedQuote[]>([]);
  const latestResolved = useRef(resolved);
  function setResolved(cards: ResolvedQuote[]) {
    // DSH may commit a draft notification before React paints these same grants.
    latestResolved.current = cards;
    renderResolved(cards);
  }
  function publishVerification(codes: string[], cards: ResolvedQuote[]) {
    const live = read(),
      checked = new Set(codes);
    // A lookup started before an insertion cannot speak for the new card.
    if (live && draftQuotes(live.document).targets.some((q) => !checked.has(q.code))) return;
    setResolved(cards);
  }
  const [fallback, setFallback] = useState<BlockQuote>();
  const queue = useRef(Promise.resolve());
  const pending = useRef(new Map<string, QuoteRequest>());
  const alive = useRef(true);
  const [updating, setUpdating] = useState(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const receipt = useRef<BlockQuote>();
  const token = c.snapshot?.token;
  const owner = documentKey(c.snapshot);
  const generation = c.documentGeneration;
  useLayoutEffect(() => {
    setFallback(undefined);
  }, [owner, token, generation, composer.sessionId]);
  useLayoutEffect(() => {
    // The same signed atoms stay selected while their new manuscript version is verified.
    setResolved([]);
    return () => {
      for (const request of pending.current.values()) request.cancelled = true;
      pending.current.clear();
      receipt.current = undefined;
      c.setNotice((previous) => (previous === c.t('quotedInChat') ? '' : previous));
    };
  }, [owner, generation, composer.sessionId]);
  useLayoutEffect(() => {
    if (!receipt.current) return;
    const live = read();
    if (!live || !selectionAtoms(live.document, [receipt.current]).length) {
      receipt.current = undefined;
      c.setNotice((previous) => (previous === c.t('quotedInChat') ? '' : previous));
    }
  }, [draft, snapshot?.state.draftRev]);
  useEffect(() => {
    if (!signature || !c.snapshot) return;
    let current = true;
    const codes = signature.split(',');
    c.quoteState(codes)
      .then((result) => {
        if (!current || !c.currentDocument(token)) return;
        publishVerification(codes, result);
        const grants = new Map(result.map((q) => [q.code, q]));
        const expired = targets.filter((q) => {
          const grant = grants.get(q.code);
          // A different manuscript revision invalidates sending, but intact targets stay selected.
          return (
            grant?.stale === 'deleted' ||
            ((q.code.length === 32 || grant?.reviewBatch) && (!grant || grant.stale === true))
          );
        });
        const live = read();
        if (expired.length && live && composer.inputActions && live.state.draft === draft) {
          const signed = expired
            .map(
              (q) =>
                result.find((r) => r.text === q.text) ?? resolved.find((r) => r.text === q.text),
            )
            .filter((q): q is ResolvedQuote => !!q);
          if (selection.discardExpired(signed)) {
            const deleted = signed.find((q) => q.stale === 'deleted');
            if (!deleted || !c.deletion)
              c.setNotice(
                c.t(
                  !deleted
                    ? 'reviewCardExpired'
                    : deleted.reviewBatch
                      ? 'reviewTargetDeleted'
                      : 'referenceDeleted',
                ),
              );
          } else if (expired.some((q) => q.native)) c.setNotice(c.t('removeQuoteHint'));
        }
      })
      .catch((e) => {
        if (current && c.currentDocument(token)) c.setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [c.call, signature, owner, token, generation, c.suggestions, c.reviewDrafts]);
  const quotes = resolved.filter((q) => texts.has(q.text));
  async function resolveCurrent(codes: string[], request: QuoteRequest) {
    const current = await c.quoteState(codes);
    if (!alive.current || request.cancelled || !c.currentDocument(token)) return;
    publishVerification(codes, current);
    return current;
  }
  function targetsOf(live: ComposerDraft | undefined) {
    return draftQuotes(
      live?.document ?? {
        text: composer.readInput?.(composer.sessionId)?.draft ?? draft,
        references: [],
      },
    ).targets;
  }
  async function update(id: string, request: QuoteRequest, clicked: Targets) {
    const sameAddress = (q: ResolvedQuote) =>
      q.nodeId === id &&
      q.paragraph === request.paragraph &&
      q.reviewBatch === request.pin?.batchId;
    const actions = composer.inputActions;
    const initial = read();
    let current = quotes;
    let checked = new Set<string>();
    let quote: BlockQuote | undefined;
    // Each await can change the composer. Reconcile the clicked node again just before mutating it.
    while (alive.current && c.currentDocument() && !request.cancelled) {
      const composition = selection.composition.current;
      if (composition) {
        await new Promise<void>((resolve) => {
          composition.resumeQuote = resolve;
        });
        continue;
      }
      const live = read();
      const now = targetsOf(live);
      const codes = new Set([...clicked, ...now].map((t) => t.code));
      if (actions && [...codes].some((code) => !checked.has(code))) {
        const result = await resolveCurrent([...codes], request);
        if (!result) return;
        current = result;
        checked = codes;
        continue;
      }
      const atAddress = current.filter((q) => sameAddress(q) && codes.has(q.code));
      const owned = atAddress.filter((q) => scopeKindOf(q) === scopeKindOf(request.item));
      const byCode = new Map(owned.map((q) => [q.code, q]));
      const before = clicked.filter((t) => byCode.has(t.code));
      const present = now.filter((t) => byCode.has(t.code));
      // A removed card cancels its replacement. A newly added card already fulfils an insertion.
      if (before.length !== present.length || before.some((t, i) => t.text !== present[i].text))
        return;
      const existing = owned[0];
      const matches = live ? selectionAtoms(live.document, atAddress) : [];
      if (
        now
          .filter((t) => atAddress.some((q) => q.code === t.code))
          .some((t) => !matches.some((m) => m.atom.offset === t.start && m.atom.text === t.text))
      ) {
        c.setNotice(c.t('removeQuoteHint'));
        return;
      }
      const kind = request.kind ?? (existing && isReferenceQuote(existing) ? 'reference' : 'quote');
      const keep = matches.find(
        ({ grant }) =>
          owned.includes(grant) &&
          !grant.stale &&
          (kind === 'reference') === isReferenceQuote(grant),
      )?.grant;
      const refresh = owned.some((q) => q.stale);
      if (live && (live.document.text !== live.state.draft || live.state.phase !== 'plain')) {
        c.setNotice(c.t('quoteDraftChanged'));
        return;
      }
      if (actions && live) {
        selection.observeNative(current);
        if (keep && !refresh && owned.every((q) => q.code === keep.code)) {
          if (request.pin) return;
          if (initial?.state.draftRev !== live.state.draftRev) {
            c.setNotice(c.t('removeQuoteHint'));
            return;
          }
          if ((await selection.command(quoteItem(keep))) && covered)
            c.setNotice(c.t('quoteRemoved'));
          return;
        }
      }
      if (!quote && !keep) {
        quote = await c.issueQuote(
          id,
          kind,
          request.paragraph,
          request.pin,
          request.original,
          false,
          kind === 'reference',
          request.item,
        );
        continue;
      }
      const next = (keep ?? quote)! as BlockQuote;
      if (actions && live) {
        if (await selection.command(quoteItem(next), next)) {
          if (covered) {
            receipt.current = next;
            c.setNotice(c.t('quotedInChat'));
          } else if (refresh) c.setNotice(c.t('quoteUpdated'));
        }
      } else {
        const before = composer.readInput?.(composer.sessionId);
        const caret = before?.phase === 'plain' ? actions?.captureInsertion() : undefined;
        const accepted = actions?.insertQuote(next.text, next.summary);
        if (accepted) {
          const state = composer.readInput?.(composer.sessionId);
          // Without semantic spans the native control owns insertion/removal. rc.3
          // inserts a chip and one space at the old selection end.
          if (state?.phase === 'plain' && caret && caret.draftRev === before?.draftRev) {
            const raw = '> ' + next.text + ' ';
            const offset = state.draft.indexOf(raw);
            const tail = state.draft.slice(offset + raw.length);
            const end = caret.end + 2;
            // If the insertion already faced author whitespace, discard only the
            // extra host-created separator proven by this exact text change.
            if (
              offset >= 0 &&
              /^\s/.test(tail) &&
              state.draft.slice(0, offset) + tail === before.draft
            ) {
              actions!.insertText('', { start: end - 1, end, draftRev: state.draftRev });
            }
            const revision = composer.readInput?.(composer.sessionId)?.draftRev;
            if (revision !== undefined)
              actions!.insertText('', { start: end, end, draftRev: revision });
          }
          setFallback(undefined);
        } else {
          setFallback(next);
          if (covered) c.setNotice(c.t('quoteNotInserted'));
        }
      }
      return;
    }
  }
  async function add(
    id: string,
    kind?: QuoteKind,
    paragraph?: number,
    pin?: RevisionPin,
    original = paragraph === undefined ? undefined : c.paragraphOriginal(id, paragraph),
  ) {
    const key = JSON.stringify([
      composer.sessionId,
      owner,
      generation,
      id,
      paragraph,
      pin?.batchId,
    ]);
    const previous = pending.current.get(key);
    if (previous) {
      if (previous.kind === kind && !pin) {
        previous.cancelled = true;
        pending.current.delete(key);
      }
      return;
    }
    const selected = c.navigation.currentSelection.current.items.find(
      (i) => i.nodeId === id && i.paragraph === paragraph && i.reviewBatch === pin?.batchId,
    );
    const item = selected ?? {
      nodeId: id,
      paragraph,
      scopeKind: paragraph ? ('paragraph' as const) : ('node' as const),
    };
    const request = {
      kind,
      paragraph,
      original,
      pin,
      item: { ...item, version: c.snapshot?.token },
      cancelled: false,
    };
    const clicked = targetsOf(read());
    pending.current.set(key, request);
    setUpdating(true);
    const work = queue.current
      .then(() => update(id, request, clicked))
      .catch((error) => {
        if (!request.cancelled && alive.current && c.currentDocument()) throw error;
      })
      .finally(() => {
        if (pending.current.get(key) === request) pending.current.delete(key);
        if (alive.current) setUpdating(pending.current.size > 0);
      });
    queue.current = work.catch(() => {});
    return work;
  }
  const selection = useSelectionQuotes(
    c,
    composer,
    latestResolved,
    setResolved,
    setFallback,
    phase,
    () => {
      for (const request of pending.current.values()) request.cancelled = true;
      pending.current.clear();
      setUpdating(false);
    },
  );
  async function copyOnly(id: string, paragraph?: number) {
    const quote = await c.issueQuote(
      id,
      'quote',
      paragraph,
      undefined,
      undefined,
      false,
      false,
      c.pickScope(id, paragraph),
    );
    if (alive.current && c.currentDocument()) setFallback(quote);
  }
  const quotedItems = new Set(
    document &&
      selectionAtoms(document, quotes)
        .filter(({ grant }) => !grant.stale)
        .map(({ grant }) => itemKey(grant)),
  );
  const addReview = (pin: RevisionPin) => add(pin.id, 'review-quote', undefined, pin);
  return {
    composition: selection.composition,
    phase,
    awaiting: selection.awaiting,
    repeat: selection.repeat,
    quotes,
    quotedItems,
    add,
    addReview,
    copyOnly,
    syncing: selection.syncing || updating,
    canSync: !!composer.inputActions && !!read(),
    fallback,
    setFallback,
  };
}
