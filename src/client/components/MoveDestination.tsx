import React from 'react';
import type { WithEditor } from './toolbar.tsx';

export function MoveDestination({ editor: c, origin }: WithEditor & { origin: string }) {
  const preview = c.structurePreview;
  const mark = preview?.marks.get(origin);
  if (!preview || mark?.kind !== 'origin' || !mark.targetId) return null;
  const id = mark.targetId;
  const heading = preview.numbers.get(id);
  if (!heading) return null;
  const destination =
    heading.prefix.trim() ||
    (mark.parentId && preview.numbers.get(mark.parentId)?.title) ||
    heading.title;
  return (
    <button
      type="button"
      className="mw-move-destination"
      onClick={() => c.locateSelection(id, false, preview.root)}
    >
      {c.language.startsWith('zh') ? '已移至' + destination : 'Moved to ' + destination}
    </button>
  );
}
