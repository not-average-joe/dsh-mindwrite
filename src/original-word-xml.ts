import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { equalRanges } from './text-diff.ts';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
export const main = 'word/document.xml';
export const xml = (e: Node) => new XMLSerializer().serializeToString(e);
export const elements = (e: Node) =>
  Array.from(e.childNodes).filter((n): n is Element => n.nodeType === 1);
export const is = (e: Element, tag: string) => e.namespaceURI === W && e.localName === tag;
export const children = (e: Node, tag: string) => elements(e).filter((n) => is(n, tag));
export const all = (e: Element | Document, tag: string) =>
  Array.from(e.getElementsByTagNameNS(W, tag));
export const el = (d: Document, tag: string) => d.createElementNS(W, 'w:' + tag);
export const set = (e: Element, key: string, value: string) =>
  e.setAttributeNS(W, 'w:' + key, value);
export const clone = (e: Element) => e.cloneNode(true) as Element;
export function parse(source: string) {
  const invalid = () => {
    throw new Error('原稿 XML 回读失败');
  };
  return new DOMParser({
    errorHandler: { warning: invalid, error: invalid, fatalError: invalid },
  }).parseFromString(source, 'application/xml');
}
export function visible(e: Element): string {
  if (
    e.namespaceURI !== W ||
    ['del', 'moveFrom', 'drawing', 'pict', 'pPr', 'rPr', 'instrText'].includes(e.localName)
  )
    return '';
  if (is(e, 't')) return e.textContent ?? '';
  if (is(e, 'tab')) return '\t';
  if (is(e, 'br') || is(e, 'cr')) return '\n';
  return elements(e).map(visible).join('');
}
export function property(parent: Element, name: string) {
  return (
    children(parent, name)[0] ??
    parent.insertBefore(el(parent.ownerDocument!, name), parent.firstChild)
  );
}
export type Revision = (d: Document, kind: 'ins' | 'del') => Element;
function textRun(d: Document, value: string, donor?: Element, deleted = false) {
  const run = el(d, 'r');
  const props = donor && children(donor, 'rPr')[0];
  if (props) run.appendChild(d.importNode(props, true));
  for (const part of value.split(/([\t\n])/u)) {
    if (!part) continue;
    if (part === '\t' || part === '\n') {
      run.appendChild(el(d, part === '\t' ? 'tab' : 'br'));
      continue;
    }
    const t = el(d, deleted ? 'delText' : 't');
    if (/^\s|\s$/u.test(part))
      t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    t.appendChild(d.createTextNode(part));
    run.appendChild(t);
  }
  return run;
}
export class FormatFallback extends Error {}
type Span = { node: Element; start: number; end: number; plain: boolean; style: string };
function spans(p: Element): Span[] {
  let offset = 0;
  return elements(p)
    .filter((e) => !is(e, 'pPr'))
    .map((node) => {
      const start = offset;
      offset += visible(node).length;
      const plain = is(node, 'r') && elements(node).every((e) => is(e, 't') || is(e, 'rPr'));
      const rp = children(node, 'rPr')[0];
      return { node, start, end: offset, plain, style: rp ? xml(rp) : '' };
    });
}

export type Protected = [number, number];
/** Word range markers may start in one paragraph and end in another. */
export function protectedText(blocks: Element[]) {
  const result: Protected[][] = [];
  const active = new Set<string>();
  let fields = 0;
  for (const block of blocks) {
    let pos = 0;
    const ranges: Protected[] = [];
    let start = active.size || fields ? 0 : undefined;
    function walk(e: Element) {
      if (
        e.namespaceURI !== W ||
        is(e, 'del') ||
        is(e, 'moveFrom') ||
        is(e, 'drawing') ||
        is(e, 'pPr') ||
        is(e, 'rPr')
      )
        return;
      const range = /^(bookmark|commentRange|perm|moveFromRange|moveToRange)(Start|End)$/u.exec(
        e.localName,
      );
      if (range || is(e, 'fldChar')) {
        if (range) {
          const key = range[1] + e.getAttributeNS(W, 'id');
          if (range[2] === 'Start') active.add(key);
          else active.delete(key);
        } else {
          const type = e.getAttributeNS(W, 'fldCharType');
          if (type === 'begin') fields++;
          if (type === 'end') fields = Math.max(0, fields - 1);
        }
        if ((active.size || fields) && start === undefined) start = pos;
        if (!active.size && !fields && start !== undefined) {
          ranges.push([start, pos]);
          start = undefined;
        }
        return;
      }
      if (is(e, 't') || is(e, 'br') || is(e, 'cr') || is(e, 'tab')) pos += visible(e).length;
      else for (const c of elements(e)) walk(c);
    }
    walk(block);
    if (start !== undefined) ranges.push([start, pos]);
    result.push(ranges);
  }
  return result;
}

export function patchText(
  source: Element,
  target: string,
  revision?: Revision,
  protectedRanges: Protected[] = [],
): Element {
  const p = clone(source),
    d = p.ownerDocument!;
  const before = visible(p);
  if (before === target) return p;
  const ranges = spans(p);
  const pieces = new Map<Span, Element[]>();
  const emit = (s: Span, text: string, kind: 'same' | 'ins' | 'del') => {
    const out = pieces.get(s) ?? [];
    pieces.set(s, out);
    if (!text || (kind === 'del' && !revision)) return;
    const run = textRun(d, text, s.node, kind === 'del');
    if (kind === 'same' || !revision) out.push(run);
    else {
      const mark = revision(d, kind);
      mark.appendChild(run);
      out.push(mark);
    }
  };
  let left = 0,
    right = 0;
  function gap(end: number, next: number) {
    if (left === end && right === next) return;
    if (
      protectedRanges.some(([a, b]) =>
        left === end ? a <= left && left <= b : a < end && left < b,
      )
    )
      throw new FormatFallback('改动跨越原稿的书签、批注或域范围');
    const cut = end === left ? [] : ranges.filter((s) => s.start < end && s.end > left);
    const insert = target.slice(right, next);
    if (
      cut.some((s) => !s.plain) ||
      ranges.some((s) => !s.plain && s.start === s.end && s.start > left && s.start < end)
    )
      throw new FormatFallback('改动跨越受保护的字段、批注或对象');
    if (cut.length) {
      const chars = Array.from(insert);
      let used = 0;
      for (const s of cut) {
        const stop = Math.min(s.end, end);
        emit(s, before.slice(Math.max(s.start, left), stop), 'del');
        const take = Math.round((chars.length * (stop - left)) / (end - left));
        emit(s, chars.slice(used, take).join(''), 'ins');
        used = take;
      }
    } else {
      const prev = ranges.find((s) => s.start < left && s.end >= left);
      const nextRun = ranges.find((s) => s.start <= left && s.end > left);
      if (
        (prev && !prev.plain) ||
        (nextRun && !nextRun.plain) ||
        ranges.some((s) => !s.plain && s.start === left && s.end === left)
      )
        throw new FormatFallback('插入点处有受保护的字段、批注或对象');
      if (prev && nextRun && prev.style !== nextRun.style)
        throw new FormatFallback('插入点两侧字符格式不同');
      const donor = prev ?? nextRun;
      if (!donor) throw new FormatFallback('空段缺少可继承的字符格式');
      emit(donor, insert, 'ins');
    }
  }
  for (const match of [
    ...equalRanges(before, target),
    { before: before.length, after: target.length, length: 0 },
  ]) {
    // A diff boundary inside a surrogate pair cannot be serialized to Word XML.
    let a = match.before,
      b = match.after,
      n = match.length;
    if (n && /[\uDC00-\uDFFF]/u.test(before[a])) {
      a++;
      b++;
      n--;
    }
    if (n && /[\uD800-\uDBFF]/u.test(before[a + n - 1])) n--;
    gap(a, b);
    for (const s of ranges) {
      if (!s.plain || s.end <= a || s.start >= a + n) continue;
      emit(s, before.slice(Math.max(a, s.start), Math.min(a + n, s.end)), 'same');
    }
    left = a + n;
    right = b + n;
  }
  for (const [s, list] of pieces) {
    for (const item of list) p.insertBefore(item, s.node);
    p.removeChild(s.node);
  }
  return p;
}

export function newParagraph(d: Document, text: string, donor?: Element, fallback = false) {
  const p = el(d, 'p');
  const props = donor && children(donor, 'pPr')[0];
  if (props) {
    const pp = el(d, 'pPr');
    for (const e of elements(props)) {
      if (['sectPr', 'pPrChange', 'rPr'].includes(e.localName)) continue;
      pp.appendChild(d.importNode(e, true));
    }
    p.appendChild(pp);
  }
  const sourceRun = donor && all(donor, 'r')[0];
  const run = textRun(d, text, sourceRun);
  // The plugin's character style IDs belong to its own styles part. Its actual
  // font, size and emphasis are explicit in the run and can be copied directly.
  if (fallback) for (const s of all(run, 'rStyle')) s.parentNode!.removeChild(s);
  p.appendChild(run);
  return p;
}

// A paragraph mark revision is needed as well as run markup, otherwise Word
// leaves empty paragraphs after accepting a deletion or rejecting an insertion.
export function markBlock(
  source: Element,
  kind: 'ins' | 'del',
  revision: Revision,
  firstNew: number,
): Element {
  const e = clone(source),
    d = e.ownerDocument!;
  if (is(e, 'tbl')) {
    for (const row of children(e, 'tr')) {
      let pr = children(row, 'trPr')[0];
      if (!pr) {
        pr = el(d, 'trPr');
        row.insertBefore(pr, children(row, 'tc')[0] ?? null);
      }
      pr.appendChild(revision(d, kind));
    }
    return e;
  }
  if (!is(e, 'p')) throw new Error('此结构无法生成可接受和拒绝的 Word 修订，请导出净稿');
  const pp = property(e, 'pPr');
  let rp = children(pp, 'rPr')[0];
  if (!rp) {
    rp = el(d, 'rPr');
    pp.insertBefore(rp, children(pp, 'sectPr')[0] ?? children(pp, 'pPrChange')[0] ?? null);
  }
  rp.appendChild(revision(d, kind));
  // An inserted whole block already represents the final edited text. Resolve
  // this export's own inner text revisions before marking its complete content.
  if (kind === 'ins')
    for (const mark of all(e, '*').reverse()) {
      if (
        !(is(mark, 'ins') || is(mark, 'del')) ||
        mark.parentNode === rp ||
        Number(mark.getAttributeNS(W, 'id')) < firstNew
      )
        continue;
      const parent = mark.parentNode!;
      if (is(mark, 'ins')) while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
    }
  const content = elements(e).filter((n) => !is(n, 'pPr'));
  for (const n of content) {
    if (kind === 'del')
      for (const t of all(n, 't')) {
        const dt = el(d, 'delText');
        for (const a of Array.from(t.attributes))
          dt.setAttributeNS(a.namespaceURI, a.name, a.value);
        dt.textContent = t.textContent;
        t.parentNode!.replaceChild(dt, t);
      }
    const wrap = revision(d, kind);
    if (is(n, 'hyperlink') || is(n, 'fldSimple')) {
      while (n.firstChild) wrap.appendChild(n.firstChild);
      n.appendChild(wrap);
    } else {
      e.insertBefore(wrap, n);
      wrap.appendChild(n);
    }
  }
  return e;
}
