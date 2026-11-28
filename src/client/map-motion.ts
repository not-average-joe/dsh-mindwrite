import type { LayoutNode, TreeLayout } from './layout.ts';
import {
  fadeIn,
  flip,
  interpolate,
  markFlight,
  reducedMotion,
  remaining,
  type Box,
} from './motion.ts';

interface Camera {
  x: number;
  y: number;
  zoom: number;
}
interface Flight {
  first: Box;
  last: Box;
  animation: Animation;
}
interface Scene extends Camera {
  port: HTMLElement;
  tree: TreeLayout;
  left: number;
  top: number;
}
function box(row: LayoutNode, camera: Camera): Box {
  return {
    x: camera.x + row.x * camera.zoom,
    y: camera.y + row.y * camera.zoom,
    w: row.w * camera.zoom,
    h: row.h * camera.zoom,
  };
}
function same(a: Box, b: Box) {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}
function crosses(a: Box, b: Box, w: number, h: number) {
  return (
    Math.max(a.x + a.w, b.x + b.w) >= 0 &&
    Math.min(a.x, b.x) <= w &&
    Math.max(a.y + a.h, b.y + b.h) >= 0 &&
    Math.min(a.y, b.y) <= h
  );
}

/** Screen-space endpoints include the final scroll and zoom. Only visible flights own layers. */
export class MapMotion {
  private scene?: Scene;
  private flights = new Map<string, Flight>();
  private animations = new Set<Animation>();
  private cameraFlight?: Flight;
  private controls = new Map<HTMLElement, Box>();

  captureControls(port: HTMLElement | null) {
    this.controls.clear();
    if (!port?.isConnected || reducedMotion()) return;
    const frame = port.getBoundingClientRect();
    for (const el of port.querySelectorAll<HTMLElement>('.mw-node > :is(.mw-fold, .mw-add-node)')) {
      const r = el.getBoundingClientRect();
      if (
        r.right >= frame.left &&
        r.left <= frame.right &&
        r.bottom >= frame.top &&
        r.top <= frame.bottom
      )
        this.controls.set(el, { x: r.x, y: r.y, w: r.width, h: r.height });
    }
  }

  reset() {
    for (const a of this.animations) a.cancel();
    this.animations.clear();
    this.controls.clear();
    this.flights.clear();
    this.cameraFlight = undefined;
    this.scene = undefined;
  }
  scrolled(port: HTMLElement) {
    const s = this.scene;
    if (s?.port !== port) return;
    s.x += s.left - port.scrollLeft;
    s.y += s.top - port.scrollTop;
    s.left = port.scrollLeft;
    s.top = port.scrollTop;
  }

  place(
    port: HTMLElement,
    tree: TreeLayout,
    offset: { x: number; y: number },
    zoom: number,
    reading = false,
  ) {
    const next = {
      port,
      tree,
      zoom,
      x: offset.x - port.scrollLeft,
      y: offset.y - port.scrollTop,
      left: port.scrollLeft,
      top: port.scrollTop,
    };
    const old = this.scene;
    if (!old || old.port !== port || reducedMotion()) {
      this.reset();
      this.scene = next;
      return;
    }
    const cameraChanged = next.x !== old.x || next.y !== old.y || zoom !== old.zoom;
    if (!cameraChanged && (tree === old.tree || reading)) {
      this.scene = next;
      return;
    }
    const geometryChanged =
      tree !== old.tree &&
      (tree.nodes.length !== old.tree.nodes.length ||
        tree.nodes.some((r, i) => {
          const p = old.tree.nodes[i];
          return (
            r.node.id !== p.node.id || r.x !== p.x || r.y !== p.y || r.w !== p.w || r.h !== p.h
          );
        }));
    this.scene = next;
    if (!geometryChanged && !cameraChanged) return;

    const width = port.clientWidth,
      height = port.clientHeight;
    const lastCamera = this.cameraFlight;
    const cameraProgress = remaining(lastCamera?.animation);
    const unit = { x: old.x, y: old.y, w: old.zoom, h: old.zoom };
    const start = lastCamera ? shifted(lastCamera, unit, cameraProgress) : unit;
    const firstCamera = { x: start.x, y: start.y, zoom: start.w };
    const moving = this.flights;
    const cameraOnly =
      !geometryChanged && ![...moving.values()].some((f) => remaining(f.animation));
    // Share the camera transform across cards during structural changes and zoom.
    const useCamera = cameraOnly || firstCamera.zoom === zoom;
    const panX = useCamera ? firstCamera.x - next.x : 0,
      panY = useCamera ? firstCamera.y - next.y : 0;
    const previous = new Map(old.tree.nodes.map((row) => [row.node.id, row]));
    const rows = new Map<string, { id: string; first: Box; last: Box }[]>();
    const entering: string[] = [];
    let branch = '';
    if (!cameraOnly)
      for (const row of tree.nodes) {
        if (row.depth < 2) branch = row.node.id;
        const oldRow = previous.get(row.node.id);
        if (!oldRow) {
          const at = box(row, next);
          if (crosses(at, at, width, height)) entering.push(row.node.id);
          continue;
        }
        const id = row.node.id,
          last = box(row, next),
          endpoint = box(oldRow, firstCamera);
        const flight = moving.get(id);
        const first = flight ? shifted(flight, endpoint, remaining(flight.animation)) : endpoint;
        if (!crosses(first, last, width, height)) continue;
        if (!rows.has(branch)) rows.set(branch, []);
        rows
          .get(branch)!
          .push({ id, first: { ...first, x: first.x - panX, y: first.y - panY }, last });
      }
    const controls = [...this.controls];
    this.reset();
    this.scene = next;
    const run = (el: Element | null, first: Box, last: Box) => {
      if (!el) return;
      const a = markFlight(el, flip(el, first, last, zoom));
      if (a) this.animations.add(a);
      return a;
    };
    if (useCamera) {
      const last = { x: next.x, y: next.y, w: zoom, h: zoom };
      const animation = run(port.querySelector('.mw-map-plane'), start, last);
      if (animation) this.cameraFlight = { first: start, last, animation };
      if (cameraOnly) return;
    }
    const nodes = new Map(
      Array.from(port.querySelectorAll<HTMLElement>('.mw-node[data-node-id]'), (el) => [
        el.dataset.nodeId!,
        el,
      ]),
    );
    for (const id of entering) {
      const el = nodes.get(id);
      if (el) fadeIn(el);
    }
    for (const [id, group] of rows) {
      // Typically all siblings except the anchored one travel the exact same distance.
      // Give that translation to their chapter layer. Its exceptions have only the
      // residual transform; both start on the same timeline tick and have the same easing.
      const vectors = new Map<string, { x: number; y: number; count: number }>();
      let common = { x: 0, y: 0, count: 0 };
      for (const { first, last } of group) {
        if (first.w !== last.w || first.h !== last.h) continue;
        const x = first.x - last.x,
          y = first.y - last.y,
          key = x + ',' + y;
        let v = vectors.get(key);
        if (!v) vectors.set(key, (v = { x, y, count: 0 }));
        if (++v.count > common.count) common = v;
      }
      const branch = nodes.get(id)?.parentElement;
      let dx = 0,
        dy = 0,
        parentFlight: Animation | undefined;
      if (branch && common.count > group.length / 2) {
        dx = common.x;
        dy = common.y;
        const last = group[0].last;
        parentFlight = run(branch, { ...last, x: last.x + dx, y: last.y + dy }, last) || undefined;
      }
      let reshaped = false;
      for (const r of group) {
        const local = { ...r.first, x: r.first.x - dx, y: r.first.y - dy };
        let animation = parentFlight;
        if (!same(local, r.last)) {
          reshaped = true;
          animation = run(nodes.get(r.id) ?? null, local, r.last) || parentFlight;
        }
        if (animation) this.flights.set(r.id, { ...r, animation });
      }
      const lines = branch?.querySelector('.mw-branch-lines');
      if (lines && reshaped) fadeIn(lines);
    }
    // A resized card changes its internal padding and button size relative to the
    // parent's inverse. Correct that local difference once, before the first paint.
    const buttons = controls
      .filter(([el]) => el.isConnected)
      .map(([el, first]) => {
        const r = el.getBoundingClientRect();
        return {
          el,
          first,
          painted: { x: r.x, y: r.y, w: r.width, h: r.height },
          units: { x: r.width / el.offsetWidth, y: r.height / el.offsetHeight },
        };
      });
    for (const { el, first, painted, units } of buttons) {
      const a = markFlight(el, flip(el, first, painted, units));
      if (a) this.animations.add(a);
    }
    // Inter-chapter connectors can change shape or even orientation. Reveal their final paths.
    if (
      tree.nodes.some((row) => {
        if (row.depth >= 2) return false;
        const p = previous.get(row.node.id);
        return !p || p.x !== row.x || p.y !== row.y || p.w !== row.w || p.h !== row.h;
      })
    ) {
      const trunks = port.querySelector('.mw-trunks');
      if (trunks) fadeIn(trunks);
    }
  }
}
function shifted(flight: Flight, endpoint: Box, left: number) {
  const pos = interpolate(flight.first, flight.last, left);
  return {
    x: endpoint.x + (pos.x - flight.last.x),
    y: endpoint.y + (pos.y - flight.last.y),
    w: pos.w,
    h: pos.h,
  };
}
