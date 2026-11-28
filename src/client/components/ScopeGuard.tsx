import React, { useMemo } from 'react';
import { scopeLocation, scopeSections, scopeWords } from '../scope-presentation.ts';
import type { WithEditor } from './toolbar.tsx';
export function ScopeGuard({ editor: c, confirm }: WithEditor & { confirm: () => void }) {
  const { guard, writable, cards } = c.targets;
  const whole = cards.some((i) => !i.readOnly && i.scopeKind === 'document');
  const chapters = useMemo(() => {
    const choices = [];
    for (const node of c.snapshot?.root.children ?? []) {
      if (node.kind === 'preamble') continue;
      const chapter = c.pickScope(node.id);
      const items = whole
        ? [chapter]
        : cards.filter((i) => !i.readOnly && c.scopeModel.covers(chapter, i));
      if (items.length)
        choices.push({
          node,
          items,
          size: whole ? c.scopeModel.measure(chapter) : c.scopeModel.resolve(items).writable,
        });
    }
    return choices;
  }, [c.scopeModel, cards, whole]);
  return (
    <div className="mw-scope-guard" role="group" aria-label={c.t('scopeLarge')}>
      <small role="status">
        {whole
          ? c.t('scopeWholeHint')
          : [
              c.t('scopeLargeHint'),
              scopeSections(c, writable.sections),
              scopeWords(c, writable.words),
            ].join(' · ')}
      </small>
      <div className="mw-guard-actions">
        <select
          className="mw-primary"
          aria-label={c.t('scopeChooseChapter')}
          value=""
          disabled={!chapters.length || c.busy}
          onChange={(e) => {
            const choice = chapters.find(({ node }) => node.id === e.target.value);
            if (choice) c.chooseItems([...choice.items, ...cards.filter((i) => i.readOnly)]);
          }}
        >
          <option value="" disabled>
            {c.t('scopeChooseChapter')}
          </option>
          {chapters.map(({ node, size }) => (
            <option key={node.id} value={node.id}>
              {scopeLocation(c, { nodeId: node.id, scopeKind: 'branch' }, true)} ·{' '}
              {scopeSections(c, size.sections)} · {scopeWords(c, size.words)}
            </option>
          ))}
        </select>
        {guard === 'confirm' && (
          <button
            type="button"
            className="mw-scope-confirm"
            disabled={c.busy}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            onClick={confirm}
          >
            {c
              .t(whole ? 'scopeConfirmDocument' : 'scopeConfirmRange')
              .replace('{n}', writable.words.toLocaleString(c.language))}
          </button>
        )}
      </div>
    </div>
  );
}
