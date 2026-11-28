import React, { useCallback, useSyncExternalStore } from 'react';
import type { SessionChatHost, SnapshotSource } from '../session-chat.ts';
import type { EditorController } from '../hooks/useEditor.ts';
import { chatCover } from '../session-chat.ts';
import { Icon } from './Icon.tsx';

const noop = () => {};
function useSource<T>(source?: SnapshotSource<T>) {
  return useSyncExternalStore(
    useCallback((fn) => source?.subscribe(fn) ?? noop, [source]),
    () => source?.getSnapshot(),
  );
}
function observeCover(fn: () => void) {
  window.addEventListener('resize', fn);
  document.addEventListener('fullscreenchange', fn);
  return () => {
    window.removeEventListener('resize', fn);
    document.removeEventListener('fullscreenchange', fn);
  };
}

export function useChatCover(c: EditorController) {
  return useSyncExternalStore(observeCover, () => chatCover(c.tabInfo, c.editorElement.current));
}

export function SessionChat({
  editor: c,
  host,
  onReturn,
  cover,
}: {
  editor: EditorController;
  host?: SessionChatHost;
  onReturn: () => Promise<void>;
  cover: ReturnType<typeof chatCover>;
}) {
  const pending = useSource(cover ? host?.pending : undefined);
  if (!cover || (host?.pending && !pending)) return null;
  const pendingLabel =
    pending?.kind === 'approval'
      ? 'chatApproval'
      : pending?.kind === 'question'
        ? 'chatQuestion'
        : pending?.kind === 'plan-review'
          ? 'chatPlan'
          : 'chatPending';
  return (
    <section
      className="mw-session-pending"
      role="status"
      aria-live="polite"
      data-view={c.view}
      aria-label={c.t(pending ? pendingLabel : 'chatSideBySide')}
    >
      <div className="mw-session-pending-row">
        {pending && (
          <span className="mw-session-pending-label">
            <Icon name="warning" />
            <strong>{c.t(pendingLabel)}</strong>
          </span>
        )}
        <button
          type="button"
          onClick={onReturn}
          className="mw-session-return"
          data-pending={!!pending}
        >
          {c.t(pending ? 'chatReturn' : 'chatSideBySide')}
        </button>
      </div>
    </section>
  );
}
