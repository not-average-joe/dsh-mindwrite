export interface ReadingAnchor {
  id: string;
  paragraph: number;
  line: number;
}
export interface OutlineViewportAnchor {
  anchor: ReadingAnchor;
  atTop: boolean;
  fraction: number;
  gap: number;
  paragraphIndex?: number;
}
type ReadingView = 'map' | 'outline' | 'preview';

function lineHeight(p: HTMLElement) {
  if (typeof getComputedStyle !== 'function' || !p.offsetHeight) return 0;
  return (
    (parseFloat(getComputedStyle(p).lineHeight) * p.getBoundingClientRect().height) / p.offsetHeight
  );
}
function isStickyHeader(header: HTMLElement | null | undefined) {
  return (
    !header ||
    typeof getComputedStyle !== 'function' ||
    getComputedStyle(header).position === 'sticky'
  );
}
function fragments(port: HTMLElement, anchor: ReadingAnchor) {
  return [...port.querySelectorAll<HTMLElement>('article p[data-node-id]')].filter(
    (p) => p.dataset.nodeId === anchor.id && Number(p.dataset.paragraph) === anchor.paragraph,
  );
}
function intersects(rect: DOMRect, area: DOMRect) {
  return (
    rect.bottom > area.top + 1 &&
    rect.top < area.bottom &&
    rect.right > area.left + 1 &&
    rect.left < area.right &&
    rect.bottom > rect.top &&
    rect.right > rect.left
  );
}

export function paragraphAnchor(port: HTMLElement, paragraph: HTMLElement): ReadingAnchor {
  const anchor = {
    id: paragraph.dataset.nodeId!,
    paragraph: Number(paragraph.dataset.paragraph),
    line: 0,
  };
  for (const part of fragments(port, anchor)) {
    if (part === paragraph) break;
    anchor.line += Math.round(part.getBoundingClientRect().height / lineHeight(part));
  }
  const clipped = port.getBoundingClientRect().top - paragraph.getBoundingClientRect().top;
  if (clipped > 0) anchor.line += clipped / lineHeight(paragraph);
  return anchor;
}

/** Prefer visible manuscript content. A viewport containing only headings still has an anchor. */
export function firstArticle(port: HTMLElement, view: ReadingView): ReadingAnchor | undefined {
  const area = port.getBoundingClientRect();
  if (view === 'preview') {
    // Search the fixed page boxes before their paragraphs so a scroll does not
    // force text layout in distant content-visibility:auto pages.
    const pages = port.getElementsByTagName?.('article');
    const paginated = pages?.[0]?.classList.contains('mw-paper');
    const sections: HTMLElement[] = [];
    if (paginated) {
      for (let i = firstBelow(pages, area.top + 1); i < pages.length; i++) {
        if (pages[i].getBoundingClientRect().top >= area.bottom) break;
        sections.push(pages[i]);
      }
    } else sections.push(port);
    let first: HTMLElement | undefined;
    for (const section of sections) {
      const paragraphs = section.querySelectorAll<HTMLElement>(
        paginated ? 'p[data-node-id]' : 'article p[data-node-id]',
      );
      for (let i = firstBelow(paragraphs, area.top + 1); i < paragraphs.length; i++) {
        const p = paragraphs[i],
          rect = p.getBoundingClientRect();
        if (rect.top >= area.bottom) break;
        if (!intersects(rect, area)) continue;
        first ??= p;
        if (p.dataset.readingBody) return paragraphAnchor(port, p);
      }
    }
    if (!first) return;
    return paragraphAnchor(port, first);
  }

  const selector =
    view === 'outline'
      ? '[data-node-id][data-depth], .mw-paragraphs p[data-node-id]'
      : '[data-node-id][data-depth]';
  const found = firstOutlineOrMapNode(port, view, selector);
  if (!found) return;
  if (view === 'outline') {
    const ordinal = found.node.dataset.bodyOrdinal ? Number(found.node.dataset.bodyOrdinal) : 0;
    const rect = found.node.getBoundingClientRect();
    const clipped = found.visibleTop - rect.top;
    const lh = clipped > 0 ? lineHeight(found.node) : 0;
    return {
      id: found.id,
      paragraph: ordinal,
      line: lh > 0 ? clipped / lh : 0,
    };
  }
  return { id: found.id, paragraph: 0, line: 0 };
}

function firstBelow(elements: ArrayLike<Element>, y: number, lo = 0) {
  let hi = elements.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (elements[mid].getBoundingClientRect().bottom <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sticky chapter headers can move independently of the document flow. Search
 * ordinary rows and paragraphs separately: their vertical bounds are ordered
 * within each stream, even when a row contains a whole group of paragraphs. */
function visibleOutlineNodes(port: HTMLElement, area: DOMRect) {
  const chapters = port.getElementsByClassName?.('mw-chapter-section');
  if (!chapters?.length) return;
  const nodes: HTMLElement[] = [];
  function visibleIn(list: NodeListOf<HTMLElement>, start = 0) {
    for (let i = firstBelow(list, area.top + 1, start); i < list.length; i++) {
      if (list[i].getBoundingClientRect().top >= area.bottom) break;
      nodes.push(list[i]);
    }
  }
  const root = port.querySelector<HTMLElement>(':scope > .mw-block');
  if (root && intersects(root.getBoundingClientRect(), area)) {
    nodes.push(root);
    visibleIn(root.querySelectorAll('.mw-paragraphs p[data-node-id]'));
  }
  for (let i = firstBelow(chapters, area.top + 1); i < chapters.length; i++) {
    const section = chapters[i];
    if (section.getBoundingClientRect().top >= area.bottom) break;
    const rows = section.querySelectorAll<HTMLElement>('[data-node-id][data-depth]');
    const header = rows[0]?.dataset.depth === '1';
    if (header) nodes.push(rows[0]);
    visibleIn(rows, header ? 1 : 0);
    visibleIn(section.querySelectorAll('.mw-paragraphs p[data-node-id]'));
  }
  return nodes;
}

function firstOutlineOrMapNode(port: HTMLElement, view: ReadingView, selector: string) {
  const area = port.getBoundingClientRect();
  const chapters = new Map<Element, DOMRect>();
  const flying = view === 'outline' && port.querySelector?.('[data-flip]');
  let first:
    | {
        id: string;
        body: boolean;
        top: number;
        left: number;
        node: HTMLElement;
        visibleTop: number;
      }
    | undefined;
  const candidates = view === 'outline' && !flying ? visibleOutlineNodes(port, area) : undefined;
  for (const node of candidates ?? port.querySelectorAll<HTMLElement>(selector)) {
    const section = view === 'outline' ? node.closest?.('.mw-chapter-section') : undefined;
    let chapter: DOMRect | undefined;
    if (section) {
      chapter = chapters.get(section);
      if (!chapter) {
        chapter = section.getBoundingClientRect();
        chapters.set(section, chapter);
      }
      if (!flying && !intersects(chapter, area)) continue;
    }
    const rect = node.getBoundingClientRect();
    if (!intersects(rect, area) || node.closest?.('[aria-hidden="true"], [inert]')) continue;
    let visibleTop = area.top;
    let body = !!node.dataset.readingBody;
    if (view === 'outline') {
      const header = section?.firstElementChild as HTMLElement | null | undefined;
      if (chapter && header && chapter.top < area.top) {
        if (node === header) body = false;
        else visibleTop = Math.max(visibleTop, header.getBoundingClientRect().bottom);
      }
    }
    const top = Math.max(rect.top, visibleTop);
    if (view === 'outline' && (top >= rect.bottom || top >= area.bottom)) continue;
    const left = Math.max(rect.left, area.left);
    if (
      !first ||
      (body && !first.body) ||
      (body === first.body &&
        (top < first.top || (Math.abs(top - first.top) < 1 && left < first.left)))
    ) {
      first = { id: node.dataset.nodeId!, body, top, left, node, visibleTop };
    }
  }
  return first;
}

export function captureOutlineAnchor(port: HTMLElement): OutlineViewportAnchor | undefined {
  const found = firstOutlineOrMapNode(
    port,
    'outline',
    '[data-node-id][data-depth], .mw-paragraphs p[data-node-id]',
  );
  if (port.scrollTop <= 1) {
    return {
      anchor: { id: found?.id ?? '', paragraph: 0, line: 0 },
      atTop: true,
      fraction: 0,
      gap: 0,
    };
  }
  if (!found) return;
  const rect = found.node.getBoundingClientRect();
  const ordinal = found.node.dataset.bodyOrdinal ? Number(found.node.dataset.bodyOrdinal) : 0;
  let paragraphIndex: number | undefined;
  if (!ordinal && found.node.tagName === 'P') {
    const siblings = [
      ...(found.node.parentElement?.querySelectorAll<HTMLElement>(':scope > p[data-node-id]') ??
        []),
    ];
    const idx = siblings.indexOf(found.node);
    if (idx >= 0) paragraphIndex = idx + 1;
  }
  const clipped = found.visibleTop - rect.top;
  const lh = clipped > 0 ? lineHeight(found.node) : 0;
  return {
    anchor: {
      id: found.id,
      paragraph: ordinal,
      line: lh > 0 ? clipped / lh : 0,
    },
    atTop: false,
    fraction: clipped > 0 && rect.height > 0 ? Math.min(1, clipped / rect.height) : 0,
    gap: clipped < 0 ? rect.top - found.visibleTop : 0,
    paragraphIndex,
  };
}

export function restoreOutlineAnchor(port: HTMLElement, saved: OutlineViewportAnchor) {
  if (saved.atTop) return { left: 0, top: 0 };
  let node: HTMLElement | undefined;
  if (saved.anchor.paragraph > 0) {
    node = [...port.querySelectorAll<HTMLElement>('.mw-paragraphs p[data-node-id]')].find(
      (n) =>
        n.dataset.nodeId === saved.anchor.id &&
        Number(n.dataset.bodyOrdinal) === saved.anchor.paragraph,
    );
  } else if (saved.paragraphIndex) {
    const matches = [
      ...port.querySelectorAll<HTMLElement>('.mw-paragraphs p[data-node-id]'),
    ].filter((n) => n.dataset.nodeId === saved.anchor.id);
    node = matches[saved.paragraphIndex - 1];
  }
  node ??= [...port.querySelectorAll<HTMLElement>('[data-node-id][data-depth]')].find(
    (n) => n.dataset.nodeId === saved.anchor.id,
  );
  if (!node) return;
  if (node.dataset.depth === '1') {
    node = node.closest<HTMLElement>('.mw-chapter-section') ?? node;
  }
  const area = port.getBoundingClientRect();
  const rect = node.getBoundingClientRect();
  const topInScroll = port.scrollTop + rect.top - area.top;
  let desiredTop =
    saved.fraction > 0 ? topInScroll + saved.fraction * rect.height : topInScroll - saved.gap;
  const section = node.closest?.('.mw-chapter-section') as HTMLElement | null | undefined;
  const header = section?.querySelector<HTMLElement>(':scope > .mw-block[data-depth="1"]');
  if (section && header && node !== section && node !== header && isStickyHeader(header)) {
    const headerHeight = header.offsetHeight ?? 0;
    const sectionTop = port.scrollTop + section.getBoundingClientRect().top - area.top;
    if (desiredTop - headerHeight > sectionTop) desiredTop -= headerHeight;
  }
  const maxScroll = Math.max(0, port.scrollHeight - port.clientHeight);
  return { left: 0, top: Math.max(0, Math.min(desiredTop, maxScroll)) };
}

export function articlePosition(
  port: HTMLElement,
  view: ReadingView,
  anchor: ReadingAnchor,
  showChapterStart = false,
) {
  const area = port.getBoundingClientRect();
  const selector = view === 'preview' ? 'article p[data-node-id]' : '[data-node-id][data-depth]';
  let node =
    view === 'outline' && anchor.paragraph > 0
      ? [...port.querySelectorAll<HTMLElement>('.mw-paragraphs p[data-node-id]')].find(
          (n) =>
            n.dataset.nodeId === anchor.id && Number(n.dataset.bodyOrdinal) === anchor.paragraph,
        )
      : undefined;
  node ??= [...port.querySelectorAll<HTMLElement>(selector)].find(
    (n) => n.dataset.nodeId === anchor.id,
  );
  if (!node && view === 'outline')
    node = [...port.querySelectorAll<HTMLElement>('[data-review-node-id]')].find(
      (n) => n.dataset.reviewNodeId === anchor.id,
    );
  if (!node) return;
  if (view === 'outline' && showChapterStart) {
    const section = node.closest('.mw-chapter-section')?.getBoundingClientRect();
    const end = node.getBoundingClientRect().bottom;
    // Locating an import warning often lands in the first few rows of a chapter.
    // Keep its card intact whenever both the chapter start and the target will fit.
    if (section && end - section.top <= area.height) {
      return {
        left: 0,
        top:
          section.top >= area.top && end <= area.bottom
            ? port.scrollTop
            : port.scrollTop + section.top - area.top,
      };
    }
  }
  let offset = 0;
  if (view === 'preview') {
    let lines = anchor.line;
    for (const part of fragments(port, anchor)) {
      node = part;
      const height = lineHeight(part);
      if (!height) break;
      const count = Math.max(1, Math.round(part.getBoundingClientRect().height / height));
      offset = Math.min(lines, count - 0.1) * height;
      if (lines < count) break;
      lines -= count;
    }
  } else if (view === 'outline' && anchor.line > 0) {
    const height = lineHeight(node);
    if (height > 0) {
      offset = Math.min(anchor.line * height, Math.max(0, node.getBoundingClientRect().height - 1));
    }
  }
  if (view === 'outline' && node.dataset.depth === '1') {
    node = node.closest<HTMLElement>('.mw-chapter-section') ?? node;
  }
  const r = node.getBoundingClientRect();
  let inset = 0;
  const underChapter =
    view === 'outline' &&
    (Number(node.dataset.depth) > 1 ||
      (node.tagName === 'P' && !!node.closest?.('.mw-chapter-section')));
  if (underChapter) {
    let chapter =
      node.closest?.('.mw-chapter-section')?.querySelector<HTMLElement>(':scope > .mw-block') ??
      (node.previousElementSibling as HTMLElement | null);
    while (chapter && chapter.dataset.depth !== '1')
      chapter = chapter.previousElementSibling as HTMLElement | null;
    inset = isStickyHeader(chapter) ? (chapter?.offsetHeight ?? 0) : 0;
  }
  return {
    // Outline rows animate on entry. Use the final layout position relative to
    // the positioned scrollport and leave room for the selection border.
    top:
      view === 'outline' && node.offsetParent === port && offset === 0
        ? node.offsetTop - inset
        : port.scrollTop + r.top - area.top + offset - inset,
    left: view === 'map' ? port.scrollLeft + r.left - area.left : 0,
  };
}
