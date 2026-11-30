import React, { useEffect, useState } from 'react';
import { ActionButton, type WithEditor } from './toolbar.tsx';
import { Notice, NoticeRegion } from './Notice.tsx';
import { NamedResult } from './NamedResult.tsx';

type Props = WithEditor & { revealSession?: () => Promise<void> };

function ResultNotice({ editor: c, revealSession }: Props) {
  const f = c.feedback;
  if (!f) return null;
  const undo = (token: string) => (
    <ActionButton
      editor={c}
      label="undo"
      title={c.t('undoLater')}
      disabled={c.locked}
      action={() => c.history(false, false, token)}
    />
  );
  const shared = { onDismiss: c.dismissFeedback };
  switch (f.type) {
    case 'status':
      return (
        <Notice
          {...shared}
          kind="status"
          icon={f.icon}
          tone={
            f.icon === 'lock' || f.icon === 'warning'
              ? 'warn'
              : f.icon === 'copy'
                ? 'success'
                : 'neutral'
          }
          duration={f.icon === 'copy' ? 3600 : f.icon === 'import' ? 4200 : 4000}
          actions={
            revealSession &&
            f.message === c.t('quotedInChat') && (
              <ActionButton editor={c} label="chatReturn" action={revealSession} />
            )
          }
        >
          <span title={f.message}>{f.message}</span>
        </Notice>
      );
    case 'moved':
      return (
        <Notice {...shared} kind="undoable" icon="reorder" actions={undo(f.token)}>
          <NamedResult template={c.t('dropMoved')} name={f.title} />
        </Notice>
      );
    case 'renumbered':
      return (
        <Notice {...shared} kind="undoable" icon="reorder" actions={undo(f.token)}>
          {c.t('originalRenumberDone')}
        </Notice>
      );
    case 'deleted': {
      const count = c.t('deletedCount').replace('{n}', String(f.nodeCount));
      const withPending = c
        .t('deletedWithPending')
        .replace('{n}', String(f.nodeCount))
        .replace('{pending}', String(f.pendingCount));
      return (
        <Notice {...shared} kind="undoable" icon="trash" actions={undo(f.token)}>
          {count}
          {!!f.pendingCount && <small>{withPending.slice(count.length)}</small>}
        </Notice>
      );
    }
    case 'closed':
      return (
        <Notice
          {...shared}
          kind="undoable"
          icon="check"
          tone="success"
          actions={
            <ActionButton
              editor={c}
              label="reopenManuscript"
              action={() => c.selectDocument(f.path)}
            />
          }
        >
          <strong>{c.t('manuscriptClosed')}</strong>
          <small>{c.t('manuscriptClosedDetail').replace('{title}', f.title)}</small>
        </Notice>
      );
    case 'removed':
      return (
        <Notice {...shared} kind="status" icon="check" tone="success">
          <strong>{c.t('manuscriptRemoved')}</strong>
          <small>{f.trashPath}</small>
        </Notice>
      );
    case 'removed-elsewhere':
      return (
        <Notice {...shared} kind="status" icon="warning" tone="warn" duration={5000}>
          <strong>{c.t('manuscriptRemovedElsewhere')}</strong>
          <small>{c.t('manuscriptRemovedElsewhereDetail').replace('{title}', f.title)}</small>
        </Notice>
      );
    case 'bulk-review':
      return (
        <Notice
          {...shared}
          kind={f.canUndo && c.canUndoReview ? 'undoable' : 'status'}
          icon={f.tone === 'warn' ? 'warning' : 'check'}
          tone={f.tone ?? 'success'}
          actions={
            f.canUndo &&
            c.canUndoReview && (
              <ActionButton
                editor={c}
                label="undoReview"
                title={c.t('undoLater')}
                disabled={!c.canUndoReview}
                action={c.undoReview}
              />
            )
          }
        >
          <span title={f.message}>{f.message}</span>
        </Notice>
      );
    case 'review': {
      const s = c.reviewSummary;
      if (!s || s.structure || c.aiReviewCount || c.locked) return null;
      return (
        <Notice
          {...shared}
          kind="undoable"
          icon={s.adopted ? 'check' : 'close'}
          tone={s.adopted ? 'success' : 'neutral'}
          actions={
            s.historyIds.length > 0 && (
              <ActionButton
                editor={c}
                label="undoReview"
                title={c.t('undoLater')}
                disabled={!c.canUndoReview}
                action={c.undoReview}
              />
            )
          }
        >
          <strong>{c.t('reviewDone')}</strong>
          <small>
            <span aria-hidden="true">· </span>
            {c
              .t('summaryCounts')
              .replace('{a}', String(s.adopted))
              .replace('{d}', String(s.discarded))}
            {s.edited > 0 && ' · ' + c.t('summaryEdited').replace('{n}', String(s.edited))}
          </small>
        </Notice>
      );
    }
    case 'paste': {
      const p = c.pasteFeedback;
      if (p?.stage === 'keyboard')
        return (
          <Notice {...shared} kind="status" icon="paste">
            {c.t('pasteShortcut')}
          </Notice>
        );
      if (p?.stage !== 'done') return null;
      const { receipt, at } = p;
      const key =
        receipt.kind === 'sections'
          ? 'pasteSections'
          : at.after === undefined
            ? 'pasteAppended'
            : at.after === 0
              ? 'pasteAtStart'
              : 'pasteAfter';
      const template = c
        .t(key)
        .replace('{n}', String(receipt.count))
        .replace('{p}', String(at.after))
        .replace('{title}', '{name}');
      const conflict = c.review.items.some((item) => item.entry.id === at.id && item.reason);
      return (
        <Notice
          {...shared}
          kind="undoable"
          icon="paste"
          duration={conflict ? 6000 : 5000}
          actions={
            <>
              {undo(p.token)}
              {!at.preamble && (
                <ActionButton
                  editor={c}
                  label={receipt.kind === 'body' ? 'pasteAsSection' : 'pasteAsBody'}
                  action={c.switchPaste}
                />
              )}
            </>
          }
        >
          <NamedResult template={template} name={at.name} />
          {!!receipt.introCount && (
            <small>{c.t('pasteIntro').replace('{n}', String(receipt.introCount))}</small>
          )}
          {conflict && <small>{c.t('pasteConflict')}</small>}
        </Notice>
      );
    }
  }
}

// Acknowledging a server alert only hides that incident. A new ID, changed
// content or a recovery followed by another failure opens the notice again.
function useAcknowledgment(key?: string) {
  const [ack, setAck] = useState<string>();
  useEffect(() => setAck(undefined), [key]);
  return { visible: !!key && key !== ack, dismiss: () => setAck(key) };
}

function ErrorNotice({ editor: c }: WithEditor) {
  const alert = c.integrityAlert;
  const integrity = useAcknowledgment(
    (alert && JSON.stringify([alert.id, alert.kind, alert.message])) || undefined,
  );
  const queue = useAcknowledgment(c.queueNotice?.message);
  const closeLabel = c.t('close');
  const details = (text: string) =>
    text && (
      <details>
        <summary>{c.t('technicalDetails')}</summary>
        <pre>{text}</pre>
      </details>
    );
  if (alert && integrity.visible)
    return (
      <Notice
        kind="error"
        tone={alert.kind === 'failed' ? 'error' : 'warn'}
        closeLabel={closeLabel}
        onDismiss={alert.kind === 'failed' ? undefined : integrity.dismiss}
        actions={
          alert.kind === 'staging' && (
            <>
              <ActionButton editor={c} label="retryStaging" action={c.retryStaging} />
              <ActionButton editor={c} label="cancel" action={c.cancelAi} />
            </>
          )
        }
      >
        {alert.message}
        {alert.kind === 'staging' && c.error && <small>{c.error}</small>}
      </Notice>
    );
  if (c.error && !(c.drawer === 'conflicts' && c.conflicts.length))
    return (
      <Notice
        kind="error"
        closeLabel={closeLabel}
        onDismiss={() => c.setError('')}
        detail={details(c.errorDetails)}
        actions={
          c.hasDraft && (
            <>
              <ActionButton editor={c} label="retryDraft" action={c.retryDraft} />
              <ActionButton editor={c} label="discardDraft" action={c.discardDraft} />
            </>
          )
        }
      >
        {c.error}
        {c.hasDraft && <small>{c.t('savingHint')}</small>}
      </Notice>
    );
  if (c.localError)
    return (
      <Notice kind="error" closeLabel={closeLabel} onDismiss={() => c.setLocalError('')}>
        {c.localError}
      </Notice>
    );
  if (c.pollHealth.message && !c.pollHealth.dismissed)
    return (
      <Notice
        kind="error"
        tone="warn"
        closeLabel={closeLabel}
        onDismiss={c.dismissPollError}
        detail={details(c.pollHealth.message)}
      >
        {c.t('pollRetrying')}
      </Notice>
    );
  if (c.queueNotice && queue.visible)
    return (
      <Notice
        kind="error"
        tone={c.queueNotice.warning ? 'warn' : 'error'}
        closeLabel={closeLabel}
        onDismiss={queue.dismiss}
      >
        {c.queueNotice.message}
      </Notice>
    );
  return null;
}

export function EditorNotices({ editor, revealSession }: Props) {
  return (
    <NoticeRegion
      hasDock={!!editor.snapshot && !editor.startOverlay}
      outline={editor.navigation.view === 'outline' && !editor.startOverlay}
    >
      <ResultNotice key={editor.feedback?.id} editor={editor} revealSession={revealSession} />
      <ErrorNotice editor={editor} />
    </NoticeRegion>
  );
}
