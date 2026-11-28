import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { breakpoints, mapTokens, styleTokens } from '../../style-tokens.ts';
import type { MapCardSource } from '../map-card.ts';
import { flatten, type MindNode, type Operation } from '../../model.ts';
import { documentKey, type Snapshot } from '../types.ts';
import {
  layouts,
  fitZoom,
  keepReadingPositions,
  readArrangement,
  type Arrangement,
} from '../layout.ts';
import { foldTargets, hiddenCounts, type FoldCommand } from '../folding.ts';
import type { ReviewItem } from '../review-selection.ts';
import { HISTORY_BATCHES } from '../../history.ts';
import { MapMotion } from '../map-motion.ts';
import { ancestors, panIntoView, projectTree } from '../navigation.ts';
import { scopeModel } from '../../selection-scope.ts';
import { nodeItems, type SelectionItem, type SelectionSource } from '../selection.ts';
import {
  articlePosition,
  captureOutlineAnchor,
  firstArticle,
  restoreOutlineAnchor,
  type OutlineViewportAnchor,
  type ReadingAnchor,
} from '../reading.ts';
export type EditorView = 'map' | 'outline' | 'preview';
type Position = { left: number; top: number };
type FocusMode = 'auto' | 'chapter' | 'all';
type WheelMode = 'zoom' | 'scroll';
interface SelectionBeforeDeletion {
  group: string;
  items: SelectionItem[];
  anchor?: SelectionItem;
}
interface SavedViewport {
  view: EditorView;
  narrow?: boolean;
  explicitView?: boolean;
  selection: string[];
  zoom: number;
  positions: Partial<Record<EditorView, Position>>;
  focusMode?: FocusMode;
  chapter?: string;
  arrangement?: Arrangement;
  wheelMode?: WheelMode;
  anchor?: ReadingAnchor;
}
type Move = 'origin' | 'position' | 'anchor' | 'fit';
interface ZoomPoint {
  x: number;
  y: number;
  worldX: number;
  worldY: number;
  zoom: number;
}

export function useNavigation(
  snapshot: Snapshot | null,
  editor: RefObject<HTMLElement>,
  source: MapCardSource,
  reviews: ReviewItem[],
  saveFolds: (build: (root: MindNode) => Operation[]) => Promise<void>,
  displayRoot: MindNode | undefined = snapshot?.root,
  nativeComposer = false,
  sessionId = '',
) {
  const [hydratedDocument, setHydratedDocument] = useState<string>();
  const [view, setViewState] = useState<EditorView>('outline');
  const explicitView = useRef(false);
  const model = useMemo(
    () => scopeModel(snapshot?.root, snapshot?.token),
    [snapshot?.root, snapshot?.token],
  );
  const [selected, updateSelection] = useState<{ items: SelectionItem[] }>({
    items: [],
  });
  const currentSelection = useRef(selected);
  const selectionLog = useRef<{ time: number; source: SelectionSource; count: number }[]>([]);
  // Tree commands accept whole nodes. A paragraph can never silently become a whole-node grant.
  const selection = useMemo(
    () =>
      selected.items
        .filter((i) => i.paragraph === undefined && !i.reviewBatch)
        .map((i) => i.nodeId),
    [selected.items],
  );
  function setItems(items: SelectionItem[], source: SelectionSource = 'action') {
    items = model.normalize(items);
    const next = { items };
    currentSelection.current = next;
    if (source === 'document') selectionLog.current = [];
    selectionLog.current.push({ time: Date.now(), source, count: items.length });
    if (selectionLog.current.length > 80) selectionLog.current.shift();
    updateSelection(next);
  }
  function setSelection(ids: string[]) {
    setItems(nodeItems(ids));
  }
  const [zoom, setZoom] = useState<number>(styleTokens.zoom.actual);
  const deletions = useRef<SelectionBeforeDeletion[]>([]);
  const [location, setLocation] = useState<{ id: string; onLocated: () => void }>();
  const [arrangement, setArrangementState] = useState<Arrangement>('right');
  const [wheelMode, setWheelMode] = useState<WheelMode>('zoom');
  const [size, setSize] = useState({ width: 0, height: 0, fitHeight: 0 });
  const [editorWidth, setEditorWidth] = useState<number>(mapTokens.initialWidth),
    [editorHeight, setEditorHeight] = useState<number>(styleTokens.size.editorFallback);
  const [focusMode, setFocusMode] = useState<FocusMode>('auto');
  const [chapter, setChapter] = useState<string>();
  const [folds, setFolds] = useState(new Map<string, boolean>());
  const [bodyJump, setBodyJump] = useState<{ id: string }>();
  const focused = focusMode === 'chapter' && view !== 'preview';
  const currentChapter =
    chapter && snapshot?.root.children.some((n) => n.id === chapter)
      ? chapter
      : snapshot?.root.children.find((n) => n.kind !== 'preamble')?.id;
  const focusChapter = focused ? currentChapter : undefined;
  const projected = useMemo(
    () => displayRoot && projectTree(displayRoot, focusChapter, folds),
    [displayRoot, focusChapter, folds],
  );
  const visible = useMemo(() => (projected ? flatten(projected, true) : []), [projected]);
  const counts = useMemo(
    () => hiddenCounts(projected, reviews, selected.items),
    [projected, reviews, selected.items],
  );
  const cardSource = useMemo(() => ({ ...source, foldCounts: counts }), [source, counts]);
  const dense = visible.length > mapTokens.denseAbove;
  const extent = useMemo(
    () => (projected ? layouts[arrangement](projected, editorWidth, dense, cardSource) : null),
    [projected, arrangement, editorWidth, dense, cardSource],
  );
  const reading = useRef<{
    tree: NonNullable<typeof extent>;
    owner: string;
    form: Arrangement;
    width: number;
  }>();
  const saved = reading.current;
  const held =
    view === 'map' &&
    saved?.owner === documentKey(snapshot) &&
    saved?.form === arrangement &&
    saved?.width === editorWidth
      ? saved.tree
      : undefined;
  const layout = useMemo(
    () => (extent && held ? keepReadingPositions(extent, held) : extent),
    [extent, held],
  );
  function keepReading() {
    const s = latest.current;
    if (s.view === 'map' && s.layout && !reading.current)
      reading.current = {
        tree: s.layout,
        owner: documentKey(s.snapshot),
        form: s.arrangement,
        width: s.editorWidth,
      };
  }
  function resumeLayout() {
    reading.current = undefined;
  }
  const board = useRef<HTMLDivElement | null>(null),
    outline = useRef<HTMLDivElement>(null),
    preview = useRef<HTMLDivElement | null>(null);
  const [mapPort, setMapPort] = useState<HTMLDivElement | null>(null);
  const attachBoard = useCallback((port: HTMLDivElement | null) => {
    board.current = port;
    setMapPort(port);
  }, []);
  const documentId = useRef<string>(),
    positions = useRef<SavedViewport['positions']>({});
  const session = useRef(sessionId);
  const anchor = useRef<ReadingAnchor>(),
    pending = useRef<{ view: EditorView; move: Move }>();
  const styleAnchor = useRef<OutlineViewportAnchor>();
  const explicitAnchor = useRef(false);
  const zoomPoint = useRef<ZoomPoint>();
  const previewWidth = useRef(0);
  const previousMapSize = useRef<{ port: HTMLElement; width: number; height: number }>();
  const placed = useRef<{ port: HTMLElement; left: number; top: number }>();
  const motion = useRef(new MapMotion());
  const requested = useRef<{ id: string; controls: boolean }>();
  const [placement, place] = useReducer((n: number) => n + 1, 0);
  // A viewport of travel at either edge lets a point near a small tree stay under the pointer.
  const offset = {
    x: size.width + Math.max(0, (size.width - ((held ?? layout)?.width ?? 0) * zoom) / 2),
    y: size.height + Math.max(0, (size.height - ((held ?? layout)?.height ?? 0) * zoom) / 2),
  };
  const minZoom = layout
    ? Math.min(
        styleTokens.zoom.mapMin,
        fitZoom(size.width || editorWidth, size.fitHeight || editorHeight, layout),
      )
    : styleTokens.zoom.mapMin;
  const state = {
    snapshot,
    view,
    selection,
    zoom,
    layout,
    chapter,
    focusMode,
    arrangement,
    wheelMode,
    editorWidth,
    offset,
  };
  const latest = useRef(state);
  latest.current = state;
  const element = () => ({ map: board, outline, preview })[latest.current.view].current;
  const floatingControls = () =>
    editor.current!.querySelectorAll(
      '.mw-map-controls, .mw-map-tools, .mw-workspace > .mw-footer, .mw-writing-dock',
    );
  const floatingControlBounds = () =>
    Array.from(floatingControls(), (el) => el.getBoundingClientRect()).filter(
      (r) => r.width && r.height,
    );
  function mapSlot(port: HTMLElement) {
    const frame = port.getBoundingClientRect();
    let top = 0,
      bottom = port.clientHeight;
    for (const box of floatingControlBounds()) {
      if (box.bottom <= frame.top || box.top >= frame.top + port.clientHeight) continue;
      if ((box.top + box.bottom) / 2 < frame.top + port.clientHeight / 2)
        top = Math.max(top, box.bottom - frame.top);
      else bottom = Math.min(bottom, box.top - frame.top);
    }
    return { top, height: Math.max(mapTokens.minExtent, bottom - top) };
  }
  function scroll(port: HTMLElement, position: Position) {
    if (port === outline.current) {
      // Ordinary scrolling ends at the last chapter. An explicit reading position can
      // still align that chapter near the top when returning from another view.
      port.style.removeProperty('--mw-outline-anchor-space');
      const extra = Math.ceil(position.top) - (port.scrollHeight - port.clientHeight);
      if (extra > 0) port.style.setProperty('--mw-outline-anchor-space', extra + 'px');
    }
    const prev = placed.current;
    if (
      port === board.current &&
      (prev?.port !== port || prev.left !== port.scrollLeft || prev.top !== port.scrollTop)
    )
      motion.current.scrolled(port);
    port.scrollTo(position);
    placed.current = { port, left: port.scrollLeft, top: port.scrollTop };
  }
  function savePosition() {
    const s = latest.current,
      port = element();
    if (
      !s.snapshot ||
      documentId.current !== documentKey(s.snapshot) ||
      pending.current ||
      zoomPoint.current
    )
      return;
    if (port)
      positions.current[s.view] = {
        left: port.scrollLeft - (s.view === 'map' ? port.clientWidth : 0),
        top: port.scrollTop - (s.view === 'map' ? port.clientHeight : 0),
      };
    try {
      localStorage.setItem(
        `mindwrite:viewport:${documentKey(s.snapshot)}`,
        JSON.stringify({
          view: s.view,
          explicitView: explicitView.current,
          narrow: (editor.current?.clientWidth ?? mapTokens.initialWidth) < breakpoints.narrow,
          selection: s.selection,
          zoom: s.zoom,
          positions: positions.current,
          focusMode: s.focusMode,
          chapter: s.chapter,
          arrangement: s.arrangement,
          wheelMode: s.wheelMode,
          anchor: anchor.current,
        } satisfies SavedViewport),
      );
    } catch {
      /* Browsing also works with local preferences disabled. */
    }
  }
  function rememberDeletion(entry: SelectionBeforeDeletion) {
    deletions.current = [...deletions.current.slice(1 - HISTORY_BATCHES), entry];
    try {
      // Viewport writes also run on scroll. Save large selections only when a deletion commits.
      localStorage.setItem(
        'mindwrite:deletion-selection:' + JSON.stringify([sessionId, documentId.current]),
        JSON.stringify(deletions.current),
      );
    } catch {
      // The open editor can still restore the selection if browser storage is full.
    }
  }
  function selectionBeforeDeletion(group: string) {
    return deletions.current.find((entry) => entry.group === group);
  }
  function firstVisible(port: HTMLElement, view: EditorView): ReadingAnchor | undefined {
    const s = latest.current;
    if (view !== 'map' || !s.layout) return firstArticle(port, view);
    // Reading every DOMRect would force Chromium to lay out every skipped chapter while panning.
    const x0 = (port.scrollLeft - s.offset.x) / s.zoom,
      y0 = (port.scrollTop - s.offset.y) / s.zoom;
    const x1 = x0 + port.clientWidth / s.zoom,
      y1 = y0 + port.clientHeight / s.zoom;
    let first: { id: string; x: number; y: number; body: boolean } | undefined;
    for (const r of s.layout.nodes) {
      if (r.x + r.w <= x0 || r.x >= x1 || r.y + r.h <= y0 || r.y >= y1) continue;
      const x = Math.max(x0, r.x),
        y = Math.max(y0, r.y);
      const body = !!s.layout.cards.get(r.node.id)?.hasBody;
      if (
        !first ||
        (body && !first.body) ||
        (body === first.body && (y < first.y || (y === first.y && x < first.x)))
      )
        first = { id: r.node.id, x, y, body };
    }
    return first && { id: first.id, paragraph: 0, line: 0 };
  }
  function onScroll() {
    const port = element(),
      s = latest.current;
    if (!port || pending.current || zoomPoint.current) return;
    // Width changes can clamp scrollTop before ResizeObserver delivers the new
    // pagination. Keep the last article captured in the previous text layout.
    if (s.view === 'preview' && previewWidth.current !== port.clientWidth) return;
    if (s.view === 'map' && (size.width !== port.clientWidth || size.height !== port.clientHeight))
      return;
    const last = placed.current;
    if (!(last?.port === port && port.scrollLeft === last.left && port.scrollTop === last.top)) {
      if (s.view === 'map') motion.current.scrolled(port);
      const first = firstVisible(port, s.view);
      if (first && (s.view !== 'map' || first.id !== anchor.current?.id)) {
        anchor.current = first;
        explicitAnchor.current = false;
      }
    }
    savePosition();
  }
  function captureStyleAnchor() {
    const s = latest.current;
    if (s.view === 'outline' && outline.current) {
      const captured = captureOutlineAnchor(outline.current);
      styleAnchor.current = captured;
      if (captured?.anchor.id) {
        anchor.current = captured.anchor;
        explicitAnchor.current = false;
      }
    } else if (s.view === 'preview' && preview.current) {
      const first = firstArticle(preview.current, 'preview');
      if (first) anchor.current = first;
      styleAnchor.current = undefined;
    } else {
      styleAnchor.current = undefined;
    }
  }
  function restoreStyleAnchor() {
    const s = latest.current;
    const saved = styleAnchor.current;
    styleAnchor.current = undefined;
    if (s.view === 'outline' && outline.current) {
      const pos = saved
        ? restoreOutlineAnchor(outline.current, saved)
        : anchor.current
          ? articlePosition(outline.current, 'outline', anchor.current)
          : undefined;
      if (pos) {
        scroll(outline.current, pos);
        savePosition();
      }
    } else if (s.view === 'preview' && preview.current && anchor.current) {
      applyAnchor();
      savePosition();
    }
  }
  function markReading(id: string, position?: ReadingAnchor) {
    anchor.current = position ?? { id, paragraph: 0, line: 0 };
    explicitAnchor.current = true;
  }
  function unfold(id: string, root = latest.current.snapshot?.root, includeTarget = false) {
    if (!root) return;
    if (includeTarget) setBodyJump({ id });
    const chain = ancestors(root, id);
    if (chain[1]) setChapter(chain[1].id);
    setFolds((old) => {
      const closed = (includeTarget ? chain : chain.slice(0, -1)).filter(
        (n) => old.get(n.id) ?? n.collapsed,
      );
      if (!closed.length) return old;
      const next = new Map(old);
      closed.forEach((n) => next.set(n.id, false));
      return next;
    });
  }
  function reveal(id: string, root = latest.current.snapshot?.root, includeTarget = false) {
    markReading(id);
    unfold(id, root, includeTarget);
  }
  function requestEnsure(id: string, controls = false) {
    requested.current = { id, controls };
    place();
  }
  function ensure(id: string, controls = false) {
    const port = board.current,
      s = latest.current,
      row = s.layout?.nodes.find((n) => n.node.id === id);
    if (!port || !row) return;
    const child = row.node.kind !== 'preamble',
      sibling = row.depth > 0;
    const handle = controls ? styleTokens.size.controlSmall * s.zoom : 0;
    const slot = mapSlot(port);
    const point = panIntoView(
      {
        left: port.scrollLeft,
        top: port.scrollTop + slot.top,
        width: port.clientWidth,
        height: slot.height,
      },
      {
        left: s.offset.x + row.x * s.zoom,
        top: s.offset.y + row.y * s.zoom,
        width: row.w * s.zoom + (child ? handle : 0),
        height: row.h * s.zoom + (sibling ? handle : 0),
      },
    );
    scroll(port, { left: point.left, top: point.top - slot.top });
  }
  function applyAnchor(showChapterStart = false) {
    const port = element(),
      s = latest.current,
      a = anchor.current;
    if (!port || !a) return false;
    // Use final map coordinates even during the CSS layout transition.
    const row = s.view === 'map' && s.layout?.nodes.find((n) => n.node.id === a.id);
    if (row) {
      const saved = positions.current.map;
      // Restore the reader's composition before bringing an off-screen anchor into view.
      scroll(port, {
        left: port.clientWidth + (saved?.left ?? 0),
        top: port.clientHeight + (saved?.top ?? 0),
      });
      ensure(row.node.id);
      return true;
    }
    const pos = articlePosition(port, s.view, a, showChapterStart);
    if (!pos) return false;
    scroll(port, pos);
    return true;
  }
  function ready() {
    const req = pending.current,
      port = element(),
      s = latest.current;
    if (!req || req.view !== s.view || !port || hydratedDocument !== documentKey(s.snapshot))
      return;
    if (
      s.view === 'map' &&
      (!s.layout ||
        !size.width ||
        !size.height ||
        port.clientWidth !== size.width ||
        port.clientHeight !== size.height ||
        editorWidth !== editor.current?.clientWidth)
    )
      return;
    if (s.view === 'map' && req.move === 'origin') {
      const root = s.layout!.nodes[0],
        inset = 2 * styleTokens.space.medium;
      const readable = Math.min(
        s.zoom,
        (size.width - inset) / root.w,
        (size.height - inset) / root.h,
      );
      if (readable > 0 && readable < s.zoom) {
        setZoom(readable);
        return;
      }
    }
    if (req.move === 'fit' && s.layout) {
      const { height, top } = mapSlot(port);
      const next = fitZoom(port.clientWidth, height, s.layout);
      if (Math.abs(next - s.zoom) > s.zoom * 0.0001) {
        setZoom(next);
        return;
      }
      pending.current = undefined;
      scroll(port, {
        left: s.offset.x + (s.layout.width * s.zoom - port.clientWidth) / 2,
        top: s.offset.y + (s.layout.height * s.zoom - height) / 2 - top,
      });
      return;
    }
    pending.current = undefined;
    if (req.move === 'anchor' && applyAnchor()) return;
    const pos = req.move === 'position' && positions.current[s.view];
    let left = pos ? pos.left : 0,
      top = pos ? pos.top : 0;
    if (s.view === 'map') {
      left += port.clientWidth;
      top += port.clientHeight;
      if (!pos && s.arrangement === 'down') {
        const root = s.layout!.nodes[0];
        left = s.offset.x + (root.x + root.w / 2) * s.zoom - port.clientWidth / 2;
      }
    }
    scroll(port, { left, top });
    if (s.view === 'map' && !pos) ensure(s.layout!.nodes[0].node.id);
  }
  function moveForView(next: EditorView): Move {
    if (next === 'map' && !explicitAnchor.current)
      return positions.current.map ? 'position' : 'origin';
    return anchor.current ? 'anchor' : 'position';
  }
  function previewReady() {
    if (latest.current.view !== 'preview' || !preview.current) return;
    previewWidth.current = preview.current.clientWidth;
    if (pending.current) ready();
    else if (anchor.current) applyAnchor();
  }
  function setView(next: EditorView) {
    explicitView.current = true;
    const s = latest.current;
    if (s.view === next) return;
    const port = element();
    if (!anchor.current && port) anchor.current = firstVisible(port, s.view);
    savePosition();
    if (
      anchor.current &&
      s.view === 'preview' &&
      s.snapshot &&
      !visible.some((r) => r.node.id === anchor.current!.id)
    ) {
      // The full manuscript may be scrolled to a descendant hidden in the tree.
      const path = ancestors(s.snapshot.root, anchor.current.id);
      const visibleIds = new Set(visible.map((r) => r.node.id));
      const parent = path.reverse().find((n) => visibleIds.has(n.id));
      anchor.current = parent ? { id: parent.id, paragraph: 0, line: 0 } : undefined;
    } else if (anchor.current && next !== 'preview') unfold(anchor.current.id);
    pending.current = { view: next, move: moveForView(next) };
    setViewState(next);
  }
  function center() {
    resumeLayout();
    explicitView.current = true;
    zoomPoint.current = undefined;
    setViewState('map');
    pending.current = { view: 'map', move: 'fit' };
    if (latest.current.view === 'map') place();
  }
  function readable(id = latest.current.selection.at(-1) ?? currentChapter) {
    setZoom(styleTokens.zoom.actual);
    if (id) {
      reveal(id);
      requestEnsure(id);
    }
  }
  function locate(id: string, onLocated: () => void, includeTarget = false, root?: MindNode) {
    reveal(id, root, includeTarget);
    setLocation({ id, onLocated });
  }
  useLayoutEffect(() => {
    if (!location) return;
    const { id, onLocated } = location;
    if (view === 'map') {
      // The target can be folded before the jump. Measure its rendered title
      // and wait for the new scale to commit before focusing a hidden label.
      const title = board.current?.querySelector<HTMLElement>(
        `.mw-node[data-node-id="${CSS.escape(id)}"] .mw-title-text`,
      );
      const font = title ? parseFloat(getComputedStyle(title).fontSize) : styleTokens.type.aux.size;
      if (font * zoom < styleTokens.type.aux.size) {
        zoomPoint.current = undefined;
        setZoom(
          Math.max(
            styleTokens.zoom.actual,
            Math.ceil((styleTokens.type.aux.size * styleTokens.zoom.percent) / font) /
              styleTokens.zoom.percent,
          ),
        );
        return;
      }
    }
    setLocation(undefined);
    if (view === 'map')
      ensure(id, latest.current.selection.length === 1 && latest.current.selection[0] === id);
    else applyAnchor(!!editor.current?.querySelector('.mw-diagnostics[data-report="import"]'));
    onLocated();
  }, [location, zoom, view]);
  function setArrangement(value: Arrangement) {
    if (view === 'map') explicitView.current = true;
    if (value === arrangement) {
      savePosition();
      return;
    }
    if (view === 'map')
      pending.current = {
        view,
        move: anchor.current ? 'anchor' : 'origin',
      };
    motion.current.captureControls(board.current);
    setArrangementState(value);
  }
  function zoomAt(factor: number, clientX: number, clientY: number) {
    const port = board.current,
      s = latest.current,
      tree = s.layout;
    if (!port || !tree || !Number.isFinite(factor) || factor <= 0) return;
    const rect = port.getBoundingClientRect(),
      x = clientX - rect.left,
      y = clientY - rect.top;
    const last = zoomPoint.current;
    const from = last?.zoom ?? s.zoom;
    let next = Math.min(styleTokens.zoom.mapMax, Math.max(minZoom, from * factor));
    if (Math.abs(next - 1) < 0.00001) next = styleTokens.zoom.actual;
    if (next === from) return;
    resumeLayout();
    const worldX = last
      ? last.worldX + (x - last.x) / from
      : (port.scrollLeft + x - s.offset.x) / from;
    const worldY = last
      ? last.worldY + (y - last.y) / from
      : (port.scrollTop + y - s.offset.y) / from;
    zoomPoint.current = { x, y, worldX, worldY, zoom: next };
    pending.current = undefined;
    setZoom(next);
  }
  function stepZoom(factor: number) {
    const rect = board.current?.getBoundingClientRect();
    if (rect) zoomAt(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }
  function browseChapter(id: string) {
    markReading(id);
    if (latest.current.view === 'map') requestEnsure(id);
    else {
      pending.current = { view: latest.current.view, move: 'anchor' };
      place();
    }
  }
  function expandChapter(id: string) {
    unfold(id, undefined, true);
    browseChapter(id);
  }
  async function fold(command: FoldCommand) {
    motion.current.captureControls(board.current);
    const owner = documentKey(snapshot);
    let ids = new Set<string>();
    await saveFolds((root) => {
      const targets = foldTargets(root, command);
      ids = new Set(Array.from(targets.keys(), (n) => n.id));
      return Array.from(targets).flatMap(([node, collapsed]) =>
        node.collapsed === collapsed ? [] : [{ type: 'update' as const, id: node.id, collapsed }],
      );
    });
    if (documentKey(latest.current.snapshot) !== owner) return;
    setBodyJump((old) => (old && ids.has(old.id) ? undefined : old));
    setFolds((old) => {
      if (![...old.keys()].some((id) => ids.has(id))) return old;
      return new Map([...old].filter(([id]) => !ids.has(id)));
    });
    if ('level' in command) {
      if (focused) setFocusMode('all');
    } else if (focused && !command.collapsed && 'id' in command) {
      const path = ancestors(latest.current.snapshot!.root, command.id);
      if (path[1]) setChapter(path[1].id);
    }
  }
  function toggleFold(id: string, recursive = false) {
    const node = visible.find((row) => row.node.id === id)?.node;
    return node
      ? fold({ id, scope: recursive ? 'subtree' : 'node', collapsed: !node.collapsed })
      : Promise.resolve();
  }
  useLayoutEffect(() => {
    if (!snapshot) return;
    const rows = flatten(snapshot.root);
    const ids = new Set(rows.map((r) => r.node.id));
    const sameDocument =
      documentId.current === documentKey(snapshot) && session.current === sessionId;
    if (!sameDocument) {
      session.current = sessionId;
      documentId.current = documentKey(snapshot);
      setHydratedDocument(documentKey(snapshot));
      setLocation(undefined);
      motion.current.reset();
      resumeLayout();
      requested.current = undefined;
      let saved: SavedViewport | undefined;
      try {
        saved =
          JSON.parse(
            localStorage.getItem(`mindwrite:viewport:${documentKey(snapshot)}`) ??
              localStorage.getItem(`mindwrite:viewport:${snapshot.id}`) ??
              'null',
          ) ?? undefined;
      } catch {
        /* Ignore damaged preferences. */
      }
      deletions.current = [];
      try {
        const entries = JSON.parse(
          localStorage.getItem(
            'mindwrite:deletion-selection:' + JSON.stringify([sessionId, documentId.current]),
          ) ?? '[]',
        );
        if (Array.isArray(entries))
          deletions.current = entries
            .slice(-HISTORY_BATCHES)
            .filter(
              (entry) =>
                typeof entry?.group === 'string' &&
                Array.isArray(entry.items) &&
                entry.items.every((item: SelectionItem) => typeof item?.nodeId === 'string'),
            );
      } catch {
        // Ignore unavailable or damaged local selection history.
      }
      positions.current = saved?.positions ?? {};
      const mapPosition = positions.current.map;
      if (mapPosition && !(Number.isFinite(mapPosition.left) && Number.isFinite(mapPosition.top)))
        delete positions.current.map;
      const selected =
        !nativeComposer && Array.isArray(saved?.selection)
          ? saved.selection.filter((id) => ids.has(id))
          : [];
      setItems(nodeItems(selected), 'document');
      anchor.current = saved?.anchor && ids.has(saved.anchor.id) ? saved.anchor : undefined;
      explicitAnchor.current = !!anchor.current && selected.includes(anchor.current.id);
      const narrow = (editor.current?.clientWidth ?? editorWidth) < breakpoints.narrow;
      const next =
        saved && ['map', 'outline', 'preview'].includes(saved.view)
          ? saved.view
          : narrow
            ? 'outline'
            : 'map';
      explicitView.current =
        saved?.explicitView ?? (saved ? saved.view !== (saved.narrow ? 'outline' : 'map') : false);
      setViewState(next);
      setZoom(
        saved && Number.isFinite(saved.zoom) && saved.zoom > 0
          ? Math.min(styleTokens.zoom.mapMax, saved.zoom)
          : styleTokens.zoom.actual,
      );
      setArrangementState(readArrangement(saved?.arrangement));
      setWheelMode(saved?.wheelMode === 'scroll' ? 'scroll' : 'zoom');
      setFocusMode(
        saved?.focusMode === 'chapter' || saved?.focusMode === 'all' ? saved.focusMode : 'auto',
      );
      setChapter(saved?.chapter);
      setFolds(new Map());
      setBodyJump(undefined);
      zoomPoint.current = undefined;
      pending.current = {
        view: next,
        move:
          next === 'preview' && anchor.current
            ? 'anchor'
            : saved?.positions?.[next]
              ? 'position'
              : moveForView(next),
      };
    } else {
      setFolds((old) => {
        if (!old.size) return old;
        // An undo or another editor can change the saved flag under a temporary reveal.
        const kept = rows.filter(({ node }) => node.collapsed && old.has(node.id));
        return kept.length === old.size ? old : new Map(kept.map(({ node }) => [node.id, false]));
      });
      const old = currentSelection.current;
      const kept = old.items.filter((item) => ids.has(item.nodeId));
      if (kept.length !== old.items.length) setItems(kept, 'history');
    }
  }, [snapshot?.id, snapshot?.path, snapshot?.token, sessionId]);
  useLayoutEffect(() => {
    const container = editor.current;
    if (!container) return;
    let narrow = container.clientWidth < breakpoints.narrow;
    const resize = () => {
      const nextNarrow = container.clientWidth < breakpoints.narrow,
        s = latest.current;
      if (nextNarrow !== narrow && !explicitView.current && s.view !== 'preview') {
        const next = nextNarrow ? 'outline' : 'map';
        pending.current = { view: next, move: moveForView(next) };
        if (anchor.current) unfold(anchor.current.id);
        setViewState(next);
      }
      narrow = nextNarrow;
      setEditorWidth(container.clientWidth);
      setEditorHeight(container.clientHeight);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    return () => observer.disconnect();
  }, []);
  const hasContent =
    !!snapshot &&
    (!!displayRoot?.children.length ||
      !!snapshot.root.body.trim() ||
      !!cardSource.value(snapshot.root, 'body').trim());
  const hasSelection = selection.length > 0;
  useLayoutEffect(() => {
    const port = mapPort;
    if (!port || port !== board.current) return;
    if (!pending.current && previousMapSize.current?.port !== port) {
      pending.current = { view: 'map', move: moveForView('map') };
    }
    const resize = () => {
      const width = port.clientWidth,
        height = port.clientHeight,
        fitHeight = mapSlot(port).height;
      setSize((old) =>
        old.width === width && old.height === height && old.fitHeight === fitHeight
          ? old
          : { width, height, fitHeight },
      );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(port);
    for (const control of floatingControls()) observer.observe(control);
    resize();
    return () => observer.disconnect();
  }, [mapPort, hasSelection]);
  useLayoutEffect(() => {
    const point = zoomPoint.current,
      port = board.current;
    if (port && size.width === port.clientWidth && size.height === port.clientHeight) {
      const old = previousMapSize.current;
      if (
        !point &&
        !pending.current &&
        old?.port === port &&
        (old.width !== size.width || old.height !== size.height)
      ) {
        scroll(port, {
          left: port.scrollLeft + size.width - old.width,
          top: port.scrollTop + size.height - old.height,
        });
      }
      previousMapSize.current = { port, ...size };
    }
    if (point && layout && port && zoom === point.zoom) {
      scroll(port, {
        left: offset.x + point.worldX * zoom - point.x,
        top: offset.y + point.worldY * zoom - point.y,
      });
      zoomPoint.current = undefined;
    }
  }, [layout, view, zoom, size, hasContent, hydratedDocument, editorWidth]);
  // A transient status footer can resize the board during a toolbar click and disappear
  // before ResizeObserver runs. Finish a pending placement against the settled DOM.
  useLayoutEffect(() => {
    const port = board.current;
    if (pending.current) ready();
    if (!port || !layout || view !== 'map') {
      motion.current.reset();
      return;
    }
    if (pending.current || zoomPoint.current) return;
    const target = requested.current;
    requested.current = undefined;
    if (target) ensure(target.id, target.controls);
    motion.current.place(port, layout, offset, zoom, !!held);
  }, [placement, layout, offset.x, offset.y, zoom, view, size, hydratedDocument]);
  useEffect(() => () => motion.current.reset(), []);
  useEffect(() => {
    savePosition();
  }, [
    selection,
    zoom,
    view,
    snapshot?.id,
    snapshot?.path,
    focusMode,
    chapter,
    arrangement,
    wheelMode,
  ]);
  useEffect(() => {
    window.addEventListener('beforeunload', savePosition);
    return () => {
      savePosition();
      window.removeEventListener('beforeunload', savePosition);
    };
  }, []);
  return {
    view,
    readable,
    hasContent,
    hideLabels: zoom < mapTokens.hideLabelsBelow,
    editorWidth,
    editorHeight,
    setView,
    selection,
    items: selected.items,
    currentSelection,
    selectionLog,
    setItems,
    setSelection,
    model,
    minZoom,
    zoom,
    board,
    attachBoard,
    outline,
    preview,
    size,
    center,
    locate,
    previewReady,
    onScroll,
    savePosition,
    rememberDeletion,
    selectionBeforeDeletion,
    reveal,
    ensure: requestEnsure,
    keepReading,
    resumeLayout,
    layout,
    extent: held ? layout : extent,
    visible,
    projected,
    focused,
    focusMode,
    setFocusMode,
    chapter: currentChapter,
    setChapter,
    fold,
    counts,
    bodyJump,
    toggleFold,
    expandChapter,
    browseChapter,
    offset,
    arrangement,
    setArrangement,
    wheelMode,
    setWheelMode,
    zoomAt,
    stepZoom,
    markReading,
    unfold,
    captureStyleAnchor,
    restoreStyleAnchor,
  };
}
