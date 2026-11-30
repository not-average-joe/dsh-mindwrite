import React, { useId, useLayoutEffect, useRef } from 'react';
import { composing } from '../keyboard.ts';
import { Icon } from './Icon.tsx';
import type { WithEditor } from './toolbar.tsx';

export function RemoveManuscriptDialog({ editor: c }: WithEditor) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (c.removeDialogOpen) cancelRef.current?.focus({ preventScroll: true });
  }, [c.removeDialogOpen]);
  if (!c.removeDialogOpen || !c.snapshot) return null;
  const doc = c.snapshot;
  const pending = c.aiReviewCount;
  return (
    <div
      className="mw-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !c.busy) c.closeRemoveDialog();
      }}
    >
      <div
        ref={dialogRef}
        className="mw-remove-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="remove-manuscript-dialog"
        onKeyDown={(e) => {
          if (composing(e.nativeEvent)) return;
          e.stopPropagation();
          if (e.key === 'Escape') {
            e.preventDefault();
            if (!c.busy) c.closeRemoveDialog();
            return;
          }
          if (e.key === 'Tab') {
            const buttons = [
              ...(dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ??
                []),
            ];
            if (!buttons.length) return;
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last.focus({ preventScroll: true });
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first.focus({ preventScroll: true });
            }
          }
        }}
      >
        <div className="mw-remove-header">
          <span className="mw-remove-title-icon">
            <Icon name="trash" />
          </span>
          <h3 id={titleId}>{c.t('removeDialogTitle')}</h3>
          <button
            type="button"
            className="mw-remove-close"
            aria-label={c.t('close')}
            disabled={c.busy}
            onClick={c.closeRemoveDialog}
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="mw-target-box">
          <span className="mw-target-box-icon">
            <Icon name="note" />
          </span>
          <div className="mw-target-box-info">
            <strong>{doc.path}</strong>
            <small>
              {doc.sourceFile
                ? c.t('removeSourceKept').replace('{name}', doc.sourceFile.path)
                : c.t('removeStandaloneNote')}
            </small>
          </div>
        </div>
        {pending > 0 && (
          <div className="mw-pending-callout" role="note" data-testid="remove-pending-callout">
            <Icon name="warning" />
            <div>
              <strong>{c.t('removePendingTitle').replace('{n}', String(pending))}</strong>
              <span>{c.t('removePendingBody')}</span>
            </div>
          </div>
        )}
        <ul className="mw-impact-list">
          <li>
            <span className="mw-impact-dot">
              <Icon name="trash" />
            </span>
            <span>{c.t('removeTrashNote')}</span>
          </li>
          <li>
            <span className="mw-impact-dot" data-safe="true">
              <Icon name="shield" />
            </span>
            <span>{c.t('removeOriginalNote')}</span>
          </li>
          <li>
            <span className="mw-impact-dot">
              <Icon name="logout" />
            </span>
            <span>{c.t('removeUnbindNote')}</span>
          </li>
        </ul>
        <div className="mw-remove-footer">
          <button
            type="button"
            ref={cancelRef}
            autoFocus
            data-modal-autofocus=""
            disabled={c.busy}
            onClick={c.closeRemoveDialog}
          >
            {c.t('cancel')}
          </button>
          <button
            type="button"
            className="mw-danger-btn"
            disabled={c.busy}
            onClick={() => void c.perform(c.removeDocument)}
          >
            {c.t('moveToTrash')}
          </button>
        </div>
      </div>
    </div>
  );
}
