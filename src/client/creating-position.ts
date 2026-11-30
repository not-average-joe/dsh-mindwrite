import { styleTokens as ui } from '../style-tokens.ts';
import type { Box } from './motion.ts';

/** Keep the child column when it is readable. In a narrow viewport attach a
 * compact overlay to the parent's lower edge, inside the gap to the next card. */
export function visibleCreationPosition(parent: Box, rows: Box[], natural: Box, view: Box): Box {
  const right = view.x + view.w,
    bottom = view.y + view.h;
  if (
    view.w <= 0 ||
    view.h <= 0 ||
    parent.x >= right ||
    parent.x + parent.w <= view.x ||
    parent.y >= bottom ||
    parent.y + parent.h <= view.y ||
    (natural.x >= view.x &&
      natural.x + natural.w <= right &&
      natural.y >= view.y &&
      natural.y + natural.h <= bottom)
  )
    return natural;
  const w = Math.min(natural.w, parent.w, view.w);
  const x = Math.max(view.x, Math.min(right - w, parent.x + parent.w - w));
  const edge = parent.y + parent.h;
  const nextTop = rows.reduce(
    (limit, row) =>
      row !== parent && row.x < x + w && row.x + row.w > x && row.y >= edge
        ? Math.min(limit, row.y)
        : limit,
    bottom,
  );
  const gap = ui.space.small;
  const h = Math.min(
    ui.size.rowWide,
    Math.max(ui.type.aux.line + 2 * gap, nextTop - edge - 2 * gap),
  );
  // In a fully packed column the overlay can cover the bottom edge of its own
  // parent. It must never travel above another chapter or cross the root trunk.
  const y = Math.max(parent.y, view.y, Math.min(edge + gap, nextTop - h - gap));
  return { x, y, w, h };
}
