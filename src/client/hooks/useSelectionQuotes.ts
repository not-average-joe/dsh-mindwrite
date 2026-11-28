import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { scopeTerms } from '../../selection-scope.ts';
import { mapTokens } from '../../style-tokens.ts';
import { isReferenceQuote, type BlockQuote, type ResolvedQuote } from '../../quotes.ts';
import {
  clearSelectionCards,
  selectionAtoms,
  collapseToDraftEnd,
  draftQuotes,
  insertSelectionCard,
  type ProjectedCards,
} from '../quote-draft.ts';
import { addressKey, itemKey, uniqueItems, type SelectionItem } from '../selection.ts';
import { previousTargets, remainingTargets, quoteItem, reviewPin } from '../previous-quotes.ts';
import { documentKey, type EditorProps } from '../types.ts';
import type { EditorController } from './useEditor.ts';

const selectionDelay = 120;

type Command = { card?: BlockQuote; confirm?: boolean };

/** Navigation owns the selection. Receipts describe only native atoms we have actually seen. */
export function useSelectionQuotes(
  c: EditorController,
  composer: EditorProps,
  resolved: MutableRefObject<ResolvedQuote[]>,
  setResolved: (cards: ResolvedQuote[]) => void,
  fallback: (card: BlockQuote | undefined) => void,
  phase: string,
  cancelCommands: () => void,
) {
  const read = () => composer.readComposer?.(composer.sessionId);
  const actions = composer.inputActions;
  const pending = useRef<{
    timer?: ReturnType<typeof setTimeout>;
    deferred: boolean;
    run: () => void;
    finish: (ok: boolean) => void;
  }>();
  const owner = documentKey(c.snapshot);
  const live = useRef(c);
  live.current = c;
  const receipts = useRef<ResolvedQuote[]>([]);
  const localCards = useRef<ProjectedCards>(new Map());
  const projected = composer.projectedCards ?? localCards.current;
  const sessionId = composer.sessionId;
  function forgetScope(session: string, document: string, keep = new Set<string>()) {
    for (const [code, entry] of projected)
      if (entry.sessionId === session && entry.owner === document && !keep.has(code))
        projected.delete(code);
  }
  const writing = useRef(false);
  const composition = useRef<{ resumeQuote?: () => void }>();
  const pointers = useRef(new Set<number>());
  const dragging = useRef(false);
  const [syncing, setSyncing] = useState(false);
  const [lastSent, setLastSent] = useState<ReturnType<typeof previousTargets>>();
  const [awaiting, setAwaiting] = useState(false);
  const replyObserver = useRef<() => void>();
  function finishWaiting() {
    replyObserver.current?.();
    replyObserver.current = undefined;
    setAwaiting(false);
  }
  function watchSentTurn() {
    let ran = false;
    replyObserver.current = composer.observeRunning?.(sessionId, (running) => {
      if (running) {
        ran = true;
        setAwaiting(true);
      } else if (ran) finishWaiting();
    });
  }
  useLayoutEffect(() => {
    if (c.locked) finishWaiting();
    return () => replyObserver.current?.();
  }, [owner, sessionId, c.locked]);
  const sending = useRef<{
    targets: ReturnType<typeof previousTargets>;
    selection: SelectionItem[];
  }>();
  function forgetLastSend() {
    finishWaiting();
    setLastSent(undefined);
  }
  function cancel() {
    const job = pending.current;
    clearTimeout(job?.timer);
    pending.current = undefined;
    job?.finish(false);
  }
  const inputActive = () =>
    composition.current ||
    pointers.current.size > 0 ||
    dragging.current ||
    live.current.editing ||
    live.current.inlineEdit ||
    live.current.newHeading ||
    live.current.drawer === 'chapter-selection';
  function preserveFocus<T>(work: () => T) {
    const origin = globalThis.document.activeElement as HTMLElement | null;
    writing.current = true;
    try {
      return work();
    } finally {
      if (origin?.isConnected && origin !== globalThis.document.activeElement)
        c.focusWithoutSelecting(origin);
      writing.current = false;
    }
  }
  function present(found: ResolvedQuote[]) {
    const doc = read()?.document;
    return doc ? selectionAtoms(doc, found).map((m) => m.grant) : [];
  }
  function removeTransferred() {
    const draft = read();
    if (writing.current || !actions || !draft || inputActive() || draft.state.phase !== 'plain')
      return;
    const foreign = draftQuotes(draft.document).targets.flatMap((t) => {
      const entry = t.native && projected.get(t.code);
      return entry && (entry.sessionId !== sessionId || (owner && entry.owner !== owner))
        ? [entry]
        : [];
    });
    if (
      !foreign.length ||
      !preserveFocus(() =>
        clearSelectionCards(
          read,
          actions,
          foreign.map((e) => e.grant),
        ),
      )
    )
      return;
    for (const { sessionId: origin, grant } of foreign) {
      const source = composer.readComposer?.(origin);
      if (!source || !selectionAtoms(source.document, [grant]).length) projected.delete(grant.code);
    }
  }
  // Compare actual atoms with the last acknowledged atoms. An empty verification response,
  // a caret move or an older notification has no authority to clear an unprojected choice.
  function observeNative(found: ResolvedQuote[], acceptAdded = true) {
    const draft = read();
    const editor = live.current;
    if (
      writing.current ||
      !editor.currentDocument() ||
      !draft ||
      draft.state.phase !== 'plain' ||
      draft.document.text !== draft.state.draft
    )
      return;
    const previous = receipts.current;
    const now = present([...previous, ...found]).filter((q) => {
      const origin = projected.get(q.code);
      if (origin) return origin.sessionId === sessionId && origin.owner === owner;
      projected.set(q.code, { sessionId, owner, grant: q, inserted: false });
      return true;
    });
    const byKey = new Map<string, ResolvedQuote>();
    for (const q of now) {
      const key = itemKey(q);
      if (!byKey.has(key) || quoteItem(q).readOnly) byKey.set(key, q);
    }
    const removed = new Set(previous.filter((q) => !byKey.has(itemKey(q))).map(itemKey));
    const before = new Set(previous.map((q) => q.code));
    const added = acceptAdded
      ? [...byKey.values()].filter(
          (q) => !before.has(q.code) && q.stale !== 'deleted' && editor.numbers.has(q.nodeId),
        )
      : [];
    const selection = editor.navigation.currentSelection.current;
    const next = new Map(
      selection.items.filter((i) => !removed.has(itemKey(i))).map((i) => [itemKey(i), i]),
    );
    // While a compact card is being signed, the author can still remove an original atom.
    // Restore the surviving constituent choices before the delayed signature is considered.
    if (removed.size && selection.items.some((i) => i.anchors?.length)) {
      for (const group of editor.scopeModel.normalize(previous.map(quoteItem))) {
        const key = itemKey(group);
        if (!group.anchors?.length || !next.has(key) || byKey.has(key)) continue;
        const contributes = (q: ResolvedQuote) =>
          scopeTerms(quoteItem(q)) === scopeTerms(group) && editor.scopeModel.covers(group, q);
        if (!previous.some((q) => contributes(q) && removed.has(itemKey(q)))) continue;
        next.delete(key);
        for (const q of now.filter(contributes)) next.set(itemKey(q), quoteItem(q));
      }
    }
    for (const q of added) next.set(itemKey(q), quoteItem(q));
    receipts.current = acceptAdded ? now : now.filter((q) => before.has(q.code));
    if (
      next.size !== selection.items.length ||
      [...next.values()].some((i, n) => {
        const old = selection.items[n];
        return !old || itemKey(old) !== itemKey(i) || old.readOnly !== i.readOnly;
      })
    ) {
      if (added.length) forgetLastSend();
      const items = [...next.values()];
      const normalized = editor.scopeModel.normalize(items);
      editor.navigation.setItems(normalized, 'native-card');
      if (acceptAdded && !pending.current && normalized !== items) void project();
    }
  }
  const previousScope = useRef({ owner, session: composer.sessionId });
  function discardExpired(cards: ResolvedQuote[]) {
    if (
      !actions ||
      !present(cards).length ||
      !preserveFocus(() => clearSelectionCards(read, actions, cards))
    )
      return false;
    const remaining = present(receipts.current);
    const withdrawn = new Set(cards.map(itemKey));
    for (const q of remaining) withdrawn.delete(itemKey(q));
    receipts.current = remaining;
    const nav = live.current.navigation;
    const selection = nav.currentSelection.current;
    const kept = selection.items.filter((i) => !withdrawn.has(itemKey(i)));
    if (kept.length !== selection.items.length) nav.setItems(kept, 'history');
    return true;
  }
  useLayoutEffect(() => {
    const old = previousScope.current;
    if (
      owner !== old.owner &&
      old.session === composer.sessionId &&
      actions &&
      receipts.current.length
    ) {
      const oldAtoms = present(receipts.current);
      if (!preserveFocus(() => clearSelectionCards(read, actions, oldAtoms)))
        c.setNotice(c.t('removeQuoteHint'));
      else for (const q of oldAtoms) projected.delete(q.code);
    }
    previousScope.current = { owner, session: composer.sessionId };
    receipts.current = [];
    sending.current = undefined;
    forgetLastSend();
    setSyncing(false);
    return cancel;
  }, [owner, composer.sessionId, c.documentGeneration]);

  useLayoutEffect(
    () =>
      composer.observeComposer?.(composer.sessionId, (draft) => {
        if (!draft || !live.current.currentDocument()) {
          sending.current = undefined;
          forgetLastSend();
          cancel();
          cancelCommands();
          setSyncing(false);
          return;
        }
        // Notifications may be delayed or replayed. The retained facade has the current revision.
        const current = read();
        if (
          !current ||
          draft.state.draftRev !== current.state.draftRev ||
          draft.state.phase !== current.state.phase
        )
          return;
        if (draft.state.phase === 'sending') {
          if (sending.current) return;
          finishWaiting();
          cancel();
          cancelCommands();
          setSyncing(false);
          sending.current = {
            selection: live.current.navigation.currentSelection.current.items,
            targets: previousTargets(
              live.current,
              selectionAtoms(draft.document, [...resolved.current, ...receipts.current]).map(
                (m) => m.grant,
              ),
            ),
          };
        } else if (sending.current && draft.state.phase === 'plain') {
          if (!draft.state.draft) {
            receipts.current = [];
            forgetScope(sessionId, owner);
            const nav = live.current.navigation;
            if (nav.currentSelection.current.items === sending.current.selection) {
              setLastSent(sending.current.targets.length ? sending.current.targets : undefined);
              if (sending.current.targets.length) watchSentTurn();
              nav.setItems([], 'send');
            }
          }
          sending.current = undefined;
          resume();
        } else if (!writing.current) {
          observeNative(resolved.current, !pending.current);
          resume();
        }
      }),
    [owner, composer.sessionId, c.documentGeneration, composer.observeComposer],
  );

  const atomKey = JSON.stringify(read()?.document.quotes?.map((q) => [q.text, q.summary]));
  useLayoutEffect(removeTransferred, [atomKey, owner, sessionId, phase]);
  const verified = resolved.current;
  useEffect(() => {
    if (!c.snapshot) return;
    observeNative(verified, !pending.current);
    const now = receipts.current;
    if (
      !pending.current &&
      actions &&
      new Set(now.map(itemKey)).size < now.length &&
      !inputActive()
    ) {
      const canonical = new Map<string, ResolvedQuote>();
      for (const q of now)
        if (!canonical.has(itemKey(q)) || quoteItem(q).readOnly) canonical.set(itemKey(q), q);
      preserveFocus(() => clearSelectionCards(read, actions, now, [...canonical.values()]));
      receipts.current = present(now);
    }
    resume();
  }, [atomKey, verified, owner, c.documentGeneration]);

  function project(command?: Command): Promise<boolean> {
    cancel();
    const initial = read();
    if (!actions || !initial || !c.currentDocument()) {
      setSyncing(false);
      if (actions || composer.readComposer) c.setNotice(c.t('selectionSyncUnavailable'));
      return Promise.resolve(false);
    }
    const editor = live.current;
    const allSelected = () => editor.navigation.currentSelection.current.items;
    const guarded = editor.scopeModel.resolve(allSelected()).guard === 'confirm';
    const selected = () =>
      guarded && !command?.confirm ? allSelected().filter((i) => i.readOnly) : allSelected();
    const prepared = new Map<string, ResolvedQuote>();
    if (command?.card) prepared.set(itemKey(command.card), command.card);
    const originals = new Map(
      selected()
        .filter((i) => i.paragraph !== undefined)
        .map((i) => [itemKey(i), editor.paragraphOriginal(i.nodeId, i.paragraph!)]),
    );
    // A signed atom already acknowledged in this scope can be withdrawn locally.
    // Verifying unknown pasted atoms is separate from claiming a code on send.
    const lookup = new Map(
      receipts.current.filter((q) => projected.get(q.code)?.inserted).map((q) => [q.code, q]),
    );
    const checked = new Set(lookup.keys());
    let consent: string | undefined;
    return new Promise((resolve) => {
      const job = {
        timer: undefined as ReturnType<typeof setTimeout> | undefined,
        deferred: false,
        run: () => void run(),
        finish: resolve,
      };
      pending.current = job;
      setSyncing(true);
      const valid = () => pending.current === job && editor.currentDocument();
      async function run() {
        let completed = false;
        job.deferred = false;
        try {
          while (valid()) {
            if (inputActive()) {
              job.deferred = true;
              return;
            }
            const draft = read();
            if (!draft) {
              c.setNotice(c.t('selectionSyncUnavailable'));
              return;
            }
            if (draft.state.phase !== 'plain' || draft.document.text !== draft.state.draft) {
              job.deferred = true;
              return;
            }
            const native = draftQuotes(draft.document).targets.filter((t) => t.native);
            const unknown = [...new Set(native.map((t) => t.code))].filter(
              (code) => !checked.has(code),
            );
            if (unknown.length) {
              const found = await editor.quoteState(unknown);
              if (!valid()) return;
              for (const code of unknown) checked.add(code);
              for (const q of found) lookup.set(q.code, q);
              continue;
            }
            const found = [...lookup.values()];
            if (found.some((q) => q.stale && !q.summary)) c.setNotice(c.t('removeQuoteHint'));
            let owned = present(found);
            observeNative(found, false);
            // A repeat request may have raced an author's newly pasted native card.
            if (selected().length && selected().every((i) => i.renewal) && owned.length) {
              editor.navigation.setItems(uniqueItems(owned.map(quoteItem)), 'native-card');
              receipts.current = owned;
              forgetLastSend();
              completed = true;
              return;
            }
            const targets = new Map(selected().map((i) => [itemKey(i), i]));
            // Withdraw the old scope before awaiting signatures for the new one.
            const compacting = editor.scopeModel
              .normalize(owned.map(quoteItem))
              .filter(
                (i) =>
                  i.anchors?.length &&
                  targets.has(itemKey(i)) &&
                  !owned.some((q) => itemKey(q) === itemKey(i)),
              );
            const surplus = owned.filter(
              (q) =>
                !targets.has(itemKey(q)) &&
                !compacting.some(
                  (i) =>
                    scopeTerms(i) === scopeTerms(quoteItem(q)) && editor.scopeModel.covers(i, q),
                ) &&
                !(command?.card && addressKey(q) === addressKey(command.card)),
            );
            if (surplus.length) {
              if (!preserveFocus(() => clearSelectionCards(read, actions!, surplus))) {
                c.setNotice(c.t('removeQuoteHint'));
                return;
              }
              owned = present(found);
              receipts.current = owned;
            }
            const kept = new Map<string, ResolvedQuote>();
            for (const q of owned) {
              const key = itemKey(q);
              const target = targets.get(key);
              if (
                !target ||
                target.renewal ||
                prepared.has(key) ||
                !!target.readOnly !== !!quoteItem(q).readOnly
              )
                continue;
              if (!kept.has(key)) kept.set(key, q);
            }
            const missingItems = selected().filter(
              (i) => !kept.has(itemKey(i)) && !prepared.has(itemKey(i)),
            );
            for (const missing of missingItems) {
              if (!valid()) return;
              if (inputActive()) {
                job.deferred = true;
                return;
              }
              const pin = missing.renewal?.pin ?? reviewPin(live.current, missing);
              if (missing.reviewBatch && !pin) {
                job.deferred = true;
                return;
              }
              const card = await editor.issueQuote(
                missing.nodeId,
                pin ? 'review-quote' : missing.readOnly ? 'reference' : 'quote',
                missing.paragraph,
                pin,
                originals.get(itemKey(missing)),
                !!command?.confirm || !!missing.renewal || !!missing.readOnly,
                missing.readOnly,
                missing,
              );
              if (
                card.code === missing.renewal?.previousCode ||
                (missing.readOnly && !isReferenceQuote(card))
              )
                throw new Error(c.t('quoteStale'));
              prepared.set(itemKey(missing), card);
            }
            if (missingItems.length) continue;
            // Signing can run during a pan. Updating the native composer also lays out chat.
            // Let an automatic large-map selection finish its visible movement before that write.
            if (
              !command &&
              live.current.view === 'map' &&
              live.current.visible.length > mapTokens.denseAbove
            ) {
              const moving = live.current.board.current?.querySelector('[data-flip]');
              const flight = moving
                ?.getAnimations?.()
                .find((a) => a.id === 'mw-flip' && a.playState === 'running');
              if (flight) {
                await flight.finished.catch(() => {});
                continue;
              }
            }
            const desired = selected().map(
              (i) => prepared.get(itemKey(i)) ?? kept.get(itemKey(i))!,
            );
            if (guarded && command?.confirm) {
              const codes = desired.filter((q) => !isReferenceQuote(q)).map((q) => q.code);
              const signature = JSON.stringify(codes);
              if (signature !== consent) {
                const s = editor.snapshot!;
                await editor.call('confirm-cards', {
                  path: s.path,
                  token: s.token,
                  revision: s.revision,
                  cards: codes,
                });
                if (!valid() || !editor.currentDocument(s.token)) return;
                consent = signature;
                continue; // Re-read the live draft after the RPC.
              }
            }
            const existing = new Set(owned.map((q) => q.code));
            const following = new Map<string, string | undefined>();
            let before: string | undefined;
            for (const q of desired.toReversed()) {
              following.set(q.code, before);
              if (existing.has(q.code)) before = q.text;
            }
            const inserted: ResolvedQuote[] = [];
            // All draft writes are synchronous and revision guarded. A refused swap keeps the old card.
            completed = preserveFocus(() => {
              for (const q of desired) {
                if (existing.has(q.code)) continue;
                if (
                  !q.summary ||
                  !insertSelectionCard(read, actions!, q as BlockQuote, following.get(q.code))
                ) {
                  clearSelectionCards(read, actions!, inserted);
                  fallback(q as BlockQuote);
                  c.setNotice(
                    c.t(
                      owned.some((n) => addressKey(n) === addressKey(q))
                        ? 'replaceQuoteRefused'
                        : 'quoteNotInserted',
                    ),
                  );
                  return false;
                }
                inserted.push(q);
              }
              if (!clearSelectionCards(read, actions!, owned, desired)) {
                clearSelectionCards(read, actions!, inserted);
                c.setNotice(c.t('removeQuoteHint'));
                return false;
              }
              if (inserted.length) {
                const after = read();
                if (after) collapseToDraftEnd(actions!, after);
              }
              return true;
            });
            receipts.current = present([...owned, ...inserted]);
            for (const grant of inserted)
              projected.set(grant.code, { sessionId, owner, grant, inserted: true });
            forgetScope(sessionId, owner, new Set(receipts.current.map((q) => q.code)));
            setResolved(receipts.current);
            if (completed) {
              fallback(undefined);
              if (selected().some((i) => i.renewal))
                editor.navigation.setItems(selected().map(({ renewal, ...i }) => i));
            }
            return;
          }
        } catch (error) {
          if (valid()) c.setError(error instanceof Error ? error.message : c.t('retryHint'));
        } finally {
          if (valid() && !job.deferred) {
            pending.current = undefined;
            setSyncing(false);
            resolve(completed);
          }
        }
      }
      if (command) job.run();
      else job.timer = setTimeout(job.run, selectionDelay);
    });
  }
  useLayoutEffect(() => {
    c.selectionCard.current = (item) =>
      present([...resolved.current, ...receipts.current]).find(
        (q) => itemKey(q) === itemKey(item) && !!quoteItem(q).readOnly === !!item.readOnly,
      );
    c.onAiSubmitted.current = forgetLastSend;
    c.syncSelection.current = (items) => {
      cancelCommands();
      if (items.some((i) => !i.renewal)) forgetLastSend();
      void project();
    };
    return () => {
      c.selectionCard.current = undefined;
      c.syncSelection.current = undefined;
      c.onAiSubmitted.current = undefined;
    };
  });
  function resume() {
    removeTransferred();
    const job = pending.current;
    const draft = read();
    if (
      job?.deferred &&
      !inputActive() &&
      draft?.state.phase === 'plain' &&
      draft.document.text === draft.state.draft
    ) {
      clearTimeout(job.timer);
      job.timer = setTimeout(job.run, selectionDelay);
    }
  }
  useEffect(resume, [c.editing, c.inlineEdit, c.newHeading, c.drawer, c.review.byKey]);
  useEffect(() => {
    const root = c.editorElement.current;
    if (!root?.addEventListener) return;
    const controller = new AbortController();
    const capture = { capture: true, signal: controller.signal };
    const release = (event: PointerEvent) => {
      if (pointers.current.delete(event.pointerId)) resume();
    };
    const endComposition = () => {
      composition.current?.resumeQuote?.();
      composition.current = undefined;
    };
    const finish = () => {
      pointers.current.clear();
      dragging.current = false;
      endComposition();
      resume();
    };
    const textInput = (event: Event) => {
      const element = event.target as Element | null;
      return (
        element?.closest?.('.mw-flow textarea') ||
        (live.current.currentDocument() &&
          read() &&
          element?.closest?.('[data-composer-input=true]'))
      );
    };
    const beginComposition = (event: Event) => {
      if (!composition.current && textInput(event)) composition.current = {};
    };
    const finishComposition = (event: Event) => {
      if (!composition.current || !textInput(event)) return;
      endComposition();
      resume();
    };
    // A native quote briefly focuses chat. Never take focus away from a held box, pen or card.
    root.addEventListener('pointerdown', (e) => pointers.current.add(e.pointerId), capture);
    root.addEventListener(
      'dragstart',
      (e) => {
        queueMicrotask(() => {
          dragging.current = !e.defaultPrevented;
        });
      },
      capture,
    );
    const inputs = root.ownerDocument ?? root;
    inputs.addEventListener('compositionstart', beginComposition, capture);
    inputs.addEventListener('compositionend', finishComposition, capture);
    inputs.addEventListener('focusout', finishComposition, capture);
    window.addEventListener('pointerup', release, capture);
    window.addEventListener('pointercancel', release, capture);
    window.addEventListener('dragend', finish, capture);
    window.addEventListener('blur', finish, { signal: controller.signal });
    return () => {
      endComposition();
      controller.abort();
      pointers.current.clear();
      dragging.current = false;
    };
  }, [c.editorElement]);

  async function command(item: SelectionItem, card?: BlockQuote) {
    const nav = live.current.navigation;
    const previous = nav.currentSelection.current;
    const items = previous.items.filter(
      (i) =>
        addressKey(i) !== addressKey(item) ||
        (i.scopeKind ?? 'node') !== (item.scopeKind ?? 'node'),
    );
    if (card) items.push(item);
    if (card && live.current.scopeModel.resolve(items).conflict) {
      live.current.setNotice(c.t('scopeConflict'));
      return false;
    }
    nav.setItems(items);
    const requested = nav.currentSelection.current;
    if (card) forgetLastSend();
    const ok = await project({ card });
    // A refused mode change leaves the original signed card and its narrower intent in place.
    if (
      !ok &&
      nav.currentSelection.current === requested &&
      present(receipts.current).some((q) => addressKey(q) === addressKey(item))
    )
      nav.setItems(previous.items);
    return ok;
  }
  function restore() {
    if (
      !lastSent ||
      !c.currentDocument() ||
      c.navigation.currentSelection.current.items.length ||
      read()?.state.phase !== 'plain'
    )
      return;
    const { items, missing, changed } = remainingTargets(c, lastSent);
    if (items.length) c.chooseItems(items);
    else forgetLastSend();
    const notices = [];
    if (missing) notices.push(c.t('repeatQuoteMissing').replace('{n}', String(missing)));
    if (changed) notices.push(c.t('repeatQuoteChanged').replace('{n}', String(changed)));
    if (notices.length) c.setNotice(notices.join(' · '));
  }
  return {
    awaiting,
    repeat:
      lastSent && !c.navigation.items.length
        ? { count: lastSent.length, disabled: phase !== 'plain', restore }
        : undefined,
    syncing,
    confirm: () => project({ confirm: true }),
    composition,
    observeNative,
    command,
    discardExpired,
  };
}
