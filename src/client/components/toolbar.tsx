import React from 'react';
import { siblingBlock } from '../navigation.ts';
import { Icon } from './Icon.tsx';
import type { CopyKey } from '../../locales.ts';
import type { EditorController } from '../hooks/useEditor.ts';
export interface WithEditor {
  editor: EditorController;
}
export function TargetNames({ editor: c }: WithEditor) {
  return (
    <>
      <p className="mw-target-names" tabIndex={0}>
        {c.targetLine('selectionNames', c.targets.ids)}
      </p>
      {c.targets.bodyIds.length > c.targets.ids.length && (
        <p className="mw-target-names" tabIndex={0}>
          {c.targetLine('bodyScopeNames', c.targets.bodyIds)}
        </p>
      )}
    </>
  );
}
export function ActionButton({
  editor: c,
  label,
  action,
  disabled = false,
  queueable = false,
  autoFocus,
  title,
  icon,
  className,
}: WithEditor & {
  label: CopyKey;
  action: () => void | Promise<void>;
  disabled?: boolean;
  queueable?: boolean;
  autoFocus?: boolean;
  title?: string;
  icon?: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      autoFocus={autoFocus}
      className={className}
      title={title ?? c.t(label)}
      aria-label={c.t(label)}
      disabled={disabled || (c.busy && !queueable)}
      onClick={() =>
        void c.perform(async () => {
          await action();
        })
      }
    >
      {icon ?? c.t(label)}
    </button>
  );
}
export function EditToolbar({ editor: c }: WithEditor) {
  const disabled = !c.selected || c.locked;
  const block = siblingBlock(c.rows, c.targets.ids);
  return (
    <div className="mw-editbar">
      <ActionButton
        editor={c}
        label="addChild"
        action={() => c.add(true)}
        disabled={disabled || c.selected?.kind === 'preamble'}
      />
      <ActionButton
        editor={c}
        label="addSibling"
        action={() => c.add(false)}
        disabled={disabled || c.selected?.id === c.snapshot?.root.id}
      />
      <ActionButton
        editor={c}
        label="remove"
        action={c.remove}
        disabled={disabled || c.hasScopedItems || c.selection.includes(c.snapshot!.root.id)}
      />
      <ActionButton
        editor={c}
        label="up"
        action={() => c.moveSelected(-1)}
        disabled={disabled || !block || block.first === 0}
      />
      <ActionButton
        editor={c}
        label="down"
        action={() => c.moveSelected(1)}
        disabled={disabled || !block || block.last === block.parent.children.length - 1}
      />
      {c.targets.ids.length > 1 && !block && <small>{c.t('moveContiguous')}</small>}
      <select
        aria-label={c.t('parent')}
        value=""
        disabled={disabled || c.hasScopedItems || c.selection.includes(c.snapshot!.root.id)}
        onChange={(e) => {
          const parentId = e.currentTarget.value;
          void c.perform(() => c.moveTo(parentId));
        }}
      >
        <option value="" disabled>
          {c.t('parent')}…
        </option>
        {c.moveDestinations(c.selection).map((row) => (
          <option value={row.node.id} key={row.node.id}>
            {'·'.repeat(row.depth)} {row.node.title}
          </option>
        ))}
      </select>
    </div>
  );
}
