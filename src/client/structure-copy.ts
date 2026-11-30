import type { StructureMark, StructureProjection } from './structure-projection.ts';

export const creatingChildren = (language: string) =>
  language.startsWith('zh') ? '正在创建下级…' : 'Creating child sections…';

export const formerNumber = (number: string, language: string) =>
  language.startsWith('zh') ? '原' + number : 'Previously ' + number;

export function structureNumber(
  prefix: string | undefined,
  kind: StructureMark['kind'],
  language: string,
) {
  const number = prefix?.trim();
  return number && ['delete', 'merge-source', 'origin'].includes(kind)
    ? formerNumber(number, language)
    : number;
}

export function addedChildren(n: number, language: string) {
  return language.startsWith('zh')
    ? `新增 ${n} 个下级`
    : `Add ${n} ${n === 1 ? 'child' : 'children'}`;
}

export function structureBadge(
  mark: StructureMark,
  preview: StructureProjection,
  language: string,
) {
  const chinese = language.startsWith('zh');
  if (mark.kind === 'merge-source') {
    const heading = mark.targetId && preview.numbers.get(mark.targetId);
    const target = heading && (heading.prefix.trim() || heading.title);
    return target
      ? chinese
        ? '并入' + target
        : 'Merge into ' + target
      : chinese
        ? '并入'
        : 'Merged source';
  }
  const names = {
    add: ['新增', 'New'],
    split: ['已拆分', 'Split'],
    merge: ['合并', 'Merged'],
    move: ['移至此', 'Moved here'],
    origin: ['已移出', 'Moved out'],
    rename: ['改标题', 'Renamed'],
    delete: ['删除', 'Delete'],
    edit: ['修改', 'Edited'],
    renumber: ['', ''],
  };
  return names[mark.kind][chinese ? 0 : 1];
}

export type StructureCounts = StructureProjection['counts'] & { mergeSources?: number };

export function structureCounts(preview: StructureProjection): StructureCounts {
  const mergeSources = preview.counts.merge
    ? [...preview.marks.values()].filter((mark) => mark.kind === 'merge-source').length
    : 0;
  return { ...preview.counts, mergeSources };
}

export function combinedStructureCounts(groups: StructureCounts[]): StructureCounts {
  const total: StructureCounts = {};
  for (const group of groups) {
    for (const kind of Object.keys(group) as (keyof StructureCounts)[]) {
      total[kind] = (total[kind] ?? 0) + (group[kind] ?? 0);
    }
  }
  return total;
}

export function structureSummary(counts: StructureCounts, language: string) {
  const result: { kind: keyof StructureProjection['counts']; text: string }[] = [];
  const labels = {
    add: ['新增', 'Add'],
    split: ['拆分', 'Split'],
    merge: ['合并', 'Merge'],
    move: ['移动', 'Move'],
    rename: ['改标题', 'Rename'],
    delete: ['删除', 'Delete'],
  };
  const chinese = language.startsWith('zh');
  for (const kind of Object.keys(labels) as (keyof typeof labels)[]) {
    const n = counts[kind];
    if (!n || (kind === 'split' && counts.add)) continue;
    let text;
    if (kind === 'add') text = addedChildren(n, language);
    else if (kind === 'merge') {
      const sources = counts.mergeSources ?? 0;
      text = chinese ? `合并 ${n + sources} 项为 ${n} 项` : `Merge ${n + sources} items into ${n}`;
    } else {
      const [zh, en] = labels[kind];
      text = chinese ? `${zh} ${n} 项` : `${en} ${n} ${n === 1 ? 'item' : 'items'}`;
    }
    result.push({ kind, text });
  }
  return result;
}
