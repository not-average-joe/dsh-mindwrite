import { OnboardingHint } from './OnboardingHint.tsx';
import { GenerationProgress } from './GenerationProgress.tsx';
import React, { useRef } from 'react';
import { isBranch, referenceCharacterLimit, type ScopeItem } from '../../selection-scope.ts';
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
        const label = c.t(
          ref
            ? compact
              ? 'scopeReferenceShort'
              : 'scopeReference'
            : compact
              ? 'scopeEdit'
              : 'scopeWritable',
        );
        const access = whole ? c.t(ref ? 'scopeWholeReference' : 'scopeWholeEditable') : label;
        const places = c.t('scopePlaces').replace('{n}', String(n));
        const count = showSections ? scopeSections(c, size.sections) : compact ? n : places;
        const description = [
          whole ? access : c.t(ref ? 'scopeReference' : 'scopeWritable'),
          showSections ? scopeSections(c, size.sections) : places,
          scopeWords(c, size.words),
        ].join(' · ');
        return (
          <span
            key={String(ref)}
            data-access={ref ? 'reference' : 'edit'}
            title={description}
            aria-label={description}
          >
            <b>
              {access}
              {showSections ? ' · ' : ' '}
              {count}
            </b>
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

function canSwitch(c: WithEditor['editor'], i: ScopeItem) {
  return (
    !i.reviewBatch &&
    !i.paragraph &&
    (!i.field || i.field === 'body') &&
    i.nodeId !== c.snapshot?.root.id &&
    c.scopeModel.sectionCount(i.nodeId) > 1
  );
}

function ScopeSwitch({ editor: c, item }: WithEditor & { item: ScopeItem }) {
  const chapter = isBranch(item);
  const label = c.t(chapter ? 'scopeThisBody' : 'scopeWholeChapter');
  return (
    <button
      type="button"
      className="mw-scope-switch"
      data-access={item.readOnly ? 'reference' : 'edit'}
      disabled={c.locked || c.busy}
      title={scopeLocation(c, item, true) + ' · ' + label}
      aria-label={label + ' · ' + scopeLocation(c, item, true)}
      onClick={() => c.setSectionScope(item, !chapter)}
    >
      {chapter && c.navigation.editorWidth < breakpoints.narrow ? c.t('scopeThisShort') : label}
    </button>
  );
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
                : 'scopeWritable';
            return (
              <div className="mw-scope-detail" key={itemKey(item)}>
                <div>
                  <b data-access={item.readOnly ? 'reference' : 'edit'}>{c.t(access)}</b>{' '}
                  <span>{scopeLocation(c, item, true)}</span>
                </div>
                {!item.reviewBatch && (
                  <small>
                    {[
                      isBranch(item)
                        ? scopeSections(c, size.sections)
                        : canSwitch(c, item)
                          ? c.t('scopeThisBody')
                          : '',
                      size.folded ? c.t('scopeFolded').replace('{n}', String(size.folded)) : '',
                      scopeWords(c, size.words),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                )}
                {canSwitch(c, item) && <ScopeSwitch editor={c} item={item} />}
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
  const single = count === 1 && c.targets.cards[0];
  return (
    <>
      {count > 0 && (
        <>
          <ScopeSummary editor={c} />
          {!c.locked && c.targets.guard !== 'normal' && (
            <span className="mw-scope-warning" title={c.t('scopeLargeHint')}>
              {c.t(compact ? 'scopeLargeShort' : 'scopeLarge')}
            </span>
          )}
          {!c.locked && single && canSwitch(c, single) && <ScopeSwitch editor={c} item={single} />}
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
