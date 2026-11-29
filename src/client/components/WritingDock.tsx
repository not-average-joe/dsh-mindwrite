import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { maxWritingInstruction } from '../../model.ts';
import { AiReview } from './AiReview.tsx';
import { GenerationProgress } from './GenerationProgress.tsx';
import { ActionButton, type WithEditor } from './toolbar.tsx';
import { SelectionBar } from './SelectionBar.tsx';
import { WritingActions } from './WritingActions.tsx';
import { Icon } from './Icon.tsx';
import { itemKey } from '../selection.ts';
import { useWritingPresets } from '../hooks/useWritingPresets.ts';
import { scopeLocation } from '../scope-presentation.ts';
import { composing } from '../keyboard.ts';
import type { useBlockQuotes } from '../hooks/useBlockQuotes.ts';
import type { EditorProps } from '../types.ts';

const noSubscription = () => () => {};
export function WritingDock({
  editor: c,
  host,
  quotes,
  covered,
}: WithEditor & {
  host: EditorProps;
  quotes: ReturnType<typeof useBlockQuotes>;
  covered: boolean;
}) {
  const text = c.instructionFor(c.targets);
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const composingUntil = useRef(0);
  const selected = c.targets.cards.length > 0;
  const writable = !c.chatOnlySelection && !!c.targets.bodyIds.length;
  const quoted = selected && c.targets.cards.every((i) => quotes.quotedItems.has(itemKey(i)));
  const fillReason = c.locked
    ? c.t('progressLock')
    : c.busy
      ? c.t('saving')
      : c.targets.conflict
        ? c.t('scopeConflict')
        : !writable
          ? c.t('readOnlyPrompt')
          : '';
  const reason =
    fillReason || (!covered && !quoted ? c.t(quotes.syncing ? 'syncActions' : 'scopeMissing') : '');
  const visible = c.tabInfo.tab.visible !== false;
  const reviewing = !!c.review.current && c.drawer === 'ai-review';
  const row = useWritingPresets(c, host, quotes, covered, reason);
  const active = !covered && visible && !reviewing && (selected || !!row.feedback);
  const bridge = host.writingBridge;
  const mounted = useSyncExternalStore(
    bridge?.subscribe ?? noSubscription,
    () => bridge?.mounted(host.sessionId) ?? false,
    () => false,
  );
  useLayoutEffect(
    () => (active && bridge ? bridge.publish(host.sessionId, row) : undefined),
    [active, bridge, host.sessionId, row],
  );
  useEffect(() => {
    setFocused(false);
  }, [c.targets.key, c.snapshot?.token, covered]);
  useLayoutEffect(() => {
    if (focused) input.current?.focus({ preventScroll: true });
  }, [focused]);
  function send() {
    if (!covered || reason || !text.trim()) return;
    void c.perform(() => c.ai('polish'));
  }
  const phase = c.locked ? 'generating' : reviewing ? 'review' : selected ? 'selected' : 'idle';
  const ready = new Set(c.progress?.batch.entries.map((e) => e.id));
  const unchanged = new Set(c.progress?.unchanged);
  function stageChip(id: string) {
    const name = c.labels.get(id) ?? c.targetName(id);
    const returned = ready.has(id);
    const status = c.t(
      returned ? 'previewReady' : unchanged.has(id) ? 'progressUnchanged' : 'progressWaiting',
    );
    const content = (
      <>
        <span>{name}</span>
        <small>{status}</small>
      </>
    );
    return returned ? (
      <button
        key={id}
        className="mw-flow-chip"
        data-ready
        title={name}
        onClick={() => c.previewGeneration(id)}
      >
        {content}
      </button>
    ) : (
      <span
        key={id}
        className="mw-flow-chip"
        data-live={!unchanged.has(id) || undefined}
        title={name}
      >
        {content}
      </span>
    );
  }
  const sendButton = (
    <button
      className="mw-flow-send mw-primary"
      disabled={!selected || !text.trim() || !!reason}
      title={reason || c.t('sendToAi')}
      aria-label={c.t('sendToAi')}
      onClick={send}
    >
      <Icon name="arrowUp" />
    </button>
  );
  const repeat = quotes.repeat && (
    <button disabled={quotes.repeat.disabled} onClick={quotes.repeat.restore}>
      {c.t('repeatLastQuotes').replace('{n}', String(quotes.repeat.count))}
    </button>
  );
  return (
    <section
      className="mw-writing-dock mw-flow"
      aria-label={c.t('nativeActions')}
      tabIndex={-1}
      data-view={c.view}
      data-phase={phase}
      data-locked={c.locked || undefined}
      data-expanded={(covered && focused) || undefined}
      onKeyDown={(e) => {
        if (
          e.key === 'Escape' &&
          !composing(e.nativeEvent) &&
          Date.now() > composingUntil.current
        ) {
          if (reviewing || focused) {
            e.stopPropagation();
            e.preventDefault();
            if (reviewing) c.openDrawer(null);
            else setFocused(false);
          }
        }
      }}
    >
      <React.Fragment key={phase}>
        {c.locked ? (
          <>
            <div className="mw-progress-track" aria-hidden="true">
              <i />
            </div>
            <div className="mw-flow-head mw-progress-head">
              <strong className="mw-active-targets" role="status">
                <span className="mw-spinner" aria-hidden="true" />
                {c.t(c.activeMode === 'polish' ? 'progressWriting' : 'progressGeneric')}
                {c.progress &&
                  ' · ' +
                    c
                      .t('progressCount')
                      .replace('{n}', String(ready.size + unchanged.size))
                      .replace('{m}', String(c.activeIds.length))}
              </strong>
              <small className="mw-progress-lock" title={c.t('progressLock')}>
                <Icon name="lock" />
                <span>{c.t('progressLock')}</span>
              </small>
              <GenerationProgress started={c.generationStarted} t={c.t} />
              <ActionButton
                editor={c}
                label="stop"
                icon={c.t('cancel')}
                queueable
                action={c.cancelAi}
              />
            </div>
            <div className="mw-flow-scope mw-progress-sections">{c.activeIds.map(stageChip)}</div>
          </>
        ) : reviewing ? (
          <AiReview editor={c} />
        ) : (
          <>
            <div className="mw-flow-head">
              {selected ? (
                <>
                  <SelectionBar editor={c} covered={covered} />
                  {covered && focused && selected && (
                    <div className="mw-flow-scope">
                      {c.targets.cards.slice(0, 3).map((i) => (
                        <button
                          type="button"
                          key={itemKey(i)}
                          className="mw-flow-chip"
                          title={scopeLocation(c, i, true)}
                          onClick={() =>
                            c.chooseItems(c.targets.cards.filter((v) => itemKey(v) !== itemKey(i)))
                          }
                        >
                          {scopeLocation(c, i, true)} <Icon name="close" />
                        </button>
                      ))}
                      {c.targets.cards.length > 3 && <span>+{c.targets.cards.length - 3}</span>}
                    </div>
                  )}
                  {!covered && (
                    <small className="mw-range-synced">{quoted && c.t('rangeSynced')}</small>
                  )}
                  {covered && !focused && writable && (
                    <button className="mw-flow-prompt" onClick={() => setFocused(true)}>
                      {text || c.t('writeHere')}
                    </button>
                  )}
                  {covered && !focused && writable && sendButton}
                </>
              ) : (
                <>
                  <Icon name="ai" />
                  <span className="mw-flow-idle">
                    {c.t(
                      !covered && quotes.awaiting
                        ? 'waitingModel'
                        : c.navigation.hasContent
                          ? covered
                            ? 'pickTarget'
                            : 'dockSelectHint'
                          : 'dockEmptyDocumentHint',
                    )}
                  </span>
                  {c.navigation.hasContent && !quotes.awaiting && (
                    <button
                      className="mw-ghost"
                      onClick={() => c.chooseItems([c.pickScope(c.snapshot!.root.id)])}
                    >
                      {c.t('selectWhole')}
                    </button>
                  )}
                  {c.view === 'preview' && !quotes.canSync && !!quotes.quotes.length && (
                    <SelectionBar
                      editor={c}
                      covered={covered}
                      quoteCount={new Set(quotes.quotes.map((q) => q.code)).size}
                    />
                  )}
                  {!quotes.awaiting && repeat}
                  {covered && sendButton}
                </>
              )}
              {c.aiReviewCount > 0 && (
                <button className="mw-resume" onClick={() => c.enterReview()}>
                  {c.t('resumeReview')} ({c.aiReviewCount})
                </button>
              )}
            </div>
            {covered && focused && selected && writable && (
              <>
                <textarea
                  ref={input}
                  rows={2}
                  aria-label={c.t('instruction')}
                  placeholder={c.t('writingPlaceholder')}
                  value={text}
                  maxLength={maxWritingInstruction}
                  onChange={(e) => c.setInstruction(e.target.value)}
                  onCompositionEnd={() => {
                    composingUntil.current = Date.now() + 60;
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.key !== 'Enter' ||
                      e.shiftKey ||
                      e.ctrlKey ||
                      e.altKey ||
                      e.metaKey ||
                      composing(e.nativeEvent) ||
                      Date.now() <= composingUntil.current
                    )
                      return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) send();
                  }}
                />
                <div className="mw-flow-compose">
                  <WritingActions {...row} />
                  <small>{c.t('stagedOnly')}</small>
                  {sendButton}
                </div>
              </>
            )}
            {!covered && selected && !mounted && <WritingActions {...row} />}
            {selected && (!writable || (!covered && !!reason)) && (
              <small className="mw-flow-hint">{reason}</small>
            )}
          </>
        )}
      </React.Fragment>
    </section>
  );
}
