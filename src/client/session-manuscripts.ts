import { documentKey, type EditorProps, type Request, type Snapshot, type State } from './types.ts';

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
  const lockedSessions = new Set<string>();
  const revisions = new Map<string, number>();
  const fileRequests = new Set<string>();
  const commandMenus = new Map<string, AbortSignal>();

  const bump = (session: string) => {
    revisions.set(session, (revisions.get(session) ?? 0) + 1);
  };

  function visibleTab(session: string) {
    const tabs = visibleTabs.get(session);
    const path = manuscripts.get(session)?.path;
    if (tabs) return [...tabs].find((tab) => tab.path === path) ?? [...tabs].at(-1);
  }
  return {
    document: (session: string) => manuscripts.get(session),
    discovery: (session: string) => discoveries.get(session),
    locked: (session: string) => lockedSessions.has(session),
    revision: (session: string) => revisions.get(session) ?? 0,
    visible: (session: string) => !!visibleTab(session),
    visibleTabId: (session: string) => visibleTab(session)?.id,
    dismissed: (session: string) => dismissed.has(session),
    dismiss(session: string) {
      bump(session);
      dismissed.add(session);
      notify();
    },
    showDock(session: string) {
      bump(session);
      if (dismissed.delete(session)) notify();
    },
    updateSession(session: string, { snapshot, files, suggestions, locked, removedPath }: State) {
      bump(session);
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
      const wasLocked = lockedSessions.has(session);
      const isLocked = !!next && locked;
      if (isLocked !== wasLocked) {
        if (isLocked) lockedSessions.add(session);
        else lockedSessions.delete(session);
        changed = true;
      }
      if (next && (next.id !== previous?.id || next.path !== previous?.path)) {
        if (dismissed.delete(session)) changed = true;
      } else if (removedPath && !dismissed.has(session)) {
        dismissed.add(session);
        changed = true;
      }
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

/** Poll session manuscript state for the background host watcher while discarding
 *  in-flight responses invalidated by a concurrent close, remove, or file switch. */
export function createSessionStatePoller(options: {
  sessions: Pick<ReturnType<typeof sessionManuscripts>, 'document' | 'revision' | 'updateSession'>;
  seen: Map<string, string>;
  request: Request;
  getMountedSession: () => string | undefined;
  onSwitchedDocument?: (sessionId: string, snapshot: Snapshot) => void;
}) {
  const { sessions, seen, request, getMountedSession, onSwitchedDocument } = options;
  const versions = new Map<
    string,
    { known: string; knownPath: string; knownSuggestions?: string }
  >();
  const syncedRevisions = new Map<string, number>();

  return {
    versions,
    async pollOnce(isAlive: () => boolean = () => true) {
      const sessionId = getMountedSession();
      if (!sessionId) return;
      const revAtStart = sessions.revision(sessionId);
      if ((syncedRevisions.get(sessionId) ?? 0) !== revAtStart) {
        const doc = sessions.document(sessionId);
        if (!doc) {
          versions.delete(sessionId);
          seen.set(sessionId, '');
        } else {
          const docKey = documentKey(doc);
          if (versions.get(sessionId)?.knownPath !== doc.path) {
            versions.delete(sessionId);
          }
          seen.set(sessionId, docKey);
        }
        syncedRevisions.set(sessionId, revAtStart);
      }
      const atStart = seen.get(sessionId);
      const previous = versions.get(sessionId);
      const state = await request<State>('state', { sessionId, ...previous });
      if (!isAlive()) return;
      if (
        getMountedSession() !== sessionId ||
        seen.get(sessionId) !== atStart ||
        sessions.revision(sessionId) !== revAtStart
      ) {
        if (!sessions.document(sessionId)) {
          versions.delete(sessionId);
          seen.set(sessionId, '');
        }
        return;
      }
      sessions.updateSession(sessionId, state);
      syncedRevisions.set(sessionId, sessions.revision(sessionId));
      const snap = state.snapshot;
      if (snap === null) {
        versions.delete(sessionId);
        seen.set(sessionId, '');
      } else if (snap) {
        versions.set(sessionId, {
          known: snap.token,
          knownPath: snap.path,
          knownSuggestions: state.suggestionToken,
        });
        const key = documentKey(snap);
        if (seen.has(sessionId) && seen.get(sessionId) !== key) {
          onSwitchedDocument?.(sessionId, snap);
        }
        seen.set(sessionId, key);
      } else if (previous && state.suggestionToken) {
        previous.knownSuggestions = state.suggestionToken;
      }
    },
  };
}
