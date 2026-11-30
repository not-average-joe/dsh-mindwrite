import { createHash } from 'node:crypto';
import { loadSafeDocx } from './docx-safety.ts';
import type { ImportResult } from './import.ts';
import { flatten } from './model.ts';
import { all, elements, is, main, parse, visible, W14, W, xml } from './original-word-xml.ts';

export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export interface Binding {
  index: number;
  tag: string;
  hash: string;
  before?: string;
  after?: string;
  paraId?: string;
}
export interface SourceRow {
  nodeId: string;
  kind: 'heading' | 'body';
  // Projection can differ from XML text (automatic labels, footnote markers, tables).
  text: string;
  block?: number;
  native?: boolean;
  inline?: string;
}
export interface OriginalWordMap {
  version: 1;
  sha256: string;
  rootId: string;
  rootTitle: string;
  blocks: Binding[];
  rows: SourceRow[];
  depth: Record<string, number>;
}
export async function openWord(bytes: Buffer) {
  const zip = loadSafeDocx(bytes);
  const source = await zip.file(main)!.async('string');
  const strictUri = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
  // Work against one OOXML vocabulary while retaining the package's original
  // conformance class when serializing the only part we modify.
  function normalize(s: string, from: string, to: string) {
    return s.replace(
      /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<[a-z_](?:[^>"']|"[^"]*"|'[^']*')*>/giu,
      (tag) => {
        if (tag[1] === '!' || tag[1] === '?') return tag;
        return tag.replace(
          /(\s+)([^\s=]+)(\s*=\s*)(["'])([\s\S]*?)\4/gu,
          (full, space, key, eq, quote, value) =>
            (key === 'xmlns' || key.startsWith('xmlns:')) && value === from
              ? space + key + eq + quote + to + quote
              : full,
        );
      },
    );
  }
  const parsed = parse(source);
  const strict = parsed.documentElement.namespaceURI === strictUri;
  const dom = strict ? parse(normalize(source, strictUri, W)) : parsed;
  const serialize = (d: Document) => (strict ? normalize(xml(d), W, strictUri) : xml(d));
  const body = all(dom, 'body')[0];
  if (!body) throw new Error('原稿缺少正文部件');
  const blocks = elements(body);
  const bindings: Binding[] = blocks.map((e, index) => {
    const paraId = e.getAttributeNS(W14, 'paraId');
    const hash = digest(is(e, 'p') && visible(e) ? visible(e) : xml(e));
    return { index, tag: e.localName, hash, ...(paraId && { paraId }) };
  });
  for (const b of bindings) {
    b.before = bindings[b.index - 1]?.hash;
    b.after = bindings[b.index + 1]?.hash;
  }
  return { zip, dom, body, blocks, bindings, serialize };
}
export async function buildOriginalWordMap(
  bytes: Buffer,
  imported: ImportResult,
): Promise<OriginalWordMap> {
  const { blocks, bindings } = await openWord(bytes);
  const nodes = new Map(flatten(imported.root).map(({ node }) => [node.id, node]));
  const rows: SourceRow[] = [];
  let index = 0;
  const clean = (s: string) => s.replace(/\s+/gu, ' ').trim();
  for (const e of imported.paragraphs) {
    const text = clean(e.authorText ?? e.text);
    const matches = (block: Element) => {
      if (e.evidence === 'table') return is(block, 'tbl');
      if (!is(block, 'p')) return false;
      const raw = clean(visible(block));
      if (!raw) return false;
      if (raw === text) return true;
      if (all(block, 'numPr').length && text.endsWith(raw)) return true;
      if (all(block, 'footnoteReference').length || all(block, 'endnoteReference').length)
        return text.replace(/\[\d+\]/gu, '') === raw;
      return false;
    };
    let match = index;
    while (match < blocks.length && !matches(blocks[match])) match++;
    if (match === blocks.length) match = -1;
    const source = match === -1 ? undefined : blocks[match];
    if (source) index = match + 1;
    const node = nodes.get(e.nodeId)!;
    const table = e.evidence === 'table';
    const tableText =
      table &&
      imported.report.tables?.find(
        (t) =>
          t.index ===
          rows.filter((r) => r.block !== undefined && is(blocks[r.block], 'tbl')).length + 1,
      )?.method === 'original-note' &&
      !node.body.includes(e.text)
        ? ''
        : e.text;
    const row: SourceRow = {
      nodeId: e.nodeId,
      kind: e.kind,
      text: tableText,
      ...(source && { block: match }),
    };
    if (
      e.nativeList ||
      (source && all(source, 'numPr').length && !clean(visible(source)).startsWith(text))
    )
      row.native = true;
    if (
      source &&
      e.kind === 'heading' &&
      e.nodeId !== imported.root.id &&
      node.body &&
      e.text.startsWith(node.title) &&
      e.text !== node.title
    ) {
      const tail = e.text.slice(node.title.length).trimStart();
      if (tail && node.body.startsWith(tail)) row.inline = tail;
    }
    rows.push(row);
  }
  return {
    version: 1,
    sha256: digest(bytes),
    rootId: imported.root.id,
    rootTitle: imported.root.title,
    blocks: bindings,
    rows,
    depth: Object.fromEntries(flatten(imported.root).map(({ node, depth }) => [node.id, depth])),
  };
}

// ID, original contents, adjacent contents and position are independent signals.
// A positional guess alone can attach the author's change to the wrong paragraph.
export function locate(
  map: OriginalWordMap,
  actual: Binding[],
  same: boolean,
): Map<number, number> {
  const result = new Map<number, number>(),
    used = new Set<number>();
  if (same) {
    if (
      map.blocks.length !== actual.length ||
      map.blocks.some(
        (b, i) => b.index !== i || b.tag !== actual[i].tag || b.hash !== actual[i].hash,
      )
    )
      throw new Error('导入映射与原稿段落指纹不一致，请恢复对应的映射');
    for (const b of map.blocks) result.set(b.index, b.index);
    return result;
  }
  for (const b of map.blocks) {
    const candidates = actual.filter((a) => a.tag === b.tag && !used.has(a.index));
    const ids = b.paraId ? candidates.filter((a) => a.paraId === b.paraId) : [];
    const exact = candidates.filter((a) => a.hash === b.hash);
    let selected = ids.length === 1 ? ids[0] : undefined;
    if (!selected && exact.length === 1) selected = exact[0];
    if (!selected && exact.length > 1) {
      const scores = exact
        .map((a) => ({
          a,
          score:
            Number(!!b.before && a.before === b.before) + Number(!!b.after && a.after === b.after),
        }))
        .sort((a, c) => c.score - a.score);
      if (scores[0].score > scores[1].score) selected = scores[0].a;
    }
    if (!selected && !exact.length && !ids.length) {
      const neighbors = candidates.filter(
        (a) =>
          a.index === b.index &&
          (b.before === undefined || a.before === b.before) &&
          (b.after === undefined || a.after === b.after) &&
          (b.before !== undefined || b.after !== undefined),
      );
      if (neighbors.length === 1) selected = neighbors[0];
    }
    if (!selected)
      throw new Error(
        '新原稿中的第 ' + (b.index + 1) + ' 块已删除或无法唯一定位，请使用导入时的基线或重新导入',
      );
    result.set(b.index, selected.index);
    used.add(selected.index);
  }
  return result;
}
