import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { SidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type { SessionChatHost, SnapshotSource } from './session-chat.ts';

/** Resolve optional rc.3 faces without making them load prerequisites for the writing plugin. */
type ChatContext = Pick<Context, 'get' | 'sidebarRight'>;

export function bindSessionChat(ctx: ChatContext, id: string): SessionChatHost {
  const sessionId = id as SessionId;
  const sidebar = ctx.sidebarRight;
  const workspace = ctx.get('uiWorkspace');
  // The rc.3 distribution exposes the native card on sessionStatus. The newer
  // standalone source publishes the very same interaction keyed by SessionId.
  const ui = ctx.get('uiSession');
  const direct =
    ui && 'pendingInteractions' in ui
      ? (ui.pendingInteractions as SnapshotSource<ReadonlyMap<SessionId, { kind: string }>>)
      : undefined;
  const status = ui?.sessionStatus;
  const pending = direct
    ? {
        subscribe: (fn: () => void) => direct.subscribe(fn),
        getSnapshot: () => direct.getSnapshot().get(sessionId),
      }
    : status
      ? {
          subscribe: (fn: () => void) => status.subscribe(fn),
          getSnapshot: () => status.getSnapshot().get(sessionId)?.pendingInteraction,
        }
      : undefined;
  return {
    pending,
    async reveal(editor: HTMLElement, info: SidebarRightTabInfo) {
      const dockedCover =
        info.sidebar?.expanded &&
        !info.panel?.isFloating &&
        (info.sidebar.fullscreen || window.innerWidth < 768);
      if (!editor.isConnected || info.tab.signal?.aborted) return;
      const mounted = sidebar.mounted.getSnapshot() === sessionId;
      if (!workspace?.openSession || (!mounted && !editor.closest('[data-global-panel="true"]')))
        return false;
      const target = sidebar.focusedTarget?.(editor);
      // Keep the return action and its error visible until the host accepts the navigation.
      const opened: unknown = await workspace.openSession(sessionId);
      if (opened === false) return false;
      if (document.fullscreenElement && editor.contains(document.fullscreenElement))
        await document.exitFullscreen();
      if (!editor.isConnected || info.tab.signal?.aborted) return;
      if (mounted && sidebar.mounted.getSnapshot() === sessionId) {
        if (info.panel?.isFloating) {
          sidebar.dock(info.panel.id);
          if ((info.sidebar.fullscreen || window.innerWidth < 768) && sidebar.isExpanded())
            sidebar.toggleExpanded();
        } else if (dockedCover) {
          if (
            target?.sessionId === sessionId &&
            target.tabId === info.tab.id &&
            sidebar.toggleFullscreen
          )
            sidebar.toggleFullscreen(target);
          else sidebar.hide?.(info.tab.id);
        }
      }
    },
  };
}
