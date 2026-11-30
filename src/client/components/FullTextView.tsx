import { breakpoints, printLayout, styleTokens } from '../../style-tokens.ts';
import { margins } from '../../document-profile.ts';
import React, { useMemo, useEffect, useLayoutEffect, useState, useRef } from 'react';
import { reviewIndex, displayedReviews, type ReviewPlace } from '../review-selection.ts';
import { InlineProposal, usePaperReview } from './AiReview.tsx';
import { PaperHover } from './PaperHover.tsx';
import { PaperTextEditor } from './InlineEditor.tsx';
import { numberedTitles } from '../../numbering.ts';
import {
  projectPaper,
  markPaper,
  type PreviewParagraph,
  type PaperDiffCache,
} from '../paper-projection.ts';
import { CreatingChildren } from './CreatingChildren.tsx';
import { MoveDestination } from './MoveDestination.tsx';
import { markStructurePaper, withCreatingSection } from '../structure-reading.ts';
import { paperRun } from '../paper-run.ts';
import { usePageLayout } from '../hooks/usePageLayout.ts';
import type { useBlockQuotes } from '../hooks/useBlockQuotes.ts';
import { itemKey, uniqueItems } from '../selection.ts';
import { composing } from '../keyboard.ts';
import { Icon } from './Icon.tsx';
import { type WithEditor } from './toolbar.tsx';
import { scopeMark, scopeSections, scopeWords } from '../scope-presentation.ts';
import { isBranch } from '../../selection-scope.ts';
function PaperScopeLabel({ value, spans }: { value: string; spans: PreviewParagraph['spans'] }) {
  const hint = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const chip = hint.current,
      paragraph = chip?.parentElement;
    if (!chip || !paragraph || !paragraph.closest('.mw-paper')) return;
    const ink = document.createRange();
    ink.selectNodeContents(paragraph);
    ink.setStartAfter(chip);
    const position = () => {
      const lines = Array.from(ink.getClientRects());
      for (const edge of ['top', 'bottom']) {
        chip.dataset.fits = edge;
        const box = chip.getBoundingClientRect();
        if (
          !lines.some(
            (line) =>
              line.left < box.right &&
              line.right > box.left &&
              line.top < box.bottom &&
              line.bottom > box.top,
          )
        )
          return;
      }
      delete chip.dataset.fits;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(paragraph);
    return () => observer.disconnect();
  }, [value, spans]);
  return (
    <span ref={hint} className="mw-paper-scope" aria-hidden="true">
      {value}
    </span>
  );
}

type PaperInteraction = React.HTMLAttributes<HTMLParagraphElement> & {
  'data-original-table'?: string;
  'data-quote-hint': string;
  'data-state'?: string;
  'data-scope-mark'?: ReturnType<typeof scopeMark>;
  'data-scope-badge'?: string;
  'data-writing-label'?: string;
  'data-scope-part'?: boolean;
};
function PageParagraph({
  paragraph: p,
  interaction,
  editor: c,
}: WithEditor & { paragraph: PreviewParagraph; interaction?: PaperInteraction }) {
  if (p.creating) return <CreatingChildren language={c.language} />;
  const place = p.review,
    versions = p.versions ?? [];
  const ink = p.spans.map((span, i) => {
    const { tag, attrs } = paperRun(span);
    if (
      !p.review &&
      p.kind === 'article' &&
      i === 1 &&
      p.spans[0].text === p.numberPrefix &&
      p.bodyOffset === (p.numberPrefix?.length ?? 0) + span.text.length &&
      span.text.startsWith('【')
    ) {
      return (
        <span data-paper-title="" key={i}>
          {span.text}
        </span>
      );
    }
    return tag ? React.createElement(tag, { key: i, ...attrs }, span.text) : span.text;
  });
  const tools = versions.length > 1;
  return (
    <p
      data-node-id={p.id}
      data-paragraph={p.paragraph}
      data-reading-body={!!p.bodyOrdinal || undefined}
      tabIndex={p.structure && p.kind === 'heading' ? -1 : undefined}
      {...interaction}
      data-review-key={place?.item.key}
      data-structure-kind={p.structure?.kind}
      data-group-start={p.structure?.first || undefined}
      data-group-end={p.structure?.last || undefined}
      data-kind={p.kind}
      data-depth={p.depth}
      data-indent={p.indent}
      data-centered={p.centered}
      data-deleted={p.deleted || undefined}
      data-joins-next={p.joinsNext || undefined}
    >
      {interaction?.['data-original-table'] && (
        <span
          className="mw-original-table-label"
          data-label={c.t('originalTable')}
          aria-hidden="true"
        />
      )}
      {(p.structure?.badge || p.structure?.previous) && (
        <span className="mw-structure-paper-caption">
          {p.structure.badge && <small className="mw-structure-badge">{p.structure.badge}</small>}
          {p.structure.badge && p.structure.kind === 'origin' && (
            <MoveDestination editor={c} origin={p.id} />
          )}
          {p.structure.previous && <small>{p.structure.previous}</small>}
        </span>
      )}
      {interaction?.['data-writing-label'] && (
        <span className="mw-paper-writing-label">
          {interaction['data-state'] === 'applied' && <Icon name="check" />}
          {interaction['data-writing-label']}
        </span>
      )}
      {interaction?.['data-scope-badge'] && (
        <PaperScopeLabel value={interaction['data-scope-badge']} spans={p.spans} />
      )}
      {(p.badge || tools) && (
        <span className="mw-paper-caption">
          {p.badge && (
            <span className="mw-paper-badge" data-conflict={!!place?.item.reason}>
              {c.t(p.badge)}
            </span>
          )}
          {tools && (
            <span className="mw-paper-versions">
              {c.t('paperVersions').replace('{n}', String(versions.length))}
              {([-1, 1] as const).map((step) => (
                <button
                  key={step}
                  tabIndex={interaction ? 0 : -1}
                  aria-label={c.t(step < 0 ? 'previousVersion' : 'nextVersion')}
                  onClick={(e) => {
                    e.stopPropagation();
                    c.review.select(
                      versions[
                        (versions.indexOf(place!.item) + step + versions.length) % versions.length
                      ].key,
                    );
                  }}
                >
                  {step < 0 ? '‹' : '›'}
                </button>
              ))}
            </span>
          )}
        </span>
      )}
      {place || p.structure ? (
        <span className="mw-paper-ink">
          {ink}
          {p.deleted && <span className="mw-deleted-word">{c.t('deletedPaperText')}</span>}
        </span>
      ) : (
        ink
      )}
    </p>
  );
}
const emptyPaper: PreviewParagraph[] = [];
const noReviews = new Map<string, ReviewPlace[]>();
const quoteKey = (nodeId: string, paragraph?: number) => itemKey({ nodeId, paragraph });
type QuoteProps = WithEditor & { quotes: ReturnType<typeof useBlockQuotes> };
export function FullTextView({
  editor: c,
  quotes,
  covered = false,
}: QuoteProps & { covered?: boolean }) {
  const flow = usePaperReview();
  const [pointer, setPointer] = useState<HTMLElement | null>(null);
  const [focus, setFocus] = useState<HTMLElement | null>(null);
  const target = pointer ?? focus;
  const paperTarget = (el: EventTarget | null) =>
    el instanceof Element ? el.closest<HTMLElement>('article p[data-fragment]') : null;
  const reviewing = c.drawer === 'ai-review';
  const pointerStart = useRef<{ x: number; y: number; pointerType: string }>();
  const live = useRef({ c, quotes });
  live.current = { c, quotes };
  const quoted = new Set(
    quotes.quotes.filter((q) => !q.reviewBatch).map((q) => quoteKey(q.nodeId, q.paragraph)),
  );
  if (quotes.canSync) {
    quoted.clear();
    for (const item of c.targets.cards)
      if (!item.reviewBatch) quoted.add(quoteKey(item.nodeId, item.paragraph));
  }
  const stops = new Set<string>();
  const paintedNodes = new Set<string>();
  function interact(p: PreviewParagraph, fragment: string) {
    const id = p.id;
    const paragraph = p.bodyOrdinal;
    const place = p.review;
    const table =
      !place &&
      !!paragraph &&
      c.originalTableText(id) &&
      c.originalTableText(
        id,
        p.spans
          .map((span) => span.text)
          .join('')
          .slice(p.bodyOffset ?? 0),
      );
    const key = place?.item.key ?? quoteKey(id, paragraph);
    const stop = key;
    const first = !stops.has(stop);
    stops.add(stop);
    const owners = c.targets.byNode.get(id);
    const activeOwners =
      owners?.filter((i) => !i.reviewBatch && (!i.paragraph || i.paragraph === paragraph)) ?? [];
    const active = !place && (activeOwners.length > 0 || (!quotes.canSync && quoted.has(key)));
    const firstLine = !place && !paintedNodes.has(id);
    if (!place) paintedNodes.add(id);
    // An article or preamble can start with its body on the same line as its number.
    const explicitPart = !!p.bodyOrdinal && activeOwners.some((i) => i.paragraph === p.bodyOrdinal);
    const mark =
      !place && active
        ? scopeMark(owners, id, firstLine && !explicitPart ? undefined : p.bodyOrdinal)
        : undefined;
    const badgeOwner =
      first &&
      activeOwners.find(
        (i) =>
          i.nodeId === id &&
          (explicitPart
            ? i.paragraph === paragraph && !!i.readOnly === (mark === 'reference')
            : firstLine && !i.paragraph),
      );
    const size = badgeOwner && isBranch(badgeOwner) && c.scopeModel.measure(badgeOwner);
    const badge = badgeOwner
      ? [
          badgeOwner.readOnly && c.t('scopeRead'),
          explicitPart && c.t('paragraphNumber').replace('{n}', String(paragraph)),
          size && scopeSections(c, size.sections),
          size && scopeWords(c, size.words, true),
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined;
    const selected =
      activeOwners.some((i) => i.nodeId === id && i.paragraph === paragraph) ||
      (!quotes.canSync && quoted.has(key));
    const hint = c.t(
      place ? 'inPlaceHint' : selected ? 'unquoteHint' : covered ? 'selectTextHint' : 'quoteHint',
    );
    const savedState = c.nodeStatus(id, p.bodyOrdinal ?? 'heading');
    const state = place
      ? place.item.reason
        ? 'conflict'
        : 'pending'
      : savedState === 'pending'
        ? undefined
        : savedState;
    function activate(e?: React.MouseEvent, pointerType?: string) {
      if (live.current.c.locked) return;
      const { c, quotes } = live.current;
      if (place) return c.activatePaperSuggestion(place.item.key);
      c.navigation.markReading(id);
      if (!quotes.canSync && !covered) {
        void c.perform(() =>
          e ? quotes.copyOnly(id, paragraph) : quotes.add(id, undefined, paragraph),
        );
        return;
      }
      c.selectItem(
        { nodeId: id, paragraph },
        {
          ctrlKey: !e || e.ctrlKey,
          metaKey: !!e?.metaKey,
          shiftKey: !!e?.shiftKey,
          detail: e?.detail,
          nativeEvent: pointerType ? ({ pointerType } as PointerEvent) : e?.nativeEvent,
        },
        paperOrder,
      );
    }
    return {
      'data-fragment': fragment,
      'data-original-table': table ? c.t('originalTable') : undefined,
      'data-body-ordinal': place ? undefined : paragraph,
      'data-paste-after': place ? undefined : (p.bodyOrdinal ?? 0),
      role: 'button',
      tabIndex: first ? 0 : -1,
      'aria-label': [
        c.labels.get(id) ?? place?.item.entry.title ?? id,
        paragraph && c.t('paragraphNumber').replace('{n}', String(paragraph)),
        table && c.t('originalTable'),
        mark === 'reference' && c.t('scopeRead'),
        state === 'pending' && c.t('reviewState'),
        state === 'processing' && c.t('busyState'),
        hint,
      ]
        .filter(Boolean)
        .join(' · '),
      'aria-pressed': place ? undefined : active,
      title: place ? hint : table ? c.t('originalTableEditHint') : undefined,
      'data-quote-hint': hint,
      'data-quoted': active,
      'data-scope-mark': state || reviewing || c.locked ? undefined : mark,
      'data-scope-part': (!state && !reviewing && !c.locked && explicitPart) || undefined,
      'data-scope-badge': !state && !reviewing && !c.locked ? badge : undefined,
      'data-writing-label':
        state === 'processing' &&
        first &&
        (firstLine || c.nodeStatus(id, 'heading') !== 'processing')
          ? c.t('busyState')
          : state === 'applied' && firstLine
            ? c.t('appliedState')
            : undefined,
      'data-state': state,
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        pointerStart.current = { x: e.clientX, y: e.clientY, pointerType: e.pointerType };
        if (e.shiftKey && e.button === 0 && !place && !live.current.c.inlineEdit) {
          e.preventDefault();
          const text = window.getSelection();
          if (text?.anchorNode && e.currentTarget.closest('.mw-preview')?.contains(text.anchorNode))
            text.removeAllRanges();
          e.currentTarget.focus({ preventScroll: true });
        }
      },
      onMouseDown: (e: React.MouseEvent) => {
        if (e.shiftKey && e.button === 0 && !place && !live.current.c.inlineEdit)
          e.preventDefault();
      },
      onClick: (e: React.MouseEvent) => {
        if (live.current.c.inlineEdit) return;
        const start = pointerStart.current;
        pointerStart.current = undefined;
        if (
          (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) ||
          (!e.shiftKey && window.getSelection()?.isCollapsed === false)
        )
          return;
        activate(e, start?.pointerType);
      },
      onDoubleClick: (e: React.MouseEvent) => {
        if (place || live.current.c.inlineEdit || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const editor = live.current.c;
        const node = editor.rows.find((row) => row.node.id === id)?.node;
        const part = (e.target as HTMLElement)?.closest?.('[data-paper-title]')
          ? undefined
          : paragraph;
        if (node) editor.beginInlineEdit(node, fragment, 'preview', editor.pickScope(id, part));
      },
      onKeyDown: (e: React.KeyboardEvent) => {
        if (
          live.current.c.inlineEdit ||
          composing(e.nativeEvent) ||
          (e.target as HTMLElement | undefined)?.closest?.('button')
        )
          return;
        if (e.key === 'F2') {
          e.preventDefault();
          e.stopPropagation();
          if (place) return;
          const { c } = live.current;
          const node = c.rows.find((row) => row.node.id === id)?.node;
          if (node) c.beginInlineEdit(node, fragment, 'preview', c.pickScope(id, paragraph));
          return;
        }
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          activate();
        }
      },
    };
  }
  const preview = useMemo(() => {
    const receipt = c.progress?.batch;
    const entry = receipt?.entries.find((e) => e.id === c.previewSection);
    return c.locked && receipt && entry
      ? displayedReviews(reviewIndex([{ ...receipt, entries: [entry] }], c.rows), [])
      : noReviews;
  }, [c.progress, c.previewSection, c.locked, c.rows]);
  const cache = useMemo<PaperDiffCache>(() => new Map(), [c.snapshot?.token]);
  // Single-field title proposals retain their editable, versioned paper comparison.
  const structure = c.review.current?.entry.field === 'structure' ? c.structurePreview : undefined;
  const work = useMemo(() => {
    if (!c.snapshot) return;
    // A structure receipt is rendered from its whole patch, including its former locations.
    // Leave other field suggestions on their normal paper review path.
    const displayed = reviewing ? c.review.displayed : preview;
    const fields = structure
      ? new Map(
          [...displayed].map(
            ([id, places]) =>
              [id, places.filter((p) => p.item.entry.field !== 'structure')] as const,
          ),
        )
      : displayed;
    const plan = projectPaper(
      structure?.adoptedRoot ?? c.snapshot.root,
      c.profile,
      c.articleTitle,
      fields,
      c.locked ? 'markup' : c.paperMode,
      reviewing || !!preview.size,
    );
    const iterator = markPaper(plan, cache);
    const initial = iterator.next();
    return { iterator, initial };
  }, [
    c.snapshot?.root,
    structure,
    c.scheme,
    c.articleTitle,
    c.profile.type,
    c.profile.matchPosition,
    c.profile.prefixes,
    c.profile.originalNumbering,
    c.review.displayed,
    preview,
    c.locked,
    reviewing,
    c.paperMode,
    cache,
  ]);
  const [finished, setFinished] = useState<{ work: typeof work; paragraphs: PreviewParagraph[] }>();
  useEffect(() => {
    if (!work || work.initial.done) return;
    let timer: ReturnType<typeof setTimeout>;
    const run = () => {
      const batch = work.iterator.next();
      if (batch.done) setFinished({ work, paragraphs: batch.value });
      else timer = setTimeout(run, 0);
    };
    timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
  }, [work]);
  const formatted = work?.initial.done
    ? work.initial.value
    : finished && finished.work === work
      ? finished.paragraphs
      : emptyPaper;
  const paragraphs = useMemo(() => {
    if (c.creatingParentId) return withCreatingSection(formatted, c.creatingParentId);
    if (structure && c.paperMode === 'markup')
      return markStructurePaper(formatted, structure, c.numbers, c.language);
    return formatted;
  }, [formatted, c.creatingParentId, structure, c.paperMode, c.numbers, c.language]);
  const current = c.review.current;
  const paperOrder = useMemo(
    () =>
      uniqueItems(
        paragraphs
          .filter((p) => !p.review && !p.creating && !structure?.marks.has(p.id))
          .map((p) => ({ nodeId: p.id, paragraph: p.bodyOrdinal })),
      ),
    [paragraphs, c.profile.legacy, structure],
  );
  const reflow = c.navigation.editorWidth < breakpoints.panel;
  const layout = usePageLayout(paragraphs, c.fontSize, !reflow, c.pageStyle);
  const { left, right, top, bottom, footer } = margins[c.pageStyle];
  const font = {
    '--mw-print-size': `${c.pageStyle === 'standard' ? printLayout.standard.bodyPt : c.fontSize}pt`,
    '--mw-print-right': `${right}mm`,
    '--mw-print-left': `${left}mm`,
    '--mw-print-padding': `${top}mm ${right}mm ${bottom}mm ${left}mm`,
    '--mw-measure-width': `${printLayout.widthMm - left - right}mm`,
    '--mw-footer-bottom': `${footer}mm`,
  } as React.CSSProperties;
  useLayoutEffect(() => {
    c.navigation.previewReady();
  }, [
    paragraphs,
    layout.pages,
    layout.scale,
    reflow,
    c.navigation.editorWidth,
    c.navigation.editorHeight,
  ]);
  const number = useMemo(
    () =>
      c.inlineEdit && c.snapshot
        ? numberedTitles(c.snapshot.root, c.profile).get(c.inlineEdit.id)
        : undefined,
    [
      c.inlineEdit?.id,
      c.snapshot?.root,
      c.scheme,
      c.profile.matchPosition,
      c.profile.prefixes,
      c.profile.originalNumbering,
    ],
  );
  let placed = false,
    placedReview = false;
  const editingKey = flow?.editing ? flow.current?.key : undefined;
  const pages = reflow || (c.inlineEdit && !layout.pages.length) ? [paragraphs] : layout.pages;
  const anchor = c.inlineEdit?.fragment;
  // Official article layouts can print the number and title on the first body line.
  // Whole-node commands still need an anchor there when no separate heading exists.
  const editLine =
    c.inlineEdit &&
    (paragraphs.find(
      (p) => !p.review && p.id === c.inlineEdit!.id && p.bodyOrdinal === c.inlineEdit!.paragraph,
    ) ??
      (c.inlineEdit.paragraph === undefined
        ? paragraphs.find((p) => !p.review && p.id === c.inlineEdit!.id)
        : undefined));
  const editingLine = (p: PreviewParagraph) =>
    !!editLine && p.id === editLine.id && p.paragraph === editLine.paragraph;
  const hasAnchor =
    anchor &&
    pages.some((pp, page) => pp.some((p, i) => editingLine(p) && anchor === page + '/' + i));
  function render(p: PreviewParagraph, i: number, page: number) {
    const fragment = page + '/' + i;
    if (editingKey && p.review?.item.key === editingKey) {
      if (placedReview) return null;
      placedReview = true;
      return (
        <div
          key={editingKey}
          data-indent={p.indent}
          data-kind={p.kind}
          data-depth={p.depth}
          className="mw-proposal-line"
        >
          <InlineProposal editor={c} />
        </div>
      );
    }
    if (editingLine(p)) {
      if (placed || (hasAnchor && anchor !== fragment)) return null;
      placed = true;
      return (
        <div
          className="mw-paper-edit mw-proposal-line"
          data-node-id={p.id}
          data-kind={p.kind}
          data-depth={p.depth}
          data-indent={p.indent}
          data-centered={p.centered}
          key={p.id}
        >
          <PaperTextEditor editor={c} heading={number} />
        </div>
      );
    }
    const interaction =
      p.creating || structure?.marks.has(p.id) ? undefined : interact(p, fragment);
    return <PageParagraph key={i} paragraph={p} interaction={interaction} editor={c} />;
  }
  // Navigation to an ordinary pending item changes only its fragments' selected state.
  // All handlers on retained pages read the current editor/quote controller through live.
  const quoteState = JSON.stringify(quotes.quotes.map((q) => [q.nodeId, q.paragraph, q.stale]));
  const painted = useMemo(
    () => pages.map((pp, page) => pp.map((p, i) => render(p, i, page))),
    [
      paragraphs,
      layout.pages,
      editingKey,
      reflow,
      quoteState,
      covered,
      c.navigation.items,
      quotes.canSync,
      c.inlineEdit,
      c.inlineEdit && (c.busy || !!c.recovery),
      c.language,
      c.labels,
      c.locked,
      reviewing,
      c.activeIds,
      c.nodeStatusKey,
      c.originalTableText,
      structure,
      c.conflicts,
    ],
  );
  const templates = useMemo(
    () => layout.templates.map((p, i) => <PageParagraph key={i} paragraph={p} editor={c} />),
    [layout.templates, c.language],
  );
  useLayoutEffect(() => {
    const port = layout.viewport.current;
    if (!port || !current || !reviewing) return;
    const parts = Array.from(
      port.querySelectorAll<HTMLElement>('article p[data-review-key]'),
    ).filter((p) => p.dataset.reviewKey === current.key);
    parts.forEach((p) => p.setAttribute('aria-current', 'true'));
    if (c.review.locate && !c.inlineEdit) {
      const box = port.getBoundingClientRect();
      let anchor: HTMLElement | undefined = parts[0];
      if (
        !anchor &&
        (current.entry.field === 'note' || current.entry.field === 'structure' || current.reason)
      ) {
        const paper = Array.from(port.querySelectorAll<HTMLElement>('article p[data-node-id]'));
        anchor = paper.find((p) => p.dataset.nodeId === current.entry.id);
        const last = paper.at(-1);
        // A removed target may leave the viewport in the navigation end padding.
        if (!anchor && last && last.getBoundingClientRect().bottom <= box.top) anchor = last;
      }
      if (anchor) {
        const top = anchor.getBoundingClientRect().top;
        if (top < box.top || top >= box.bottom)
          port.scrollTop += top - box.top - port.clientHeight * 0.12;
      }
    }
    return () => parts.forEach((p) => p.removeAttribute('aria-current'));
  }, [current?.key, c.review.locate, layout.pages, paragraphs, reflow, layout.scale, c.drawer]);
  useLayoutEffect(() => {
    const place = c.exportLocation;
    const port = layout.viewport.current;
    if (!place || !port) return;
    const selector = `article p[data-node-id="${CSS.escape(place.nodeId)}"]`;
    const paragraph = place.paragraph ? `[data-body-ordinal="${place.paragraph}"]` : '';
    const target = port.querySelector<HTMLElement>(selector + paragraph);
    if (!target) return;
    target.scrollIntoView({ block: 'nearest' });
    target.focus({ preventScroll: true });
    c.setExportLocation(undefined);
  }, [c.exportLocation, layout.pages, paragraphs, reflow]);
  const lastEdit = useRef<typeof c.inlineEdit>(undefined);
  useLayoutEffect(() => {
    const previous = lastEdit.current;
    lastEdit.current = c.inlineEdit;
    if (!previous || c.inlineEdit || !layout.viewport.current?.querySelectorAll) return;
    const paper = layout.viewport.current;
    if (document.activeElement !== document.body && !paper.contains(document.activeElement)) return;
    const parts = Array.from(paper.querySelectorAll<HTMLElement>('article p[data-node-id]')).filter(
      (p) => p.dataset.nodeId === previous.id,
    );
    const original = parts.find(
      (p) => (Number(p.dataset.bodyOrdinal) || undefined) === previous.paragraph,
    );
    (original ?? parts[0] ?? c.editorElement.current)?.focus({ preventScroll: true });
  }, [c.inlineEdit]);
  if (!c.snapshot) return null;
  return (
    <>
      <div
        className="mw-quote-usage"
        data-reviewing={reviewing}
        data-locked={c.locked || undefined}
      >
        <span>
          {c.t(
            c.locked
              ? 'previewLocked'
              : reviewing
                ? editingKey
                  ? 'editAtText'
                  : 'inPlaceHint'
                : covered
                  ? 'fullSelectionHint'
                  : 'previewQuoteUsage',
          )}
        </span>
        {reviewing && !editingKey && (
          <span className="mw-paper-modes">
            {(['markup', 'effect'] as const).map((m) => (
              <button key={m} aria-pressed={c.paperMode === m} onClick={() => c.setPaperMode(m)}>
                {c.t(m)}
              </button>
            ))}
          </span>
        )}
      </div>
      {work && !work.initial.done && finished?.work !== work && (
        <small role="status">{c.t('layingOutReview')}</small>
      )}
      <div
        className="mw-preview"
        data-layout={c.pageStyle}
        data-writing={c.locked || reviewing || undefined}
        data-editing={!!c.inlineEdit}
        aria-label={c.t('exportTitle')}
        onPointerOver={(e) => setPointer(paperTarget(e.target))}
        onPointerOut={(e) => setPointer(paperTarget(e.relatedTarget))}
        onFocus={(e) => setFocus(paperTarget(e.target))}
        onBlur={(e) => setFocus(paperTarget(e.relatedTarget))}
        onScroll={c.navigation.onScroll}
        ref={(element) => {
          (layout.viewport as React.MutableRefObject<HTMLDivElement | null>).current = element;
          c.navigation.preview.current = element;
        }}
      >
        {target?.isConnected && !reviewing && !c.locked && !c.inlineEdit && (
          <PaperHover
            editor={c}
            target={target}
            layout={painted}
            scale={reflow ? styleTokens.zoom.actual : layout.scale}
          />
        )}
        {reflow ? (
          <article
            className="mw-reflow"
            style={{
              fontSize:
                c.pageStyle === 'official' && c.fontSize === printLayout.official.bodyPt
                  ? styleTokens.type.doc.size
                  : styleTokens.type.chapter.size,
            }}
          >
            {painted[0]}
          </article>
        ) : (
          <>
            <div
              className="mw-paper mw-measure"
              ref={layout.measurement}
              aria-hidden="true"
              {...{ inert: '' }}
              style={font}
            >
              {templates}
            </div>
            {pages.map((paragraphs, page) => (
              <article
                className="mw-paper"
                key={page}
                style={{ ...font, zoom: layout.scale }}
                aria-label={`${c.t('pageNumber')} ${page + 1}`}
              >
                {painted[page]}
                <footer className="mw-paper-footer">
                  {c.pageStyle === 'standard' ? page + 1 : `— ${page + 1} —`}
                </footer>
              </article>
            ))}
          </>
        )}
      </div>
    </>
  );
}

export function QuoteFeedback({ editor: c, quotes }: QuoteProps) {
  const fallbackLine = quotes.fallback && '> ' + quotes.fallback.text;
  return (
    <>
      {fallbackLine && (
        <div className="mw-quote-fallback">
          <label>
            {c.t('copyQuoteHint')}
            <input readOnly value={fallbackLine} onFocus={(e) => e.currentTarget.select()} />
          </label>
          <button
            onClick={async (e) => {
              const field = e.currentTarget.parentElement?.querySelector('input');
              try {
                await navigator.clipboard.writeText(fallbackLine);
                if (c.currentDocument()) c.setNotice(c.t('copiedQuote'), 'copy');
              } catch {
                field?.focus();
                field?.select();
              }
            }}
          >
            {c.t('copyQuote')}
          </button>
          <button aria-label={c.t('close')} onClick={() => quotes.setFallback(undefined)}>
            <Icon name="close" />
          </button>
        </div>
      )}
    </>
  );
}
