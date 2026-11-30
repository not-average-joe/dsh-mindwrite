import { flatten, makeNode, MindError, type MindDocument } from './model.ts';
import { profileFor } from './document-profile.ts';
import { numberedTitles } from './numbering.ts';
import { exportDocx } from './office.ts';
import { wordStyles } from './word-headings.ts';
import { trackStructure } from './original-word-revisions.ts';
import {
  digest,
  locate,
  openWord,
  type OriginalWordMap,
  type SourceRow,
} from './original-word-map.ts';
import {
  all,
  children,
  clone,
  el,
  elements,
  FormatFallback,
  is,
  main,
  newParagraph,
  parse,
  patchText,
  property,
  protectedText,
  set,
  visible,
  W,
  type Revision,
} from './original-word-xml.ts';
export { buildOriginalWordMap, type OriginalWordMap } from './original-word-map.ts';

type Fallback = { nodeId: string; reason: string; paragraph: number; kind: 'structure' | 'text' };
type Request = {
  nodeId: string;
  depth: number;
  paragraph: number;
  text: string;
  heading?: boolean;
  row?: SourceRow;
  block?: number;
  opaque?: boolean;
  nativeText?: string;
};
type Word = Awaited<ReturnType<typeof openWord>>;

function requests(map: OriginalWordMap, doc: MindDocument): Request[] {
  if (doc.root.id !== map.rootId) throw new Error('原稿映射属于另一份文稿');
  const rowsByNode = new Map<string, SourceRow[]>();
  for (const row of map.rows) {
    const rows = rowsByNode.get(row.nodeId) ?? [];
    rows.push(row);
    rowsByNode.set(row.nodeId, rows);
  }
  const titles = numberedTitles(doc.root, profileFor(doc));
  const requests: Request[] = [];
  const used = new Set<SourceRow>();
  const bodyRows = map.rows.filter((r) => r.kind === 'body' && r.text);
  const byText = new Map<string, SourceRow[]>();
  for (const r of bodyRows) {
    const rows = byText.get(r.text) ?? [];
    rows.push(r);
    byText.set(r.text, rows);
  }
  for (const { node, depth } of flatten(doc.root)) {
    const title = titles.get(node.id)!;
    const old = rowsByNode.get(node.id) ?? [];
    const heads = old.filter((r) => r.kind === 'heading');
    const body = node.body ? node.body.split(/\r\n|\n|\r/u) : [];
    const base = { nodeId: node.id, depth };
    if (depth || heads.length || node.title !== map.rootTitle) {
      const lines = title.heading.split('\n');
      for (const [i, t] of lines.entries()) {
        const r = heads[i];
        let text = t,
          nativeText = title.title;
        if (r?.inline) {
          const first = body.shift() ?? '';
          const headBefore = r.text.slice(0, r.text.length - r.inline.length);
          const gap = headBefore.match(/\s*$/u)![0];
          text += gap + first;
          nativeText += gap + first;
        }
        requests.push({
          ...base,
          paragraph: 0,
          heading: true,
          row: r,
          block: r?.block,
          text,
          nativeText,
        });
      }
    }
    const local = (node.sourceIds ?? [node.id])
      .flatMap((id) => rowsByNode.get(id) ?? [])
      .filter((r) => r.kind === 'body' && r.text);
    for (let i = 0; i < body.length; i++) {
      let text = body[i];
      const ordinal = i + 1;
      // A table projection or a hard line break may occupy several editor lines.
      const group = local.find(
        (r) =>
          r.text.includes('\n') &&
          r.text.startsWith(text + '\n') &&
          r.text.split('\n').every((s, j) => s === body[i + j]) &&
          !used.has(r),
      );
      if (group) {
        text = group.text;
        i += text.split('\n').length - 1;
      }
      const exact = local.find((r) => r.text === text && !used.has(r));
      if (exact) used.add(exact);
      requests.push({ ...base, text, paragraph: ordinal, row: exact, block: exact?.block });
    }
  }
  // A split transfers paragraphs to a new node. Match unique exact text before
  // pairing the residual edited lines in each node's original order.
  for (const q of requests) {
    if (q.heading || q.row) continue;
    const matches = byText.get(q.text)?.filter((r) => !used.has(r));
    if (matches?.length === 1) {
      q.row = matches[0];
      q.block = q.row.block;
      used.add(q.row);
    }
  }
  const nodes = new Map(flatten(doc.root).map(({ node }) => [node.id, node]));
  for (const q of requests) {
    if (q.heading || q.row) continue;
    const node = nodes.get(q.nodeId)!;
    const local = (node.sourceIds ?? [node.id]).flatMap((id) => rowsByNode.get(id) ?? []);
    const following = requests
      .slice(requests.indexOf(q) + 1)
      .find((next) => next.nodeId === q.nodeId && next.row);
    const before = following ? local.indexOf(following.row!) : -1;
    const candidate = local.find(
      (r, i) => r.kind === 'body' && r.text && !used.has(r) && (before < 0 || i < before),
    );
    if (candidate) {
      q.row = candidate;
      q.block = candidate.block;
      used.add(candidate);
    }
  }
  // Rows supplied by Mammoth outside the main body (such as a footnote at the
  // end of the projection) are already present in their own original part.
  for (const r of map.rows.filter((r) => r.block === undefined)) {
    const q = requests.find((q) => q.row === r);
    if ((q && q.text !== r.text) || (!q && nodes.has(r.nodeId)))
      throw new Error('该段属于附注或嵌套部件，当前修改无法与原稿唯一对齐');
  }
  return requests.filter((q) => !q.row || q.block !== undefined);
}

function attachUnprojected(
  plan: Request[],
  map: OriginalWordMap,
  actual: Word,
  located: Map<number, number>,
  doc: MindDocument,
) {
  const originalBlocks = new Set(located.values());
  const bindings = new Map<number, SourceRow>();
  for (const row of map.rows)
    if (row.block !== undefined && row.text) bindings.set(located.get(row.block)!, row);
  const anchors = new Map<number, Request>();
  for (const q of plan)
    if (q.block !== undefined) {
      q.block = located.get(q.block)!;
      anchors.set(q.block, q);
    }
  const attachments = new Map<Request | undefined, Request[]>();
  const live = new Set(flatten(doc.root).map((r) => r.node.id));
  let prev: Request | undefined,
    owner = map.rootId,
    seenBinding = false;
  for (const [i, e] of actual.blocks.entries()) {
    if (is(e, 'sectPr')) continue;
    if (bindings.has(i)) {
      seenBinding = true;
      owner = bindings.get(i)!.nodeId;
      prev = anchors.get(i);
      continue;
    }
    if (!live.has(owner) && !prev) {
      if (!originalBlocks.has(i))
        throw new Error('插件删除的章节在新原稿中有新增内容，无法安全重新对齐');
      continue;
    }
    const q = {
      nodeId: prev?.nodeId ?? owner,
      depth: prev?.depth ?? 0,
      paragraph: prev?.paragraph ?? 0,
      text: visible(e),
      block: i,
      opaque: true,
    };
    const anchor =
      prev ?? (seenBinding ? plan.find((p) => p.nodeId === owner && p.heading) : undefined);
    const list = attachments.get(anchor) ?? [];
    list.push(q);
    attachments.set(anchor, list);
  }
  return [
    ...(attachments.get(undefined) ?? []),
    ...plan.flatMap((q) => [q, ...(attachments.get(q) ?? [])]),
  ];
}

function rangeHazards(blocks: Element[], plan: Request[]) {
  const positions = new Map(plan.map((q, i) => [q.block, i]));
  const hazards = new Map<number, string>(),
    starts = new Map<string, { index: number; e: Element }>(),
    cutRanges: { first: number; last: number; start: Element; end: Element }[] = [];
  for (const [i, block] of blocks.entries()) {
    for (const e of all(block, '*')) {
      const m = /^(bookmark|commentRange|perm|moveFromRange|moveToRange)(Start|End)$/u.exec(
        e.localName,
      );
      if (!m) continue;
      const key = m[1] + e.getAttributeNS(W, 'id');
      if (m[2] === 'Start') {
        starts.set(key, { index: i, e });
        continue;
      }
      const range = starts.get(key);
      if (!range) continue;
      const first = range.index;
      starts.delete(key);
      const pos = positions.get(first);
      let cut = false;
      for (let j = first; j <= i; j++)
        if (
          positions.get(j) !== undefined &&
          (pos === undefined || positions.get(j) !== pos + j - first)
        )
          cut = true;
      if (pos !== undefined && positions.get(i) === undefined) cut = true;
      if (cut) {
        cutRanges.push({ first, last: i, start: range.e, end: e });
        for (let j = first; j <= i; j++) hazards.set(j, '结构调整切断了原稿的书签或受保护范围');
      }
    }
  }
  return { hazards, cutRanges };
}
async function pluginTemplates() {
  const root = makeNode({ title: '占位', body: '正文占位', children: [{ title: '标题占位' }] });
  const word = await openWord(await exportDocx(root, 'none', undefined, 'omit', 'standard', true));
  return word.blocks.filter((e) => is(e, 'p'));
}

function keepObjects(from: Element, to: Element) {
  // Keep original relationship-bearing objects and paired anchors when replacing
  // ambiguous text. References stay connected to their unchanged package parts.
  for (const e of all(from, '*')) {
    if (
      [
        'drawing',
        'object',
        'pict',
        'footnoteReference',
        'endnoteReference',
        'commentReference',
      ].some((t) => is(e, t))
    ) {
      const run = el(to.ownerDocument!, 'r');
      run.appendChild(clone(e));
      to.appendChild(run);
    } else if (/^(?:bookmark|commentRange|perm)(?:Start|End)$/u.test(e.localName)) {
      if (e.localName.endsWith('Start')) to.insertBefore(clone(e), children(to, 'r')[0] ?? null);
      else to.appendChild(clone(e));
    }
  }
}

async function verify(source: Word, bytes: Buffer, expected: Element[]) {
  const reread = await openWord(bytes);
  const names = Object.keys(source.zip.files)
    .filter((n) => !source.zip.files[n].dir)
    .sort();
  const delivered = Object.keys(reread.zip.files)
    .filter((n) => !reread.zip.files[n].dir)
    .sort();
  if (JSON.stringify(names) !== JSON.stringify(delivered))
    throw new Error('回读核对失败：原稿部件列表改变');
  for (const n of names) {
    if (n === main) continue;
    const original = await source.zip.file(n)!.async('nodebuffer');
    if (!original.equals(await reread.zip.file(n)!.async('nodebuffer')))
      throw new Error('回读核对失败：' + n + ' 字节改变');
  }
  if (
    expected.length !== reread.blocks.length ||
    expected.some(
      (e, i) =>
        e.localName !== reread.blocks[i].localName || visible(e) !== visible(reread.blocks[i]),
    )
  )
    throw new Error('回读核对失败：段落文字或顺序不符');
}
export async function writeOriginalWord(
  bytes: Buffer,
  map: OriginalWordMap,
  document: MindDocument,
  options: { tracked?: boolean; realign?: boolean } = {},
): Promise<{ bytes: Buffer; fallbacks: Fallback[] }> {
  try {
    return await write(bytes, map, document, options);
  } catch (err) {
    if (err instanceof MindError) throw err;
    throw new MindError('ORIGINAL_WORD', err instanceof Error ? err.message : '原稿核对失败');
  }
}
async function write(
  bytes: Buffer,
  map: OriginalWordMap,
  document: MindDocument,
  options: { tracked?: boolean; realign?: boolean },
) {
  const same = digest(bytes) === map.sha256;
  if (map.version !== 1 || (!same && !options.realign)) throw new Error('原稿基线摘要不一致');
  const word = await openWord(bytes);
  const { dom, blocks } = word;
  const located = locate(map, word.bindings, same);
  const desired = requests(map, document);
  let plan = attachUnprojected(desired, map, word, located, document);
  if (!same) {
    const kept = new Set(plan.map((q) => q.block));
    if (
      map.rows.some(
        (r) =>
          r.block !== undefined &&
          !kept.has(located.get(r.block)) &&
          map.blocks[r.block].hash !== word.bindings[located.get(r.block)!].hash,
      )
    )
      throw new Error('插件删除的段落在新原稿中也被修改，无法安全重新对齐');
    const indices = Array.from(located.values());
    if (indices.some((v, i) => i && indices[i - 1] > v)) {
      const oldAt = new Map([...located].map(([a, b]) => [b, a]));
      const bound = plan
        .map((q) => oldAt.get(q.block!))
        .filter((i): i is number => i !== undefined);
      if (bound.some((v, i) => i && bound[i - 1] > v) || plan.some((q) => q.block === undefined))
        throw new Error('新原稿和插件都调整了段落顺序，无法安全重新对齐');
      plan = plan.sort((a, b) => a.block! - b.block!);
    }
  }
  const fallbacks: Fallback[] = [];
  const add = (q: Request, reason: string, kind: Fallback['kind']) => {
    if (
      !fallbacks.some(
        (f) => f.nodeId === q.nodeId && f.paragraph === q.paragraph && f.reason === reason,
      )
    )
      fallbacks.push({ nodeId: q.nodeId, paragraph: q.paragraph, reason, kind });
  };
  const originals = blocks.map((_, i) => i).filter((i) => !is(blocks[i], 'sectPr'));
  const stable = plan.length === originals.length && plan.every((q, i) => q.block === originals[i]);
  let revision: Revision | undefined;
  let firstNew = 0;
  if (options.tracked) {
    let id = 0;
    for (const name of Object.keys(word.zip.files).filter(
      (n) => n.startsWith('word/') && n.endsWith('.xml'),
    )) {
      const part = name === main ? dom : parse(await word.zip.file(name)!.async('string'));
      for (const e of all(part, '*')) {
        const i = e.getAttributeNS(W, 'id');
        if (i && /^\d+$/u.test(i)) id = Math.max(id, Number(i));
      }
    }
    firstNew = id + 1;
    const date = new Date().toISOString();
    revision = (d, kind) => {
      const e = el(d, kind);
      set(e, 'id', String(++id));
      set(e, 'author', '导图写作');
      set(e, 'date', date);
      return e;
    };
  }
  const templates = new Map<string, Element>();
  for (const row of map.rows)
    if (row.block !== undefined) {
      const idx = located.get(row.block)!;
      if (is(blocks[idx], 'p')) {
        const key = row.kind === 'body' ? 'body' : String(map.depth[row.nodeId]);
        if (!templates.has(key)) templates.set(key, blocks[idx]);
      }
    }
  // A split may create a heading depth not used by any existing paragraph.
  // Prefer that level's definition in the author's own stylesheet.
  for (const [id, style] of await wordStyles(word.zip)) {
    if (style.getAttributeNS(W, 'type') !== 'paragraph') continue;
    const name = children(style, 'name')[0]?.getAttributeNS(W, 'val') ?? id;
    const named = /^(?:heading|标题)\s*([1-9])$/iu.exec(name);
    const level = all(style, 'outlineLvl')[0]?.getAttributeNS(W, 'val');
    const key = named
      ? named[1]
      : level != null && Number(level) < 9
        ? String(Number(level) + 1)
        : /^(?:Normal|正文)$/iu.test(name)
          ? 'body'
          : undefined;
    if (!key || templates.has(key)) continue;
    const p = el(dom, 'p'),
      s = el(dom, 'pStyle');
    set(s, 'val', id);
    property(p, 'pPr').appendChild(s);
    templates.set(key, p);
  }
  const { hazards, cutRanges } = stable
    ? { hazards: new Map<number, string>(), cutRanges: [] }
    : rangeHazards(blocks, plan);
  const protectedRanges = protectedText(blocks);
  const sectionOf: number[] = [],
    breaks: Element[] = [];
  let section = 0;
  for (const [i, e] of blocks.entries()) {
    sectionOf[i] = section;
    const sp = children(children(e, 'pPr')[0] ?? e, 'sectPr')[0];
    if (is(e, 'p') && sp) {
      breaks.push(sp);
      section++;
    }
  }
  if (!stable && breaks.length) {
    const carrier = (q: Request) =>
      q.block !== undefined &&
      q.opaque &&
      is(blocks[q.block], 'p') &&
      all(blocks[q.block], 'sectPr').length &&
      elements(blocks[q.block]).every((e) => is(e, 'pPr'));
    // A pure section-break paragraph belongs to the page layout, even when the
    // chapter immediately before it moves. Keep that physical paragraph at its
    // original section boundary instead of carrying it along with the chapter.
    const detached = plan.filter(carrier);
    plan = plan.filter((q) => !carrier(q));
    let prevSection = 0;
    const flow = plan
      .map((q) => (q.block === undefined ? prevSection : (prevSection = sectionOf[q.block])))
      .sort((a, b) => a - b);
    for (const q of detached.reverse()) {
      const boundary = flow.findLastIndex((s) => s <= sectionOf[q.block!]) + 1;
      plan.splice(boundary, 0, q);
    }
  }
  // Keep section boundaries in their original sequence. The slots contributed
  // by each section define which moved blocks now require plugin formatting.
  let inherited = 0;
  const sections = plan.map((q) =>
    q.block === undefined ? inherited : (inherited = sectionOf[q.block]),
  );
  const slots = sections.slice().sort((a, b) => a - b);
  let plugin: Element[] | undefined;
  const assigned: { q: Request; e: Element; restyled: boolean }[] = [];
  let modified = !stable;
  for (const [i, q] of plan.entries()) {
    const src = q.block === undefined ? undefined : blocks[q.block];
    const donor =
      templates.get(q.heading ? String(q.depth) : 'body') ??
      (q.heading ? templates.get('1') : undefined);
    const from = q.row?.block;
    const external = from !== undefined && word.bindings[q.block!].hash !== map.blocks[from].hash;
    let target = q.text;
    const native = q.row?.native || (!q.row && q.heading && donor && all(donor, 'numPr').length);
    let unchanged = q.row?.text === target || !!q.opaque;
    if (native && q.heading) {
      target = q.nativeText ?? target;
      // A list pattern not recognized by the numbering classifier still has a
      // physical Word label. Strip just the imported label from the heading.
      const raw = src && visible(src);
      if (raw && q.row?.text.endsWith(raw)) {
        const prefix = q.row.text.slice(0, q.row.text.length - raw.length);
        if (prefix && target.startsWith(prefix)) target = target.slice(prefix.length);
      }
      if (src && target === visible(src)) unchanged = true;
    }
    if (
      !unchanged &&
      src &&
      q.row &&
      (all(src, 'footnoteReference').length || all(src, 'endnoteReference').length)
    )
      target = target.replace(/\[(\d+)\]/gu, (m) =>
        q.row!.text.includes(m) && !visible(src).includes(m) ? '' : m,
      );
    if (external && !unchanged && target !== visible(src!))
      throw new Error('原稿与插件同时修改了同一段文字，无法安全重新对齐');
    if (unchanged && src) target = visible(src);
    let reason = q.block === undefined ? undefined : hazards.get(q.block);
    if (slots[i] !== sections[i]) reason = '段落跨越了原稿分节符';
    else if (!stable && src && all(src, 'sectPr').length && slots[i + 1] === sections[i])
      reason = '结构调整移动了分节符所在段落';
    if (
      !stable &&
      src &&
      q.block !== originals[i] &&
      [...all(src, 'instrText'), ...all(src, 'fldSimple')].some((t) =>
        /\b(?:REF|PAGEREF|NOTEREF)\b/iu.test(t.getAttributeNS(W, 'instr') ?? t.textContent ?? ''),
      )
    )
      reason = '移动涉及交叉引用';
    let kind: Fallback['kind'] = 'structure';
    if (src && !unchanged && !is(src, 'p')) {
      kind = 'text';
      reason = is(src, 'tbl')
        ? '原稿表格文字已改动，已转为纯文本段落导出'
        : '原稿复合块文字已改动，已转为普通段落导出';
    }
    let result: Element | undefined;
    if (!reason && src) {
      try {
        result = unchanged
          ? clone(src)
          : patchText(src, target, revision, protectedRanges[q.block!]);
      } catch (err) {
        if (!(err instanceof FormatFallback)) throw err;
        reason = err.message;
        kind = 'text';
      }
    }
    if (reason) {
      plugin ??= await pluginTemplates();
      const template = plugin[q.heading ? (q.depth ? 2 : 0) : 1];
      if (src && is(src, 'tbl') && unchanged) {
        // A section crossing changes paragraph layout. The table grid, cell
        // merges, relationships and drawings still travel as one XML block.
        result = clone(src);
        for (const cellParagraph of all(result, 'p')) {
          const old = property(cellParagraph, 'pPr');
          const style = children(template, 'pPr')[0];
          if (style) cellParagraph.replaceChild(clone(style), old);
        }
      } else {
        result = newParagraph(dom, target, template, true);
        if (src) keepObjects(src, result);
        if (src && native && q.heading) {
          const numbering = all(src, 'numPr')[0],
            sourceStyle = all(src, 'pStyle')[0];
          const pp = property(result, 'pPr');
          if (numbering)
            pp.insertBefore(
              clone(numbering),
              elements(pp).find(
                (e) =>
                  ![
                    'pStyle',
                    'keepNext',
                    'keepLines',
                    'pageBreakBefore',
                    'framePr',
                    'widowControl',
                  ].includes(e.localName),
              ) ?? null,
            );
          else if (sourceStyle) {
            const style = children(pp, 'pStyle')[0];
            if (style) pp.replaceChild(clone(sourceStyle), style);
            else pp.insertBefore(clone(sourceStyle), pp.firstChild);
          }
        }
      }
      add(q, reason, kind);
    }
    if (!result) result = newParagraph(dom, target, donor);
    if (
      src &&
      is(src, 'p') &&
      is(result, 'p') &&
      q.heading &&
      map.depth[q.row!.nodeId] !== q.depth &&
      donor &&
      !reason
    ) {
      const donorStyle = all(donor, 'pStyle')[0];
      if (donorStyle) {
        const pp = property(result, 'pPr'),
          old = children(pp, 'pStyle')[0];
        if (old) pp.replaceChild(clone(donorStyle), old);
        else pp.insertBefore(clone(donorStyle), pp.firstChild);
      }
      modified = true;
    }
    if (!unchanged || reason) modified = true;
    if (visible(result) !== target)
      throw new Error('写回校验失败：第 ' + (i + 1) + ' 块的文字与作者的修改不一致');
    assigned.push({ q, e: result, restyled: !!reason });
  }
  if (!modified) {
    await verify(word, bytes, blocks);
    return { bytes, fallbacks };
  }
  // If an endpoint has been deleted or reversed, retain the original named
  // anchor as a paired range in a surviving paragraph. REF fields elsewhere in
  // the package can still resolve the name, and Word never receives a half pair.
  for (const range of cutRanges) {
    const affected = assigned.filter(
      (a) => a.q.block !== undefined && a.q.block >= range.first && a.q.block <= range.last,
    );
    const target = affected.find((a) => is(a.e, 'p'))?.e;
    if (!target) continue;
    const id = range.start.getAttributeNS(W, 'id');
    for (const { e } of affected)
      for (const n of all(e, '*')) {
        if (
          (n.localName === range.start.localName || n.localName === range.end.localName) &&
          n.getAttributeNS(W, 'id') === id
        )
          n.parentNode!.removeChild(n);
      }
    target.insertBefore(clone(range.start), elements(target).find((e) => !is(e, 'pPr')) ?? null);
    target.appendChild(clone(range.end));
  }
  let output = assigned.map((a) => a.e);
  if (!stable && breaks.length) {
    // Reattach each original section definition once, even when its paragraph
    // was deleted or the complete section's text crossed the boundary.
    for (const e of output) for (const sp of all(e, 'sectPr')) sp.parentNode!.removeChild(sp);
    for (let s = breaks.length - 1; s >= 0; s--) {
      const end = slots.findLastIndex((v) => v <= s);
      const prior = end >= 0 && output[end];
      if (prior && is(prior, 'p') && !all(prior, 'sectPr').length)
        property(prior, 'pPr').appendChild(clone(breaks[s]));
      else {
        const e = el(dom, 'p');
        property(e, 'pPr').appendChild(clone(breaks[s]));
        output.splice(end + 1, 0, e);
      }
    }
  }
  if (revision && (!stable || assigned.some((a) => a.restyled))) {
    // Extra break paragraphs can be created when the last block of a section
    // is a table. Their insertion is a structural revision too.
    const origins = new Map(assigned.map((a) => [a.e, a]));
    output = trackStructure(
      blocks,
      output.map((element) => {
        const original = origins.get(element);
        return { element, block: original?.q.block, restyled: !!original?.restyled };
      }),
      revision,
      firstNew,
    );
  }
  const final = blocks.find((e) => is(e, 'sectPr'));
  if (final) output.push(clone(final));
  for (const e of blocks) word.body.removeChild(e);
  for (const e of output) word.body.appendChild(e);
  word.zip.file(main, word.serialize(dom), { createFolders: false });
  const result = await word.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await verify(word, result, output);
  return { bytes: result, fallbacks };
}
