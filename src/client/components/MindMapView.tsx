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
import type { MapCardContent } from '../map-card.ts';
import { isBranch, type ScopeItem } from '../../selection-scope.ts';
import { scopeMark, scopeNodeCaption } from '../scope-presentation.ts';
import { NodeScopeCaption } from './NodeScopeCaption.tsx';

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
  const dense = c.visible.length > mapTokens.denseAbove;
  useLayoutEffect(() => {
    const port = c.board.current;
    if (!port || !dense || c.navigation.hideLabels || typeof IntersectionObserver === 'undefined')
      return;
    // Prepare only the cards and chapters around the reading viewport. Promoting a newly
    // focused card during pointerdown makes the first animated frames wait for rasterization.
    const layers = port.querySelectorAll('.mw-node, [data-map-branch]');
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries)
          target.toggleAttribute('data-map-visible', isIntersecting);
      },
      { root: port, rootMargin: `${2 * styleTokens.space.gutter}px` },
    );
    for (const layer of layers) observer.observe(layer);
    return () => {
      observer.disconnect();
      for (const layer of layers) layer.removeAttribute('data-map-visible');
    };
  }, [c.board, c.visible, dense, c.navigation.hideLabels]);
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
      connections(chapters, c.navigation.arrangement).map(({ row, path }) => [row.node.id, path]),
    );
    for (const rows of branches.values()) {
      const { x, y } = rows[0];
      const local = rows.map((row) => ({ ...row, x: row.x - x, y: row.y - y }));
      for (const { row, path } of connections(local, c.navigation.arrangement))
        result.set(row.node.id, path);
    }
    return result;
  }, [branches, c.navigation.arrangement]);
  const paintedPaths = useRef(new WeakMap<LayoutNode['node'], React.ReactElement>());
  const edges = useMemo(() => {
    const active = new Set<string>();
    const references = new Set<string>();
    for (const [id, owners] of c.targets.byNode) {
      if (owners.some((i) => !i.readOnly && !i.reviewBatch && isBranch(i) && i.nodeId !== id))
        active.add(id);
      if (scopeMark(owners, id) === 'reference') references.add(id);
    }
    function paint(rows: LayoutNode[]) {
      // Shared directory trunks must keep the selected stroke on top.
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
        const d = paths.get(row.node.id);
        let edge = paintedPaths.current.get(row.node);
        if (
          !edge ||
          edge.props.d !== d ||
          edge.props['data-active'] !== selected ||
          edge.props['data-generating'] !== generating ||
          edge.props['data-reference'] !== reference
        ) {
          edge = (
            <path
              key={row.node.id}
              data-to={row.node.id}
              data-active={selected}
              data-generating={generating}
              data-reference={reference}
              d={d}
            />
          );
          paintedPaths.current.set(row.node, edge);
        }
        (selected ? highlighted : normal).push(edge);
      }
      return [...normal, ...highlighted];
    }
    const groups = [...branches.values()];
    const local = new Map(
      groups.map((rows) => {
        const head = rows[0];
        return [
          head.node.id,
          <g>
            {paint(rows.slice(1))}
            {c.navigation.arrangement !== 'directory' &&
              rows.map((row) => {
                if (row.node.collapsed || !row.node.children.length) return null;
                const port = exitPort(row, c.navigation.arrangement);
                return (
                  <circle
                    key={row.node.id}
                    cx={port.x - head.x}
                    cy={port.y - head.y}
                    data-active={row.node.children.some((child) => active.has(child.id))}
                    data-generating={
                      (c.nodeStatus(row.node.id, 'heading') === 'processing' &&
                        row.node.children.some(
                          (child) =>
                            active.has(child.id) &&
                            c.nodeStatus(child.id, 'heading') === 'processing',
                        )) ||
                      undefined
                    }
                  />
                );
              })}
          </g>,
        ];
      }),
    );
    return { trunks: paint(groups.slice(1).map((rows) => rows[0])), local };
  }, [branches, paths, c.targets.byNode, c.nodeStatusKey, c.navigation.arrangement]);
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
  const editing = c.editing || c.newHeading ? c : undefined;
  const renderCard = useMemo(() => {
    const returned = new Set(c.progress?.batch.entries.map((e) => e.id));
    const faceEditor = {
      ...c,
      select: (...args: Parameters<typeof c.select>) => live.current.select(...args),
      beginInlineEdit: (...args: Parameters<typeof c.beginInlineEdit>) =>
        live.current.beginInlineEdit(...args),
      add: (...args: Parameters<typeof c.add>) => live.current.add(...args),
      perform: (...args: Parameters<typeof c.perform>) => live.current.perform(...args),
      get navigation() {
        return live.current.navigation;
      },
    };
    const cache = new WeakMap<
      LayoutNode['node'],
      {
        left: number;
        top: number;
        w: number;
        h: number;
        selected: boolean;
        child: number;
        sibling: number;
        owners?: ScopeItem[];
        element: React.ReactElement;
      }
    >();
    return (row: LayoutNode, origin: { x: number; y: number }, card: MapCardContent) => {
      const { node, w, h, depth } = row;
      const left = row.x - origin.x,
        top = row.y - origin.y;
      const current = live.current;
      const selected = current.selection.includes(node.id);
      const handles = selected && current.navigation.items.length === 1 && !current.newHeading;
      const { child, sibling } = handles
        ? handleSizes(row, current.layout!.nodes, current.navigation.arrangement, current.zoom)
        : { child: 0, sibling: 0 };
      const owners = current.targets.byNode.get(node.id);
      const previous = cache.get(node);
      if (
        previous &&
        previous.w === w &&
        previous.h === h &&
        previous.selected === selected &&
        previous.owners === owners &&
        previous.child === child &&
        previous.sibling === sibling
      ) {
        if (previous.left !== left || previous.top !== top) {
          previous.left = left;
          previous.top = top;
          previous.element = React.cloneElement(previous.element, {
            style: { ...previous.element.props.style, translate: `${left}px ${top}px` },
          });
        }
        return previous.element;
      }
      const mark = owners && scopeMark(owners, node.id);
      const narrow = current.navigation.editorWidth < breakpoints.narrow;
      const parts = scopeNodeCaption(current, node, narrow);
      const caption = parts.map((p) => p.text).join(' · ');
      const cornerRead = mark === 'reference';
      const metadata = cornerRead ? parts.filter((p) => p.kind !== 'reference') : parts;
      const annotation = !!metadata.length && owners?.some((i) => !i.reviewBatch);
      const state = current.nodeStatus(node.id);
      const ready = current.locked && returned.has(node.id);
      const writingBadge =
        ready || state === 'processing' || state === 'pending' || state === 'applied';
      const element = (
        <div
          key={node.id}
          className="mw-node"
          {...current.nodeProps(node)}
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
              live.current.beginInlineEdit(node);
          }}
          aria-label={[c.labels.get(node.id) ?? node.title, caption].filter(Boolean).join(' · ')}
          onClick={(e) => live.current.nodeInteraction(node).onClick(e)}
          data-card-flow={card.flow}
          data-reading-body={card.hasBody || undefined}
          data-drop-axis={c.navigation.arrangement === 'down' && depth === 1 ? 'x' : 'y'}
          data-depth={Math.min(depth, 3)}
          style={
            {
              translate: `${left}px ${top}px`,
              width: w,
              height: h,
              '--mw-child-size': child + 'px',
              '--mw-sibling-size': sibling + 'px',
              '--mw-map-title-lines': card.titleLines,
              '--mw-map-excerpt-lines': card.excerptLines,
            } as React.CSSProperties
          }
        >
          <div className="mw-card-marks" aria-hidden="true">
            {cornerRead && (
              <span data-scope-caption="reference">{current.t('scopeReferenceShort')}</span>
            )}
            {!c.locked && !writingBadge && (
              <span className="mw-edit-pencil" title={c.t('doubleEdit')}>
                <Icon name="edit" />
              </span>
            )}
            {!writingBadge && (mark === 'anchor' || (selected && !mark)) && (
              <span className="mw-selection-check">
                <Icon name="check" />
              </span>
            )}
          </div>
          <div className="mw-node-content">
            <NodeTitle editor={faceEditor} node={node} />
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
                <StateBadges editor={current} node={node} />
              )}
            </div>
          )}
          {state === 'processing' && (
            <span className="mw-node-track" aria-hidden="true">
              <i />
            </span>
          )}
          {state === 'conflict' && <StateBadges editor={current} node={node} />}
          <FoldBadges editor={faceEditor} node={node} />

          <FoldButton editor={faceEditor} node={node} />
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
      cache.set(node, { left, top, w, h, selected, child, sibling, owners, element });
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
  ]);
  const cards = useMemo(
    () =>
      layout &&
      Array.from(branches, ([id, rows]) => {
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
        return (
          <div
            key={id}
            data-map-branch={id}
            style={{ translate: `${x}px ${y}px`, width: right - x, height: bottom - y }}
          >
            <div className="mw-branch-lines" data-branch-edges={id} aria-hidden="true">
              <svg
                className="mw-connections"
                width={right - x}
                height={bottom - y}
                viewBox={`${x - rows[0].x} ${y - rows[0].y} ${right - x} ${bottom - y}`}
              >
                {edges.local.get(id)}
              </svg>
            </div>
            {rows.map((row) => renderCard(row, { x, y }, layout.cards.get(row.node.id)!))}
          </div>
        );
      }),
    [branches, layout, edges, renderCard, c.selection, c.targets.byNode, c.zoom],
  );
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
              {halos}
              <div className="mw-trunks" aria-hidden="true">
                <svg className="mw-connections" width={extent.width} height={extent.height}>
                  {edges.trunks}
                </svg>
              </div>
              {cards}
            </div>
          </div>
          <div ref={marquee} className="mw-selection-box" hidden aria-hidden="true" />
        </div>
      </div>
      {c.inlineEdit && layout.nodes.some((row) => row.node.id === c.inlineEdit!.id) && (
        <MapEditCard key={c.inlineEdit.id} editor={c} />
      )}
    </div>
  );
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
