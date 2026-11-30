import { useNodeDrag } from '../hooks/useNodeDrag.ts';
import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { AddNodeButton, FoldButton, FoldBadges, NodeTitle, StateBadges } from './NodeEditor.tsx';
import { ActionButton, type WithEditor } from './toolbar.tsx';
import {
  arrangements,
  connections,
  exitPort,
  handleSizes,
  type Arrangement,
  type LayoutNode,
} from '../layout.ts';
import { useMapGestures } from '../hooks/useMapGestures.ts';
import { MapEditCard } from './InlineEditor.tsx';
import { styleTokens, breakpoints, mapTokens } from '../../style-tokens.ts';
import { ChoiceMenu } from './ChoiceMenu.tsx';
import { FoldLevels } from './FoldLevels.tsx';
import { Icon } from './Icon.tsx';
import type { MindNode } from '../../model.ts';
import { isProjectedTarget, type StructureProjection } from '../structure-projection.ts';
import type { MapCardContent } from '../map-card.ts';
import { isBranch } from '../../selection-scope.ts';
import { scopeMark, scopeNodeCaption } from '../scope-presentation.ts';
import { NodeScopeCaption } from './NodeScopeCaption.tsx';
import {
  CreatingMapCard,
  StructureBeacon,
  StructureCard,
  StructureEnvelope,
} from './StructureMap.tsx';
import { formerNumber } from '../structure-copy.ts';
import { useStructureMapMotion } from '../hooks/useStructureMapMotion.ts';

export function LayoutSelect({ editor: c }: WithEditor) {
  return (
    <select
      aria-label={c.t('arrangement')}
      title={c.t('arrangement')}
      value={c.navigation.arrangement}
      onChange={(e) => c.navigation.setArrangement(e.target.value as Arrangement)}
    >
      {arrangements.map((value) => (
        <option key={value} value={value}>
          {c.t(value === 'down' ? 'downLayout' : value)}
        </option>
      ))}
    </select>
  );
}
export function MindMapView({
  editor: c,
  openMenu,
}: WithEditor & {
  openMenu: (node: HTMLElement, x: number, y: number) => void;
}) {
  const marquee = useMapGestures(c, openMenu);
  useNodeDrag(c, c.board);
  const layout = c.layout;
  const preview = c.structurePreview;
  const added = useMemo(
    () => layout?.nodes.filter((r) => preview?.marks.get(r.node.id)?.kind === 'add') ?? [],
    [layout, preview],
  );
  useStructureMapMotion(c, preview);
  const dense = c.visible.length > mapTokens.denseAbove;
  // WAAPI promotes the moving chapters when needed. Keeping the entire dense
  // canvas and its visible chapters in separate layers also repaints them at lock.
  // Layouts visit each chapter and its descendants together in document order.
  const branches = useMemo(() => {
    const groups = new Map<string, LayoutNode[]>();
    let head = '';
    for (const row of layout?.nodes ?? []) {
      if (row.depth < 2) head = row.node.id;
      if (!groups.has(head)) groups.set(head, []);
      groups.get(head)!.push(row);
    }
    return groups;
  }, [layout]);
  const paths = useMemo(() => {
    const chapters = Array.from(branches.values(), (rows) => rows[0]);
    const result = new Map(
      connections(chapters, c.navigation.arrangement).map((edge) => [edge.row.node.id, edge]),
    );
    for (const rows of branches.values()) {
      const { x, y } = rows[0];
      const local = rows.map((row) => ({ ...row, x: row.x - x, y: row.y - y }));
      for (const edge of connections(local, c.navigation.arrangement))
        result.set(edge.row.node.id, edge);
    }
    return result;
  }, [branches, c.navigation.arrangement]);
  const paintedPorts = useRef(new Map<string, React.ReactElement>());
  const paintedPaths = useRef(new Map<string, React.ReactElement>());
  const edges = useMemo(() => {
    const active = new Set<string>();
    const references = new Set<string>();
    for (const [id, owners] of c.targets.byNode) {
      if (
        !preview &&
        owners.some((i) => !i.readOnly && !i.reviewBatch && isBranch(i) && i.nodeId !== id)
      )
        active.add(id);
      if (scopeMark(owners, id) === 'reference') references.add(id);
    }
    function paint(rows: LayoutNode[]) {
      // Sibling paths share their trunk. Paint the selected stroke on top.
      const normal: React.ReactElement[] = [],
        highlighted: React.ReactElement[] = [];
      for (const row of rows) {
        const selected = active.has(row.node.id);
        const generating =
          (selected &&
            c.nodeStatus(row.node.id, 'heading') === 'processing' &&
            row.parentId &&
            c.nodeStatus(row.parentId, 'heading') === 'processing') ||
          undefined;
        const reference = references.has(row.node.id) || undefined;
        const mark = preview?.marks.get(row.node.id)?.kind;
        const kind =
          mark === 'add' ||
          mark === 'move' ||
          mark === 'delete' ||
          mark === 'merge-source' ||
          mark === 'origin'
            ? mark
            : undefined;
        const route = paths.get(row.node.id);
        const d = route?.path;
        let edge = paintedPaths.current.get(row.node.id);
        if (
          !edge ||
          edge.props.d !== d ||
          edge.props['data-active'] !== selected ||
          edge.props['data-generating'] !== generating ||
          edge.props['data-reference'] !== reference ||
          edge.props['data-structure-kind'] !== kind
        ) {
          edge = (
            <path
              key={row.node.id}
              data-to={row.node.id}
              data-active={selected}
              data-generating={generating}
              data-reference={reference}
              data-structure-kind={kind}
              d={d}
            />
          );
          paintedPaths.current.set(row.node.id, edge);
        }
        if (route && (kind === 'delete' || kind === 'merge-source' || kind === 'origin')) {
          // Other siblings own the same exit and spine. Warn on this section's
          // incoming leg only, while the complete neutral route remains legible.
          const leg = Math.max(0, route.dropLead - mapTokens.edge.radius);
          const { x, y, w, h } = route.row;
          const down = c.navigation.arrangement === 'down' && row.depth === 1;
          const tip = down ? `M${x + w / 2},${y - leg} V${y}` : `M${x - leg},${y + h / 2} H${x}`;
          normal.push(
            <g key={row.node.id} data-review-edge="">
              {React.cloneElement(edge, { 'data-structure-kind': undefined })}
              <path data-structure-kind={kind} d={tip} />
            </g>,
          );
        } else (selected ? highlighted : normal).push(edge);
      }
      return [...normal, ...highlighted];
    }
    const groups = [...branches.values()];
    const local = new Map(
      groups.map((rows) => {
        const head = rows[0];
        return [
          head.node.id,
          [
            ...paint(rows.slice(1)),
            ...(c.navigation.arrangement === 'directory'
              ? []
              : rows.flatMap((row) => {
                  if (row.node.collapsed || !row.node.children.length) return [];
                  const port = exitPort(row, c.navigation.arrangement);
                  const cx = port.x - head.x,
                    cy = port.y - head.y;
                  const selected = row.node.children.some((child) => active.has(child.id));
                  const generating =
                    (c.nodeStatus(row.node.id, 'heading') === 'processing' &&
                      row.node.children.some(
                        (child) =>
                          active.has(child.id) &&
                          c.nodeStatus(child.id, 'heading') === 'processing',
                      )) ||
                    undefined;
                  let dot = paintedPorts.current.get(row.node.id);
                  if (
                    !dot ||
                    dot.props.cx !== cx ||
                    dot.props.cy !== cy ||
                    dot.props['data-active'] !== selected ||
                    dot.props['data-generating'] !== generating
                  ) {
                    dot = (
                      <circle
                        key={'port:' + row.node.id}
                        cx={cx}
                        cy={cy}
                        data-active={selected}
                        data-generating={generating}
                      />
                    );
                    paintedPorts.current.set(row.node.id, dot);
                  }
                  return [dot];
                })),
          ],
        ];
      }),
    );
    return { trunks: paint(groups.slice(1).map((rows) => rows[0])), local };
  }, [branches, paths, c.targets.byNode, c.nodeStatusKey, c.navigation.arrangement, preview]);
  const halos = useMemo(() => {
    if (!layout || !c.targets.cards.some((i) => isBranch(i) && !i.readOnly && !i.reviewBatch))
      return [];
    const bounds = new Map<string, { left: number; top: number; right: number; bottom: number }>();
    for (const { node, x, y, w, h } of layout.nodes) {
      for (const owner of c.targets.byNode.get(node.id) ?? []) {
        if (!isBranch(owner) || owner.readOnly || owner.reviewBatch) continue;
        const box = bounds.get(owner.nodeId);
        if (box) {
          box.left = Math.min(box.left, x);
          box.top = Math.min(box.top, y);
          box.right = Math.max(box.right, x + w);
          box.bottom = Math.max(box.bottom, y + h);
        } else bounds.set(owner.nodeId, { left: x, top: y, right: x + w, bottom: y + h });
      }
    }
    return Array.from(bounds, ([id, b]) => (
      <div
        key={id}
        aria-hidden="true"
        data-scope-halo={id}
        data-generating={c.nodeStatus(id, 'heading') === 'processing' || undefined}
        style={{ left: b.left, top: b.top, width: b.right - b.left, height: b.bottom - b.top }}
      />
    ));
  }, [layout, c.targets.cards, c.targets.byNode, c.nodeStatusKey]);
  const navigation = useRef(c.navigation);
  navigation.current = c.navigation;
  useLayoutEffect(() => {
    const board = c.board.current;
    if (!board) return;
    const wheel = (e: WheelEvent) => {
      e.stopPropagation();
      if (navigation.current.wheelMode === 'scroll' && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const unit =
        e.deltaMode === 1
          ? styleTokens.zoom.wheelLine
          : e.deltaMode === 2
            ? board.clientHeight
            : styleTokens.zoom.actual;
      navigation.current.zoomAt(
        Math.exp(
          -Math.max(
            -styleTokens.zoom.wheelLimit,
            Math.min(styleTokens.zoom.wheelLimit, e.deltaY * unit),
          ) * styleTokens.zoom.wheelSensitivity,
        ),
        e.clientX,
        e.clientY,
      );
    };
    // Chromium and Firefox express trackpad pinch as Ctrl+wheel. WebKit also
    // provides native gesture events with an absolute scale for each gesture.
    let scale: number = styleTokens.zoom.actual;
    const gesture = (event: Event) => {
      const e = event as MouseEvent & { scale: number };
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'gesturestart') scale = styleTokens.zoom.actual;
      else if (e.scale > 0) {
        navigation.current.zoomAt(e.scale / scale, e.clientX, e.clientY);
        scale = e.scale;
      }
    };
    board.addEventListener('wheel', wheel, { passive: false });
    board.addEventListener('gesturestart', gesture, { passive: false });
    board.addEventListener('gesturechange', gesture, { passive: false });
    return () => {
      board.removeEventListener('wheel', wheel);
      board.removeEventListener('gesturestart', gesture);
      board.removeEventListener('gesturechange', gesture);
    };
  }, []);
  // Zoom changes the canvas transform. Reuse the painted cards while their content and
  // geometry are stable. Commands on a cached card still read the current document and scope.
  const live = useRef(c);
  live.current = c;
  // The element cache follows node IDs across the projected and committed trees.
  // Its inputs are exactly the rendered fields; polling and a lock on a different
  // chapter do not change a leaf. Keep interaction handlers on the latest editor.
  const faceEditor = useMemo(() => {
    const beginInlineEdit: typeof c.beginInlineEdit = (node, ...args) =>
      live.current.beginInlineEdit(
        live.current.rows.find((r) => r.node.id === node.id)?.node ?? node,
        ...args,
      );
    const focusProps: typeof c.focusProps = (...args) => ({
      ...live.current.focusProps(...args),
      onFocus: () => live.current.focusProps(...args).onFocus(),
    });
    return new Proxy({} as typeof c, {
      get(_editor, property: keyof typeof c) {
        if (property === 'beginInlineEdit') return beginInlineEdit;
        if (property === 'focusProps') return focusProps;
        return live.current[property];
      },
    });
  }, []);
  const editing = c.editing || c.newHeading ? c : undefined;
  const cache = useMemo(
    () =>
      new Map<
        string,
        {
          inputs: unknown[];
          left: number;
          top: number;
          element: React.ReactElement;
        }
      >(),
    [
      c.snapshot?.id,
      c.snapshot?.path,
      c.language,
      c.profile.type,
      c.profile.legacy,
      c.navigation.arrangement,
    ],
  );
  const renderCard = useMemo(() => {
    const returned = new Set(c.progress?.batch.entries.map((e) => e.id));
    return (
      row: LayoutNode,
      origin: { x: number; y: number },
      card: MapCardContent,
      edge?: ReturnType<typeof connections>[number],
    ) => {
      const { node, w, h, depth } = row;
      const left = row.x - origin.x,
        top = row.y - origin.y;
      const current = live.current;
      const change = preview?.marks.get(node.id);
      if (preview && change && change.kind !== 'renumber')
        return (
          <StructureCard
            key={node.id}
            row={row}
            preview={preview}
            mark={change}
            beforeTitle={current.numbers.get(change.id)?.title}
            language={c.language}
            style={{ translate: `${left}px ${top}px`, width: w, height: h }}
            open={() => live.current.enterReview(preview.key)}
          />
        );
      const selected = !preview && current.selection.includes(node.id);
      const handles =
        selected && !current.locked && current.navigation.items.length === 1 && !current.newHeading;
      const { child, sibling } = handles
        ? handleSizes(row, current.layout!.nodes, current.navigation.arrangement, current.zoom)
        : { child: 0, sibling: 0 };
      const allOwners = current.targets.byNode.get(node.id);
      const owners = preview ? allOwners?.filter((item) => item.readOnly) : allOwners;
      const mark = owners && scopeMark(owners, node.id);
      const narrow = current.navigation.editorWidth < breakpoints.narrow;
      const parts =
        owners?.length || (node.collapsed && node.children.length)
          ? scopeNodeCaption(current, node, narrow)
          : [];
      const caption = parts.map((p) => p.text).join(' · ');
      const cornerRead = mark === 'reference';
      const metadata = cornerRead ? parts.filter((p) => p.kind !== 'reference') : parts;
      const annotation = !!metadata.length && owners?.some((i) => !i.reviewBatch);
      const nodeState = current.nodeStatus(node.id);
      const state =
        preview &&
        !change &&
        nodeState === 'pending' &&
        current.review.current?.entry.id === node.id &&
        !current.review.items.some((i) => i.key !== preview.key && i.entry.id === node.id)
          ? undefined
          : nodeState;
      const ready = current.locked && returned.has(node.id);
      const writingBadge =
        ready || state === 'processing' || state === 'pending' || state === 'applied';
      const number = current.numbers.get(node.id);
      const hidden = node.collapsed && current.navigation.counts.get(node.id);
      const controls = handles || !!node.children.length;
      const input = current.editing === node.id || current.newHeading?.node.id === node.id;
      const inputs = [
        dense,
        !dense && current.locked,
        w,
        h,
        depth,
        edge?.dropLead,
        edge?.first,
        edge?.last,
        selected,
        child,
        sibling,
        handles,
        mark,
        annotation,
        caption,
        state,
        ready,
        node.collapsed,
        !!node.children.length,
        node.kind,
        controls && (current.locked || current.busy || !!current.recovery || !!current.newHeading),
        card.flow,
        card.hasBody,
        card.count,
        card.excerpt,
        card.titleLines,
        card.excerptLines,
        current.value(node, 'title'),
        current.labels.get(node.id),
        number?.prefix,
        number?.title,
        hidden && hidden?.pending,
        hidden && hidden?.selected,
        input,
        owners?.some((i) => isBranch(i) && i.nodeId !== node.id) || false,
      ];
      const previous = cache.get(node.id);
      if (!input && previous && previous.inputs.every((v, i) => Object.is(v, inputs[i]))) {
        if (previous.left !== left || previous.top !== top) {
          previous.left = left;
          previous.top = top;
          previous.element = React.cloneElement(previous.element, {
            style: { ...previous.element.props.style, translate: `${left}px ${top}px` },
          });
        }
        return previous.element;
      }
      const element = (
        <div
          key={node.id}
          className="mw-node"
          data-map-card=""
          {...current.nodeProps(node)}
          data-selected={selected}
          data-scope-covered={
            (!preview && owners?.some((i) => isBranch(i) && i.nodeId !== node.id)) || undefined
          }
          data-state={state}
          title={undefined}
          onClickCapture={(e) => {
            if (
              e.ctrlKey ||
              e.metaKey ||
              e.shiftKey ||
              (e.target as HTMLElement).closest('button,input')
            )
              return;
            const editor = live.current,
              item = editor.review.items.find((i) => i.entry.id === node.id);
            if (editor.locked) {
              if (ready) {
                e.stopPropagation();
                editor.previewGeneration(node.id);
              }
              return;
            }
            if (item) {
              e.stopPropagation();
              editor.enterReview(item.key);
            }
          }}
          data-scope-mark={writingBadge ? undefined : mark}
          data-writing-badge={writingBadge || undefined}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (
              !e.ctrlKey &&
              !e.metaKey &&
              !e.shiftKey &&
              !(e.target as HTMLElement)?.closest?.('button,input')
            )
              faceEditor.beginInlineEdit(node);
          }}
          aria-label={[c.labels.get(node.id) ?? node.title, caption].filter(Boolean).join(' · ')}
          onClick={(e) => live.current.nodeInteraction(node).onClick(e)}
          data-card-flow={card.flow}
          data-reading-body={card.hasBody || undefined}
          data-drop-first={edge?.first || undefined}
          data-drop-last={edge?.last || undefined}
          data-drop-axis={c.navigation.arrangement === 'down' && depth === 1 ? 'x' : 'y'}
          data-depth={Math.min(depth, 3)}
          style={
            {
              translate: `${left}px ${top}px`,
              width: w,
              height: h,
              '--mw-child-size': child + 'px',
              '--mw-sibling-size': sibling + 'px',
              '--mw-drop-lead': (edge?.dropLead ?? 0) + 'px',
              '--mw-map-title-lines': card.titleLines,
              '--mw-map-excerpt-lines': card.excerptLines,
            } as React.CSSProperties
          }
        >
          {(!dense ||
            cornerRead ||
            (!writingBadge && (mark === 'anchor' || (selected && !mark)))) && (
            <div className="mw-card-marks" aria-hidden="true">
              {cornerRead && (
                <span data-scope-caption="reference">{current.t('scopeReferenceShort')}</span>
              )}
              {!dense && !writingBadge && !current.locked && (
                <Pencil title={current.t('doubleEdit')} />
              )}
              {!writingBadge && (mark === 'anchor' || (selected && !mark)) && (
                <span className="mw-selection-check">
                  <Icon name="check" />
                </span>
              )}
            </div>
          )}
          <div className="mw-node-content">
            <MapTitle editor={faceEditor} node={node} />
            {annotation && !writingBadge ? (
              <small className="mw-map-scope" title={caption}>
                <NodeScopeCaption parts={metadata} />
              </small>
            ) : (
              !writingBadge &&
              card.count && (
                <small className="mw-map-count">{(!cornerRead && caption) || card.count}</small>
              )
            )}
            {card.excerpt && (!annotation || writingBadge) && (
              <small className="mw-map-excerpt">{card.excerpt}</small>
            )}
          </div>
          {writingBadge && (
            <div className="mw-node-status" key={ready ? 'ready' : state}>
              {ready ? (
                <span data-badge="ready">{current.t('readyToView')}</span>
              ) : (
                <StateBadges editor={faceEditor} node={node} />
              )}
            </div>
          )}
          {state === 'processing' && (
            <span className="mw-node-track" aria-hidden="true">
              <i />
            </span>
          )}
          {state === 'conflict' && <StateBadges editor={faceEditor} node={node} />}
          {node.collapsed && <FoldBadges editor={faceEditor} node={node} />}
          {!!node.children.length && <FoldButton editor={faceEditor} node={node} />}
          {handles && (
            <>
              {node.kind !== 'preamble' && <AddNodeButton editor={faceEditor} node={node} child />}
              {depth > 0 && sibling > 0 && (
                <AddNodeButton editor={faceEditor} node={node} child={false} />
              )}
            </>
          )}
        </div>
      );
      cache.set(node.id, { left, top, inputs, element });
      return element;
    };
  }, [
    c.cardSource,
    c.nodeStatusKey,
    c.progress,
    c.navigation.counts,
    c.visible,
    c.navigation.editorWidth,
    c.labels,
    c.locked,
    c.busy,
    c.recovery,
    c.language,
    c.profile.type,
    c.navigation.hideLabels,
    c.navigation.arrangement,
    editing,
    cache,
    preview,
    dense,
  ]);
  // Preserve accessible labels for the whole document immediately. Paint the
  // additional old-number text when a card approaches the viewport. Crossing
  // a screen boundary updates once, independent of the number of scroll frames.
  const [readingWindow, refreshWindow] = React.useReducer((v: number) => v + 1, 0);
  const numberedFaces = useMemo(
    () => new WeakMap<React.ReactElement, React.ReactElement>(),
    [preview, c.language],
  );
  const { size, offset, mapScroll } = c.navigation;
  const bufferX = size.width / 4,
    bufferY = size.height / 4;
  useLayoutEffect(() => {
    const port = c.board.current;
    if (!dense || !port || !size.width || !size.height) return;
    let column = Math.floor(mapScroll.current.left / bufferX),
      line = Math.floor(mapScroll.current.top / bufferY);
    function moved() {
      const nextColumn = Math.floor(port!.scrollLeft / bufferX),
        nextLine = Math.floor(port!.scrollTop / bufferY);
      if (column === nextColumn && line === nextLine) return;
      column = nextColumn;
      line = nextLine;
      refreshWindow();
    }
    port.addEventListener('scroll', moved, { passive: true });
    return () => port.removeEventListener('scroll', moved);
  }, [c.board, dense, bufferX, bufferY, mapScroll]);
  // Give a distant card a searchable text and keyboard stop at the correct drag
  // rect. Mount its controls when a reader approaches the card. A focussed
  // card is always hydrated, even with a screen reader and preventScroll.
  const restoringFocus = useRef<string>();
  useLayoutEffect(() => {
    const id = restoringFocus.current;
    if (!id) return;
    restoringFocus.current = undefined;
    const card = c.board.current?.querySelector<HTMLElement>(
      `.mw-node[data-node-id="${CSS.escape(id)}"]`,
    );
    c.focusWithoutSelecting(card?.querySelector<HTMLElement>('.mw-node-title') ?? card);
  }, [readingWindow]);
  // A global article insertion can renumber hundreds of ordinary cards. Their
  // geometry, excerpt and controls survive. Reconcile only the number in the
  // existing title and keep the rest of the previously painted element tree.
  function reviewedNumber(face: React.ReactElement, row: LayoutNode) {
    const mark = preview?.marks.get(row.node.id);
    if (!preview || mark?.kind !== 'renumber') return face;
    const cached = numberedFaces.get(face);
    if (cached) return cached;
    const number = preview.numbers.get(row.node.id);
    const former = mark.oldNumber && formerNumber(mark.oldNumber, c.language);
    const open = () => live.current.enterReview(preview.key);
    const painted = React.cloneElement(face, {
      role: 'group',
      'data-review-key': preview.key,
      'data-structure-kind': 'renumber',
      'aria-label': [number?.prefix, number?.title, former].filter(Boolean).join(' · '),
      title: [number?.prefix, number?.title, former].filter(Boolean).join(' · '),
      onClickCapture: (e: React.MouseEvent) => {
        e.stopPropagation();
        open();
      },
      onDoubleClickCapture: (e: React.MouseEvent) => e.stopPropagation(),
      onFocusCapture: (e: React.FocusEvent) => e.stopPropagation(),
      onKeyDownCapture: (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          open();
        }
      },
    });
    numberedFaces.set(face, painted);
    return painted;
  }
  // A receipt changes authority immediately, including offscreen. Only a chapter
  // entering the reading window needs new text or a different projected card.
  const distant = useMemo(
    () => new Map<string, { inputs: unknown[]; face: React.ReactElement }>(),
    [c.snapshot?.id, c.snapshot?.path, c.navigation.arrangement, c.language],
  );
  function distantCard(row: LayoutNode, x: number, y: number) {
    const { node } = row;
    const id = node.id;
    const label = c.numbers.get(id);
    const title = [label?.prefix.trim(), label?.title ?? node.title].filter(Boolean).join(' ');
    const card = layout!.cards.get(id)!;
    const left = row.x - x,
      top = row.y - y;
    const inputs = [
      title,
      card.excerpt,
      card.titleLines,
      card.excerptLines,
      left,
      top,
      row.w,
      row.h,
      row.depth,
    ];
    const prior = distant.get(id);
    if (prior && prior.inputs.every((value, i) => value === inputs[i])) return prior.face;
    function click(e: React.MouseEvent<HTMLElement>) {
      e.stopPropagation();
      const current = live.current;
      const review = current.structurePreview;
      if (review?.marks.has(id)) current.enterReview(review.key);
      else
        current
          .nodeInteraction(current.rows.find((r) => r.node.id === id)?.node ?? node)
          .onClick(e);
    }
    const face = (
      <div
        key={id}
        className="mw-node"
        data-distant=""
        onDoubleClick={(e) => {
          const current = live.current;
          if (!current.structurePreview?.marks.has(id) && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
            e.stopPropagation();
            current.beginInlineEdit(current.rows.find((r) => r.node.id === id)?.node ?? node);
          }
        }}
        onClick={click}
        data-node-id={id}
        data-depth={Math.min(row.depth, 3)}
        data-drop-axis={c.navigation.arrangement === 'down' && row.depth === 1 ? 'x' : 'y'}
        style={
          {
            translate: `${left}px ${top}px`,
            width: row.w,
            height: row.h,
            '--mw-map-title-lines': card.titleLines,
            '--mw-map-excerpt-lines': card.excerptLines,
          } as React.CSSProperties
        }
      >
        <span
          className="mw-node-title"
          tabIndex={0}
          {...faceEditor.focusProps(id)}
          onFocus={() => {
            const current = live.current;
            current.focusProps(id, !current.structurePreview?.marks.has(id)).onFocus();
          }}
          onClick={click}
        >
          {title}
        </span>
        {card.excerpt && <small className="mw-map-excerpt">{card.excerpt}</small>}
      </div>
    );
    distant.set(id, { inputs, face });
    return face;
  }
  // Keep the cards actually visible before a receipt. Buffer-only neighbours
  // need detailed faces only when their destination approaches the viewport.
  const previousWindow = useRef<{
    window: number;
    zoom: number;
    arrangement: Arrangement;
    ids: Set<string>;
  }>();
  const cards = useMemo(() => {
    if (!layout) return;
    const scroll = mapScroll.current;
    const near = (
      x: number,
      y: number,
      right: number,
      bottom: number,
      padX = bufferX,
      padY = bufferY,
    ) =>
      !dense ||
      (size.width > 0 &&
        size.height > 0 &&
        right * c.zoom + offset.x >= scroll.left - padX &&
        x * c.zoom + offset.x <= scroll.left + size.width + padX &&
        bottom * c.zoom + offset.y >= scroll.top - padY &&
        y * c.zoom + offset.y <= scroll.top + size.height + padY);
    const prior = previousWindow.current;
    const keep =
      preview &&
      prior?.window === readingWindow &&
      prior.zoom === c.zoom &&
      prior.arrangement === c.navigation.arrangement
        ? prior.ids
        : undefined;
    const onscreen = new Set<string>();
    const nearbyNumbers =
      dense && preview
        ? new Set(
            layout.nodes
              .filter(
                (r) =>
                  preview.marks.get(r.node.id)?.kind === 'renumber' &&
                  near(r.x, r.y, r.x + r.w, r.y + r.h),
              )
              .map((r) => r.node.id),
          )
        : undefined;
    const numbering = preview && { preview, nearbyNumbers };
    const focusId =
      c.board.current?.ownerDocument?.activeElement?.closest?.<HTMLElement>('[data-node-id]')
        ?.dataset.nodeId;
    const pinned = new Set([...c.selection, c.editing, c.newHeading?.node.id, focusId]);
    const elements = Array.from(branches, ([id, rows]) => {
      // A real group extent lets the browser skip an entire off-screen chapter while
      // keeping its text searchable, its buttons focusable, and its scroll coordinates valid.
      let x = rows[0].x,
        y = rows[0].y,
        right = x,
        bottom = y;
      for (const row of rows) {
        x = Math.min(x, row.x);
        y = Math.min(y, row.y);
        right = Math.max(right, row.x + row.w);
        bottom = Math.max(bottom, row.y + row.h);
      }
      let detailed = false;
      const faces = rows.map((row) => {
        const key = row.node.id;
        if (
          !near(row.x, row.y, row.x + row.w, row.y + row.h) &&
          !keep?.has(key) &&
          !pinned.has(key)
        )
          return distantCard(row, x, y);
        detailed = true;
        if (dense && (keep?.has(key) || near(row.x, row.y, row.x + row.w, row.y + row.h, 0, 0)))
          onscreen.add(key);
        return reviewedNumber(
          renderCard(row, { x, y }, layout.cards.get(key)!, paths.get(key)),
          row,
        );
      });
      // A connector can cross the viewport even when neither endpoint is inside.
      const drawLines = near(x, y, right, bottom) || detailed;
      return (
        <div
          key={id}
          data-map-branch={id}
          onFocusCapture={(e) => {
            const target = (e.target as HTMLElement).closest<HTMLElement>('.mw-node[data-distant]');
            if (target) {
              restoringFocus.current = target.dataset.nodeId;
              refreshWindow();
            }
          }}
          style={{ translate: `${x}px ${y}px`, width: right - x, height: bottom - y }}
        >
          <ReviewNumbers.Provider value={drawLines ? numbering : undefined}>
            <ChapterContents
              id={id}
              width={right - x}
              height={bottom - y}
              viewBox={`${x - rows[0].x} ${y - rows[0].y} ${right - x} ${bottom - y}`}
              lines={drawLines ? edges.local.get(id)! : []}
              faces={faces}
            />
          </ReviewNumbers.Provider>
        </div>
      );
    });
    return {
      elements,
      window: readingWindow,
      zoom: c.zoom,
      arrangement: c.navigation.arrangement,
      ids: onscreen,
    };
  }, [
    distant,
    branches,
    layout,
    edges,
    paths,
    renderCard,
    c.selection,
    c.targets.byNode,
    c.zoom,
    readingWindow,
    size.width,
    size.height,
    offset.x,
    offset.y,
    numberedFaces,
  ]);
  useLayoutEffect(() => {
    previousWindow.current = cards;
  }, [cards]);
  useLayoutEffect(() => {
    const current = new Set(layout?.nodes.map((row) => row.node.id));
    for (const id of cache.keys()) if (!current.has(id)) cache.delete(id);
    for (const id of distant.keys()) if (!current.has(id)) distant.delete(id);
    for (const id of paintedPorts.current.keys())
      if (!current.has(id)) paintedPorts.current.delete(id);
    for (const id of paintedPaths.current.keys())
      if (!current.has(id)) paintedPaths.current.delete(id);
  }, [layout, cache, distant]);
  const extent = c.navigation.extent;
  if (!layout || !extent) return null;
  return (
    <div
      className="mw-map-wrap"
      data-arrangement={c.navigation.arrangement}
      data-dense={dense}
      data-narrow={c.navigation.editorWidth < breakpoints.narrow}
      data-hide-labels={c.navigation.hideLabels}
    >
      <MapControls editor={c} />
      <div className="mw-map-tools">
        <FoldLevels editor={c} />
        <ChoiceMenu
          kind="layout"
          menuLabel={c.t('arrangement')}
          title={c.t('arrangement')}
          value={c.navigation.arrangement}
          options={arrangements.map((value) => ({
            value,
            label: c.t(value === 'down' ? 'downLayout' : value),
          }))}
          onSelect={c.navigation.setArrangement}
        />
      </div>
      <div
        className="mw-map"
        ref={c.navigation.attachBoard}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('.mw-node')) c.center();
        }}
        data-tree-surface
        tabIndex={-1}
      >
        <div
          className="mw-canvas-size"
          style={{
            width:
              2 * c.navigation.size.width +
              Math.max(c.navigation.size.width, extent.width * c.zoom),
            height:
              2 * c.navigation.size.height +
              Math.max(c.navigation.size.height, extent.height * c.zoom),
          }}
        >
          <div
            className="mw-canvas"
            style={{
              width: extent.width,
              height: extent.height,
              transform: `translate(${c.navigation.offset.x}px,${c.navigation.offset.y}px) scale(${c.zoom})`,
            }}
          >
            <div className="mw-map-plane">
              {preview ? (
                <StructureEnvelope layout={layout} preview={preview} language={c.language} />
              ) : (
                halos
              )}
              <MapTrunks editor={c} dense={dense} width={extent.width} height={extent.height}>
                {edges.trunks}
              </MapTrunks>
              {c.creatingParentId && !preview && (
                <CreatingMapCard
                  editor={c}
                  layout={layout}
                  parentId={c.creatingParentId}
                  arrangement={c.navigation.arrangement}
                  width={c.navigation.editorWidth}
                  language={c.language}
                />
              )}
              {cards?.elements}
            </div>
          </div>
          <div ref={marquee} className="mw-selection-box" hidden aria-hidden="true" />
        </div>
      </div>
      {dense && !c.locked && <DensePencils editor={c} />}
      {preview && added.length > 0 && <StructureBeacon editor={c} rows={added} />}
      {c.inlineEdit && layout.nodes.some((row) => row.node.id === c.inlineEdit!.id) && (
        <MapEditCard key={c.inlineEdit.id} editor={c} />
      )}
    </div>
  );
}
function Pencil({ title }: { title: string }) {
  return (
    <span className="mw-edit-pencil" title={title}>
      <Icon name="edit" />
    </span>
  );
}

/** Dense manuscripts keep every title and action in the DOM. The decorative
 * SVG is shared by the current pointer and keyboard targets only. */
function DensePencils({ editor: c }: WithEditor) {
  const template = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const board = c.board.current,
      source = template.current;
    if (!board || !source) return;
    const shown = new Map<HTMLElement, Node>();
    const card = (target: EventTarget | null) =>
      target instanceof Element &&
      board.contains(target) &&
      !isProjectedTarget(target, c.structurePreview)
        ? target.closest<HTMLElement>('.mw-node:not([data-review-key],[data-writing-badge])')
        : null;
    let hover = card(board.querySelector('.mw-node:hover')),
      focus = card(board.ownerDocument.activeElement);
    function refresh() {
      for (const [el, icon] of shown)
        if (el !== hover && el !== focus) {
          icon.parentNode?.removeChild(icon);
          shown.delete(el);
        }
      for (const el of [hover, focus]) {
        if (!el || shown.has(el)) continue;
        const marks = el.querySelector(':scope > .mw-card-marks');
        const icon = (marks ? source!.firstElementChild! : source!).cloneNode(true);
        (marks ?? el).insertBefore(icon, marks?.querySelector('.mw-selection-check') ?? null);
        shown.set(el, icon);
      }
    }
    const onPointer = (e: PointerEvent) => {
      const next = card(e.type === 'pointerover' ? e.target : e.relatedTarget);
      if (hover !== next) {
        hover = next;
        refresh();
      }
    };
    const onFocus = (e: FocusEvent) => {
      const next = card(e.type === 'focusin' ? e.target : e.relatedTarget);
      if (focus !== next) {
        focus = next;
        refresh();
      }
    };
    const life = new AbortController();
    for (const name of ['pointerover', 'pointerout'] as const)
      board.addEventListener(name, onPointer, { signal: life.signal });
    for (const name of ['focusin', 'focusout'] as const)
      board.addEventListener(name, onFocus, { signal: life.signal });
    refresh();
    return () => {
      life.abort();
      for (const icon of shown.values()) icon.parentNode?.removeChild(icon);
    };
  }, [
    c.board,
    c.layout,
    c.selection,
    c.targets.byNode,
    c.nodeStatusKey,
    c.language,
    c.structurePreview,
  ]);
  return (
    <div hidden>
      <div className="mw-card-marks" aria-hidden="true" ref={template}>
        <Pencil title={c.t('doubleEdit')} />
      </div>
    </div>
  );
}

/** Keep the SVG raster for the shared root spine close to the viewport.
 * Its paths retain world coordinates for hit testing and all three arrangements. */
function MapTrunks({
  editor: c,
  dense,
  width,
  height,
  children,
}: WithEditor & {
  dense: boolean;
  width: number;
  height: number;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { size, offset, mapScroll } = c.navigation;
  const clip =
    dense &&
    size.width > 0 &&
    size.height > 0 &&
    (width * c.zoom > mapTokens.spineViewports * size.width ||
      height * c.zoom > mapTokens.spineViewports * size.height);
  useLayoutEffect(() => {
    const box = ref.current,
      svg = box?.firstElementChild;
    const port = c.board.current;
    if (!box || !svg || !port || !clip) return;
    const w = size.width / c.zoom,
      h = size.height / c.zoom;
    let lastX: number | undefined, lastY: number | undefined;
    function update(event?: Event) {
      const scroll = event ? { left: port!.scrollLeft, top: port!.scrollTop } : mapScroll.current;
      const x = Math.max(
        0,
        Math.min(width, Math.floor((scroll.left - offset.x) / c.zoom / w) * w - w),
      );
      const y = Math.max(
        0,
        Math.min(height, Math.floor((scroll.top - offset.y) / c.zoom / h) * h - h),
      );
      if (x === lastX && y === lastY) return;
      lastX = x;
      lastY = y;
      const spanX = Math.max(
        mapTokens.minExtent,
        Math.min(width - x, mapTokens.spineViewports * w),
      );
      const spanY = Math.max(
        mapTokens.minExtent,
        Math.min(height - y, mapTokens.spineViewports * h),
      );
      Object.assign(box!.style, {
        left: x + 'px',
        top: y + 'px',
        width: spanX + 'px',
        height: spanY + 'px',
        overflow: 'hidden',
      });
      svg!.setAttribute('viewBox', `${x} ${y} ${spanX} ${spanY}`);
    }
    update();
    port.addEventListener('scroll', update, { passive: true });
    return () => {
      port.removeEventListener('scroll', update);
      box.removeAttribute('style');
      svg.removeAttribute('viewBox');
    };
  }, [
    clip,
    c.board,
    c.zoom,
    width,
    height,
    size.width,
    size.height,
    offset.x,
    offset.y,
    mapScroll,
  ]);
  return (
    <div className="mw-trunks" aria-hidden="true" ref={ref}>
      <svg className="mw-connections" width={clip ? '100%' : width} height={clip ? '100%' : height}>
        {children}
      </svg>
    </div>
  );
}

const ReviewNumbers = React.createContext<
  { preview: StructureProjection; nearbyNumbers?: Set<string> } | undefined
>(undefined);
function MapTitle({ editor, node }: WithEditor & { node: MindNode }) {
  const numbering = React.useContext(ReviewNumbers);
  const preview = numbering?.preview;
  const mark = preview?.marks.get(node.id);
  return (
    <NodeTitle
      editor={editor}
      node={node}
      projectedNumber={mark?.kind === 'renumber' ? preview?.numbers.get(node.id) : undefined}
      former={
        mark?.kind === 'renumber' &&
        mark.oldNumber &&
        (!numbering?.nearbyNumbers || numbering.nearbyNumbers.has(node.id))
          ? formerNumber(mark.oldNumber, editor.language)
          : undefined
      }
    />
  );
}

/** Most chapters translate as a unit at receipt time. Their graph, text and
 * controls stay mounted without reconciling their descendants on that commit. */
const ChapterContents = React.memo(
  function ChapterContents({
    id,
    width,
    height,
    viewBox,
    faces,
    lines,
  }: {
    id: string;
    width: number;
    height: number;
    viewBox: string;
    faces: React.ReactElement[];
    lines: React.ReactElement[];
  }) {
    return (
      <>
        <div className="mw-branch-lines" data-branch-edges={id} aria-hidden="true">
          <svg className="mw-connections" width={width} height={height} viewBox={viewBox}>
            {lines}
          </svg>
        </div>
        {faces}
      </>
    );
  },
  (a, b) =>
    a.id === b.id &&
    a.viewBox === b.viewBox &&
    a.width === b.width &&
    a.height === b.height &&
    sameElements(a.faces, b.faces) &&
    sameElements(a.lines, b.lines),
);
function sameElements(a: React.ReactElement[], b: React.ReactElement[]) {
  return a.length === b.length && a.every((element, i) => element === b[i]);
}

/** Outside the canvas and drawer flow: zoom controls have a fixed, unoccluded slot. */
export function MapControls({ editor: c }: WithEditor) {
  if (c.view !== 'map') return null;
  return (
    <div className="mw-map-controls">
      <ActionButton
        editor={c}
        label="zoomOut"
        icon={<Icon name="minus" />}
        disabled={c.zoom <= c.navigation.minZoom}
        action={() => c.navigation.stepZoom(styleTokens.zoom.actual / styleTokens.zoom.step)}
      />
      <output title={c.t(c.navigation.hideLabels ? 'hiddenLabelsHint' : 'readableZoom')}>
        {Number((c.zoom * styleTokens.zoom.percent).toFixed(c.zoom < 0.01 ? 2 : 0))}%
      </output>
      <ActionButton
        editor={c}
        label="zoomIn"
        icon={<Icon name="plus" />}
        disabled={c.zoom >= 3}
        action={() => c.navigation.stepZoom(styleTokens.zoom.step)}
      />
      <ActionButton editor={c} label="center" icon={c.t('fitLabel')} action={c.center} />
    </div>
  );
}
