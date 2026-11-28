import type { MindNode } from '../model.ts';
import { mapCountLabel } from '../locales.ts';
import { breakpoints } from '../style-tokens.ts';
import { isBranch, type ScopeItem } from '../selection-scope.ts';
import type { EditorController } from './hooks/useEditor.ts';
import type { WritingAction } from './instruction.ts';
import { scopeNumber } from './navigation.ts';

/** A paragraph grant inside a reference chapter applies only to that paragraph. */
export function scopeMark(
  owners: ScopeItem[] = [],
  id: string,
  ordinal?: number,
): 'anchor' | 'reference' | 'covered' | undefined {
  const whole = owners.filter((i) => !i.reviewBatch && i.paragraph === undefined);
  const exact =
    ordinal === undefined
      ? whole.filter((i) => i.nodeId === id || i.anchors?.includes(id))
      : owners.filter((i) => !i.reviewBatch && i.paragraph === ordinal);
  if (exact.length) return exact.some((i) => i.readOnly) ? 'reference' : 'anchor';
  if (whole.length) return whole.some((i) => i.readOnly) ? 'reference' : 'covered';
}

export function scopeWords(c: EditorController, n: number, compact = false) {
  const value =
    compact && n >= 1000 ? Number((n / 1000).toFixed(1)) + 'k' : n.toLocaleString(c.language);
  return c.t(compact ? 'scopeCompactWords' : 'scopeWords').replace('{n}', value);
}

export function scopeSections(c: EditorController, n: number) {
  return c.language.startsWith('zh')
    ? c.t('chapterSize').replace('{n}', String(n))
    : mapCountLabel(c.language, n, 'sectionsCount');
}

export function scopeNodeCaption(c: EditorController, node: MindNode, compact = false) {
  const owners = c.targets.byNode.get(node.id) ?? [];
  const own = owners.filter((i) => !i.reviewBatch && i.nodeId === node.id);
  const labels: {
    kind: 'count' | 'folded' | 'reference' | 'paragraph' | 'read-paragraph';
    text: string;
  }[] = [];
  const mark = scopeMark(owners, node.id);
  if (mark === 'reference') labels.push({ kind: 'reference', text: c.t('scopeRead') });
  const branch = own.find(isBranch);
  if (branch && node.children.length) {
    const size = c.scopeModel.measure(branch);
    const sections = compact
      ? c.t('scopeCompactSections').replace('{n}', String(size.sections))
      : scopeSections(c, size.sections);
    labels.push({
      kind: 'count',
      text: [sections, scopeWords(c, size.words, true)].join(' · '),
    });
  } else if (own.some((i) => !i.paragraph) && node.children.length) {
    labels.push({ kind: 'count', text: c.t('scopeThisShort') });
  } else if (node.collapsed && node.children.length && !own.some((i) => i.paragraph)) {
    const hidden = c.scopeModel.sectionCount(node.id) - 1;
    const shortFolded = mark === 'covered' && compact && !c.language.startsWith('zh');
    const count = hidden === 1 ? 'scopeContainsOne' : 'scopeContains';
    labels.push({
      kind: mark === 'covered' ? 'folded' : 'count',
      text: c.t(shortFolded ? 'scopeFolded' : count).replace('{n}', String(hidden)),
    });
  }
  for (const item of own.filter((i) => i.paragraph)) {
    const access = item.readOnly
      ? c.t('scopeRead')
      : mark === 'reference'
        ? c.t('scopeEdit')
        : c.navigation.editorWidth >= breakpoints.narrow
          ? c.t('scopeSelected')
          : '';
    labels.push({
      kind: item.readOnly ? 'read-paragraph' : 'paragraph',
      text: [access, c.t('paragraphNumber').replace('{n}', String(item.paragraph))]
        .filter(Boolean)
        .join(' '),
    });
  }
  return labels;
}

export function scopeLocation(c: EditorController, item: ScopeItem, withTitle = false) {
  const node = c.numbers.get(item.nodeId);
  const number = c.snapshot && scopeNumber(c.snapshot.root, c.numbers, item.nodeId, c.scheme);
  const position = item.scopeKind === 'document' ? c.t('scopeWholeDocument') : number;
  let name = position
    ? [position, withTitle && node?.title].filter(Boolean).join(' ')
    : c.targetName(item.nodeId);
  if (item.paragraph)
    name +=
      (withTitle ? ' · ' : c.language.startsWith('zh') ? '' : ' ') +
      c.t('paragraphNumber').replace('{n}', String(item.paragraph));
  else if (!isBranch(item) && c.scopeModel.sectionCount(item.nodeId) > 1)
    name += ' (' + c.t('scopeThisShort') + ')';
  return name;
}

export function scopeSentence(c: EditorController, custom: boolean, preset?: WritingAction) {
  const join = (items: ScopeItem[]) =>
    new Intl.ListFormat(c.language, { type: 'conjunction' }).format(
      items.map((i) => scopeLocation(c, i)),
    );
  const editable = join(c.orderedItems.filter((i) => !i.readOnly && !i.reviewBatch));
  const references = join(c.orderedItems.filter((i) => i.readOnly && !i.reviewBatch));
  const action = c.t(
    custom
      ? 'scopeCustom'
      : !preset
        ? 'scopePreview'
        : (
            {
              polishHint: 'scopePolish',
              elaborateHint: 'scopeElaborate',
              shortenHint: 'scopeShorten',
              formalHint: 'scopeFormal',
              conversationalHint: 'scopeConversational',
              continueHint: 'scopeContinue',
            } as const
          )[preset.hint],
  );
  const sentence = action.replace('{items}', () => editable);
  return c
    .t(references ? 'scopeWithReference' : 'scopeSentence')
    .replace('{action}', () => sentence)
    .replace('{items}', () => references);
}

export function lockedScopeLabel(c: EditorController) {
  const { activeIds: ids, activeOrdinals, snapshot } = c;
  if (!ids.length || !snapshot) return c.t('scopeLocked');
  const size = scopeSections(c, ids.length);
  const whole =
    !activeOrdinals.size &&
    ids.includes(snapshot.root.id) &&
    ids.length === c.scopeModel.sectionCount(snapshot.root.id);
  const first = ids[0];
  const ordinals = Array.from(activeOrdinals.get(first) ?? []);
  const number =
    scopeNumber(snapshot.root, c.numbers, first, c.scheme) ||
    c.numbers.get(first)?.title ||
    c.targetName(first);
  const start = [
    number,
    ...ordinals.map((n) => c.t('paragraphNumber').replace('{n}', String(n))),
  ].join(' ');
  const name = whole
    ? c.t('scopeWholeSize').replace('{size}', size)
    : ids.length === 1
      ? start
      : c
          .t('scopeLockedItems')
          .replace('{first}', () => start)
          .replace('{size}', size);
  return c.t('scopeGenerating').replace('{items}', () => name);
}
