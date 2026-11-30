import { flatten, type MindNode } from '../model.ts';
import type { NumberedTitle } from '../numbering.ts';
import { reviewDiff } from '../review-diff.ts';
import type { PaperSpan, PreviewParagraph } from './paper-projection.ts';
import type { StructureMark, StructureProjection } from './structure-projection.ts';
import { formerNumber, structureBadge, structureNumber } from './structure-copy.ts';

export function structureReadingLines(
  node: MindNode,
  mark: StructureMark,
  preview: StructureProjection,
  originalNumbers: Map<string, NumberedTitle>,
  language: string,
) {
  const numbered = preview.numbers.get(node.id);
  const next = numbered?.title ?? node.title;
  const before = originalNumbers.get(mark.id)?.title ?? mark.before?.title;
  const removed = mark.kind === 'delete' || mark.kind === 'merge-source' || mark.kind === 'origin';
  const prefix = numbered?.prefix.trim();
  const number = structureNumber(prefix, mark.kind, language);
  const previous =
    !removed && mark.oldNumber && mark.oldNumber !== prefix
      ? formerNumber(mark.oldNumber, language)
      : undefined;
  const title: PaperSpan[] =
    before && next !== before && !removed
      ? [{ text: before, change: 'removed' }, { text: ' → ' }, { text: next, change: 'added' }]
      : [{ text: next, ...(removed && { change: 'removed' as const }) }];
  const oldBody = mark.before?.body ?? '';
  const summary: PaperSpan[] =
    mark.kind === 'split' && node.body
      ? [
          { text: language.startsWith('zh') ? '概括：' : 'Summary: ' },
          { text: node.body, change: 'added' },
        ]
      : [];
  let body: PaperSpan[];
  if (removed || mark.kind === 'add') {
    body = [{ text: node.body, change: removed ? 'removed' : 'added' }];
  } else if (mark.kind === 'split') {
    body = [{ text: oldBody, change: 'removed' }];
  } else if (oldBody !== node.body) {
    body = reviewDiff(oldBody, node.body).merged.map(({ text, kind }) => ({
      text,
      ...(kind !== 'same' && { change: kind }),
    }));
  } else body = [{ text: node.body }];
  return { title, number, previous, body, summary, badge: structureBadge(mark, preview, language) };
}

export function markStructurePaper(
  paragraphs: PreviewParagraph[],
  preview: StructureProjection,
  originalNumbers: Map<string, NumberedTitle>,
  language: string,
) {
  // Attach existing paper fragments to their manuscript nodes. Extra fragments from independent
  // text/children proposals keep their relative position after the preceding printed node.
  const sections = new Map<string, PreviewParagraph[]>(),
    extras = new Map<string, PreviewParagraph[]>();
  let preceding = preview.root.id;
  for (const p of paragraphs) {
    const virtual = !preview.numbers.has(p.id);
    if (!virtual) preceding = p.id;
    const map = virtual ? extras : sections;
    const group = map.get(preceding) ?? [];
    group.push(p);
    map.set(preceding, group);
  }
  const result: PreviewParagraph[] = [];
  for (const { node, depth } of flatten(preview.root)) {
    const mark = preview.marks.get(node.id);
    const printed = sections.get(node.id) ?? [];
    if (!mark) result.push(...printed);
    else if (mark.kind === 'renumber') {
      const [first, ...rest] = printed;
      if (first)
        result.push(
          {
            ...first,
            structure: {
              kind: mark.kind,
              previous: mark.oldNumber && formerNumber(mark.oldNumber, language),
            },
          },
          ...rest,
        );
    } else {
      const { title, number, previous, body, summary, badge } = structureReadingLines(
        node,
        mark,
        preview,
        originalNumbers,
        language,
      );
      const line: PreviewParagraph = {
        id: node.id,
        depth,
        paragraph: 0,
        kind: 'heading',
        centered: false,
        indent: false,
        structure: { kind: mark.kind, badge, previous },
        spans: [...(number ? [{ text: number + ' ' }] : []), ...title],
      };
      result.push(line);
      if (mark.kind !== 'origin' && body.some((s) => s.text))
        result.push({
          ...line,
          kind: 'body',
          paragraph: 1,
          structure: { kind: mark.kind },
          spans: body,
        });
      if (summary.length)
        result.push({
          ...line,
          kind: 'body',
          paragraph: 2,
          structure: { kind: mark.kind },
          spans: summary,
        });
    }
    result.push(...(extras.get(node.id) ?? []));
  }
  for (const [i, p] of result.entries()) {
    if (!p.structure || p.structure.kind === 'renumber') continue;
    const grouped = (other?: PreviewParagraph) =>
      !!other?.structure && other.structure.kind !== 'renumber';
    p.structure.first = !grouped(result[i - 1]);
    p.structure.last = !grouped(result[i + 1]);
  }
  return result;
}

/** The placeholder participates in the same page measurements as author paragraphs. */
export function withCreatingSection(paragraphs: PreviewParagraph[], parentId: string) {
  const index = paragraphs.findLastIndex((p) => p.id === parentId);
  if (index < 0) return paragraphs;
  const parent = paragraphs[index];
  const placeholder: PreviewParagraph = {
    id: parentId,
    depth: parent.depth + 1,
    paragraph: parent.paragraph + 1,
    kind: 'body',
    creating: true,
    centered: false,
    indent: false,
    spans: [],
  };
  return [...paragraphs.slice(0, index + 1), placeholder, ...paragraphs.slice(index + 1)];
}
