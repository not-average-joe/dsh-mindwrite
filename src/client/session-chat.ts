import type { SidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client';

export interface SnapshotSource<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

/** DSH still measures the covered chat and its session list on every stream event.
 * Leave both mounted, preserving the native draft, subscriptions and reading position. */
export function suspendCoveredColumns(editor: HTMLElement) {
  const columns: Element[] = [];
  const reading = new Map<Element, number>();
  for (
    let branch: Element | null = editor;
    branch?.parentElement && branch !== editor.ownerDocument.body;
    branch = branch.parentElement
  ) {
    for (const sibling of branch.parentElement.children) {
      if (sibling === branch) continue;
      const ports = sibling.querySelectorAll(
        '[data-conversation-scroll],[data-sidebar-scrollport]',
      );
      if (!ports.length) continue;
      for (const port of ports) {
        if (
          port.hasAttribute('data-sidebar-scrollport') ||
          !port.querySelector('[data-chat-following-tail]')
        )
          reading.set(port, port.scrollTop);
      }
      columns.push(sibling);
    }
  }
  for (const column of columns) column.setAttribute('data-mw-fullscreen-background', '');
  return () => {
    for (const column of columns) column.removeAttribute('data-mw-fullscreen-background');
    for (const [port, top] of reading) if (port.isConnected) port.scrollTop = top;
  };
}

export interface SessionChatHost {
  pending?: SnapshotSource<{ kind: string } | undefined>;
  reveal(editor: HTMLElement, info: SidebarRightTabInfo): Promise<void | false>;
}

export function chatCover(info: SidebarRightTabInfo, editor: HTMLElement | null) {
  if (info.tab.visible === false) return;
  const fullscreen = document.fullscreenElement;
  if (fullscreen) {
    if (fullscreen === editor || editor?.contains?.(fullscreen)) return 'dom';
    if (editor && !fullscreen.contains(editor)) return;
  }
  if (editor?.closest?.('[data-global-panel="true"]')) return 'main';
  if (
    info.tab.visible &&
    info.sidebar?.expanded &&
    !info.panel?.isFloating &&
    (info.sidebar.fullscreen || window.innerWidth < 768)
  )
    return 'dock';
}
