import type { EditorProps, State } from './types.ts';

export type ManuscriptTabId = ReturnType<EditorProps['useTabInfo']>['tab']['id'];
type Manuscript = { id: string; path: string; title: string; pending: number };
type Discovery = { count: number; title: string };
type VisibleTab = { id: ManuscriptTabId; path?: string; showFiles: () => void };

/** Navigation metadata only. Manuscript bodies and chat references stay with their owners. */
export function sessionManuscripts(notify: () => void) {
  const manuscripts = new Map<string, Manuscript>();
  const discoveries = new Map<string, Discovery>();
  const visibleTabs = new Map<string, Set<VisibleTab>>();
  const dismissed = new Set<string>();
  const fileRequests = new Set<string>();
  const commandMenus = new Map<string, AbortSignal>();

  function visibleTab(session: string) {
    const tabs = visibleTabs.get(session);
    const path = manuscripts.get(session)?.path;
    if (tabs) return [...tabs].find((tab) => tab.path === path) ?? [...tabs].at(-1);
  }
  return {
    document: (session: string) => manuscripts.get(session),
    discovery: (session: string) => discoveries.get(session),
    visible: (session: string) => !!visibleTab(session),
    visibleTabId: (session: string) => visibleTab(session)?.id,
    dismissed: (session: string) => dismissed.has(session),
    dismiss(session: string) {
      dismissed.add(session);
      notify();
    },
    showDock(session: string) {
      if (dismissed.delete(session)) notify();
    },
    updateSession(session: string, { snapshot, files, suggestions }: State) {
      const previous = manuscripts.get(session);
      // An omitted snapshot is the host's unchanged-token response. Null unbinds the document.
      const next = snapshot
        ? { id: snapshot.id, path: snapshot.path, title: snapshot.root.title, pending: 0 }
        : snapshot === null
          ? undefined
          : previous;
      const pending =
        suggestions?.reduce((n, b) => n + b.entries.length, 0) ??
        (next?.id === previous?.id && next?.path === previous?.path ? previous?.pending : 0) ??
        0;
      const discovery = discoveries.get(session);
      const count = next ? 0 : files.length;
      const title = count ? files[0].title : '';
      let changed = false;
      if (next?.id !== previous?.id || next?.path !== previous?.path) dismissed.delete(session);
      if (
        next &&
        (next.id !== previous?.id ||
          next.path !== previous.path ||
          next.title !== previous.title ||
          pending !== previous.pending)
      ) {
        manuscripts.set(session, { ...next, pending });
        changed = true;
      } else if (!next && manuscripts.delete(session)) changed = true;
      if (count && (count !== discovery?.count || title !== discovery?.title)) {
        discoveries.set(session, { count, title });
        changed = true;
      } else if (!count && discoveries.delete(session)) changed = true;
      if (changed) notify();
    },
    mountVisible(session: string, tab: VisibleTab) {
      const tabs = visibleTabs.get(session) ?? new Set<VisibleTab>();
      visibleTabs.set(session, tabs);
      tabs.add(tab);
      if (fileRequests.delete(session)) tab.showFiles();
      notify();
      return () => {
        tabs.delete(tab);
        if (!tabs.size) visibleTabs.delete(session);
        notify();
      };
    },
    commandOpen: (session: string) => commandMenus.has(session),
    onCommandOpen(session: string, signal: AbortSignal) {
      if (signal.aborted) return;
      commandMenus.set(session, signal);
      signal.addEventListener(
        'abort',
        () => {
          if (commandMenus.get(session) === signal) {
            commandMenus.delete(session);
            notify();
          }
        },
        { once: true },
      );
      notify();
    },
    clearPendingMenus() {
      fileRequests.clear();
      if (commandMenus.size) {
        commandMenus.clear();
        notify();
      }
    },
    requestFiles(session: string) {
      const tab = visibleTab(session);
      if (tab) tab.showFiles();
      else fileRequests.add(session);
    },
  };
}
