import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';
import type { WithEditor } from './toolbar.tsx';

export function FoldLevels({ editor: c }: WithEditor) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const levels = useMemo(() => {
    const examples = new Map<number, string>();
    for (const { node, depth } of c.rows) {
      if (depth > 0 && depth <= 3 && !examples.get(depth))
        examples.set(
          depth,
          node.kind === 'preamble' ? '' : (c.numbers.get(node.id)?.prefix.trim() ?? ''),
        );
    }
    return [...examples, [Infinity, ''] as const];
  }, [c.rows, c.numbers]);
  const disabled = c.busy || c.locked || !!c.recovery || !!c.newHeading;
  return (
    <div
      className="mw-fold-levels"
      ref={container}
      onBlur={(e) => {
        const group = e.currentTarget;
        if (e.relatedTarget && !group.contains(e.relatedTarget as Node)) {
          // Inserting a signed card focuses the composer and immediately restores the origin.
          queueMicrotask(() => {
            if (!group.contains(document.activeElement)) setOpen(false);
          });
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-label={c.t('foldLevels')}
        title={c.t('foldLevels')}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {c.t('levelsShort')} <Icon name="down" />
      </button>
      {open && (
        <div id={id} className="mw-level-options" role="group" aria-label={c.t('foldLevels')}>
          {levels.map(([level, example]) => {
            const label =
              level === Infinity
                ? c.t('expandAll')
                : level === 1
                  ? c.t('onlyLevelOne')
                  : c.t('expandToLevel').replace('{n}', String(level));
            return (
              <button
                type="button"
                key={level}
                aria-label={label}
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  trigger.current?.focus({ preventScroll: true });
                  void c.perform(() => c.navigation.fold({ level }));
                }}
              >
                {label}
                {example && <small aria-hidden="true">{example}</small>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
