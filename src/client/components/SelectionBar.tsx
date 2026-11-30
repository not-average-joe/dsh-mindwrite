import { OnboardingHint } from './OnboardingHint.tsx';
import { GenerationProgress } from './GenerationProgress.tsx';
import React, { useRef } from 'react';
import { isBranch, referenceCharacterLimit } from '../../selection-scope.ts';
import { itemKey } from '../selection.ts';
import { scopeLocation, scopeSections, scopeWords } from '../scope-presentation.ts';
import { breakpoints } from '../../style-tokens.ts';
import { Icon } from './Icon.tsx';
import type { WithEditor } from './toolbar.tsx';

export function ScopeSummary({ editor: c }: WithEditor) {
  const compact = c.navigation.editorWidth < breakpoints.narrow;
  const cards = c.targets.cards;
  const pending = cards.filter((i) => i.reviewBatch).length;
  return (
    <span className="mw-scope-summary" aria-live="polite" aria-atomic="true">
      {([false, true] as const).map((ref) => {
        const items = cards.filter((i) => !i.reviewBatch && !!i.readOnly === ref);
        const n = items.length;
        if (!n) return null;
        const size = ref ? c.targets.readOnly : c.targets.writable;
        const whole = items.some((i) => i.scopeKind === 'document');
        const showSections = whole || (cards.length === 1 && isBranch(items[0]));
        const access = whole
          ? c.t(ref ? 'scopeWholeReference' : 'scopeWholeDocument')
          : ref
            ? c.t('scopeRead')
            : '';
        const places = c.t('scopePlaces').replace('{n}', String(n));
        const count = showSections ? scopeSections(c, size.sections) : places;
        const label = [access, count].filter(Boolean).join(' · ');
        const description = label + ' · ' + scopeWords(c, size.words);
        return (
          <span
            key={String(ref)}
            data-access={ref ? 'reference' : 'edit'}
            title={description}
            aria-label={description}
          >
            <b>{label}</b>
            {' · '}
            {scopeWords(c, size.words, compact)}
          </span>
        );
      })}
      {!!pending && (
        <span>
          {c.t('reviewState')} {pending}
        </span>
      )}
    </span>
  );
}

export function ReferenceLimit({ editor: c }: WithEditor) {
  return c.targets.referenceTruncated ? (
    <small className="mw-scope-warning">
      {c
        .t('scopeReferenceLimit')
        .replace('{n}', referenceCharacterLimit.toLocaleString(c.language))}
    </small>
  ) : null;
}

export function ScopeDetails({ editor: c }: WithEditor) {
  const details = useRef<HTMLDetailsElement>(null);
  return (
    <details
      className="mw-selection-names"
      ref={details}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !details.current?.open) return;
        e.stopPropagation();
        e.preventDefault();
        details.current.open = false;
        details.current.querySelector('summary')?.focus();
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node))
          e.currentTarget.open = false;
      }}
    >
      <summary title={c.t('scopeDetails')}>
        {c.t('scopeDetails')}
        <Icon name="up" />
      </summary>
      <div className="mw-scope-detail-list">
        <small>{c.t('scopeAccess')}</small>
        {c.orderedItems
          .toSorted((a, b) => Number(!!a.readOnly) - Number(!!b.readOnly))
          .map((item) => {
            const size = c.scopeModel.measure(item);
            const access = item.reviewBatch
              ? item.readOnly
                ? 'scopePendingRead'
                : 'scopePendingEdit'
              : item.readOnly
                ? 'scopeReference'
                : undefined;
            return (
              <div className="mw-scope-detail" key={itemKey(item)}>
                <div>
                  {access && (
                    <b data-access={item.readOnly ? 'reference' : 'edit'}>{c.t(access)}</b>
                  )}
                  <span>{scopeLocation(c, item, true)}</span>
                </div>
                {!item.reviewBatch && (
                  <small>
                    {[
                      isBranch(item) && scopeSections(c, size.sections),
                      size.folded ? c.t('scopeFolded').replace('{n}', String(size.folded)) : '',
                      scopeWords(c, size.words),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                )}
              </div>
            );
          })}
        {c.targets.conflict && <small className="mw-scope-warning">{c.t('scopeConflict')}</small>}
        <ReferenceLimit editor={c} />
        <OnboardingHint editor={c} inDetails />
      </div>
    </details>
  );
}

export function SelectionBar({
  editor: c,
  quoteCount = 0,
  covered = false,
}: WithEditor & { quoteCount?: number; covered?: boolean }) {
  const count = c.targets.cards.length;
  const compact = c.navigation.editorWidth < breakpoints.narrow;
  return (
    <>
      {count > 0 && (
        <>
          <ScopeSummary editor={c} />
          <ScopeDetails editor={c} />
        </>
      )}
      {count === 0 && quoteCount > 0 && (
        <div className="mw-selection-fallback">
          <span role="status">
            {c.t('selectionCount').replace('{n}', String(quoteCount))} ·{' '}
            {c.t(covered ? 'chatSelectionHint' : 'selectionChatHint')}
          </span>
          <small>{c.t('clearQuoteHint')}</small>
        </div>
      )}
      {c.locked && (
        <span
          className="mw-active-targets"
          role="status"
          title={[c.t('scopeLocked'), c.targetLine('activeNames', c.activeIds)].join(' · ')}
        >
          <span className="mw-spinner" aria-hidden="true" />{' '}
          {c.t(compact ? 'busyState' : 'scopeLocked')}
          <GenerationProgress started={c.generationStarted} t={c.t} />
        </span>
      )}
      {count > 0 && (
        <button
          className="mw-flow-clear"
          data-return-to-surface
          onClick={c.clearSelection}
          aria-label={c.t('clearTreeSelection')}
          title={c.t('clearTreeSelection')}
        >
          {compact && c.language.startsWith('en') ? (
            <Icon name="close" />
          ) : (
            c.t('clearTreeSelection')
          )}
        </button>
      )}
    </>
  );
}
