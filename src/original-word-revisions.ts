import {
  all,
  children,
  is,
  markBlock,
  set,
  W,
  W14,
  xml,
  type Revision,
} from './original-word-xml.ts';
type Edited = { block?: number; element: Element; restyled: boolean };
function protectedIdentity(e: Element) {
  return (
    (!is(e, 'p') && !is(e, 'tbl')) ||
    all(e, '*').some((n) =>
      /^(bookmark(Start|End)|comment(Range(Start|End)|Reference)|footnoteReference|endnoteReference)$/u.test(
        n.localName,
      ),
    )
  );
}
function paragraphProperties(e: Element) {
  const p = children(e, 'pPr')[0];
  return p ? xml(p) : '';
}

/** Subsequence of unchanged identities that can occupy their existing slots in
 * both revisions. Give range/part anchors priority over ordinary paragraphs so
 * Word need not store a second copy of a comment, bookmark or note reference. */
function keptBlocks(blocks: Element[], output: Edited[]) {
  const tree = new Int32Array(blocks.length + 1).fill(-1),
    scores: number[] = [],
    prev: number[] = [];
  const best = (a: number, b: number) => (a < 0 ? b : b < 0 || scores[a] >= scores[b] ? a : b);
  let last = -1;
  for (const [i, { block, element, restyled }] of output.entries()) {
    if (
      block === undefined ||
      restyled ||
      paragraphProperties(blocks[block]) !== paragraphProperties(element)
    )
      continue;
    let parent = -1;
    for (let j = block; j > 0; j -= j & -j) parent = best(parent, tree[j]);
    scores[i] = (scores[parent] ?? 0) + (protectedIdentity(blocks[block]) ? blocks.length + 1 : 1);
    prev[i] = parent;
    for (let j = block + 1; j < tree.length; j += j & -j) tree[j] = best(tree[j], i);
    last = best(last, i);
  }
  const kept: number[] = [];
  while (last !== -1) {
    kept.push(last);
    last = prev[last];
  }
  return kept.reverse();
}

export function trackStructure(
  blocks: Element[],
  output: Edited[],
  revision: Revision,
  firstNew: number,
) {
  const source = blocks.map((_, i) => i).filter((i) => !is(blocks[i], 'sectPr'));
  const kept = keptBlocks(blocks, output),
    retained = new Set(output.map((q) => q.block));
  const d = blocks[0].ownerDocument!;
  let nextShapeId = 0;
  for (const e of Array.from(d.getElementsByTagNameNS('*', 'docPr')))
    nextShapeId = Math.max(nextShapeId, Number(e.getAttribute('id')) || 0);
  function deleted(index: number) {
    const original = blocks[index];
    const copy = markBlock(original, 'del', revision, firstNew);
    if (retained.has(index)) {
      if (protectedIdentity(original))
        throw new Error('移动的段落含书签、批注或附注锚点，无法同时保留两份可逆的修订，请导出净稿');
      // Keep the original identities on the live copy. The deleted copy can
      // omit optional paragraph IDs and use fresh shape and revision IDs.
      for (const n of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
        n.removeAttributeNS(W14, 'paraId');
        n.removeAttributeNS(W14, 'textId');
        if (n.localName === 'docPr') n.setAttribute('id', String(++nextShapeId));
        if (
          n.namespaceURI === W &&
          (['ins', 'del', 'moveFrom', 'moveTo'].includes(n.localName) ||
            n.localName.endsWith('Change')) &&
          Number(n.getAttributeNS(W, 'id')) < firstNew
        )
          set(n, 'id', revision(d, 'ins').getAttributeNS(W, 'id')!);
      }
    }
    return copy;
  }
  const result: Element[] = [];
  let left = 0,
    right = 0;
  for (const i of [...kept, output.length]) {
    const block = output[i]?.block ?? blocks.length;
    while (left < source.length && source[left] < block) result.push(deleted(source[left++]));
    while (right < i) result.push(markBlock(output[right++].element, 'ins', revision, firstNew));
    if (right < output.length) {
      result.push(output[right++].element);
      left++;
    }
  }
  return result;
}
