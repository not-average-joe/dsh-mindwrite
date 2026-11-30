import type { DraftSnapshot, InputZone } from '@deepseek-ai/dsh-client-ui-conversation/client';
import React from 'react';
import { QuotePreview } from '@deepseek-ai/dsh-client-ui-primitives';
import { sentQuoteRule } from './quotes.ts';
import type { UserTextNodeProps } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { Context } from '@deepseek-ai/cordis';
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import { zh, en } from './locales.ts';
import { bindComposerBlock, bindSessionChat } from './client/session-chat-host.ts';
import { createWritingBridge, ConversationActions } from './client/components/WritingActions.tsx';
import { Editor } from './client/Editor.tsx';
import { documentKey, type Request, type State } from './client/types.ts';
import type { ProjectedCards } from './client/quote-draft.ts';
import css from './style.css';
import {
  registerPortals,
  portalGuide,
  type PortalActions,
  type PortalState,
} from './client/portals.tsx';
import { createFileSwitch, registerFileActions } from './client/file-actions.tsx';
import { registerIntegrityNotice } from './client/integrity-notice.tsx';

export const inject = [
  'slots',
  'locale',
  'sidebarRightTabs',
  'sidebarRight',
  'connection',
  'uiConversation',
  'sessions',
  'conversation',
];
export function apply(ctx: Context & { connection: ConnectionHandle }) {
  const projectedCards: ProjectedCards = new Map();
  const writingBridge = createWritingBridge();
  function appendInstruction(id: string, prompt: string) {
    const sessionId = id as SessionId;
    const binding = ctx.sessions.binding(sessionId);
    const input = ctx.sessions.scope(sessionId)?.get('conversation')?.input;
    if (!binding || !input || ctx.sidebarRight.mounted.getSnapshot() !== id) return false;
    return (
      input.requestDraftInitialization?.(binding, { prompt, whenDraftExists: 'append' }) ===
      'applied'
    );
  }
  registerIntegrityNotice(ctx);
  ctx.effect(() => ctx.uiConversation.userText.register(sentQuoteRule));
  ctx.effect(() =>
    ctx.slots.inject('conversation.user.text.node', () =>
      ctx.slots.register(
        { name: 'conversation.user.text.node', key: 'mindwrite-quote' },
        ({ node }: UserTextNodeProps<'mindwrite-quote'>) =>
          node.data.review ? (
            <span data-mw-review-quote>
              <QuotePreview text={node.data.text} />
            </span>
          ) : (
            <QuotePreview text={node.data.text} />
          ),
      ),
    ),
  );
  const id = 'dsh-mindwrite';
  const title = () => (ctx.locale.getSnapshot().active.startsWith('zh') ? zh.title : en.title);
  ctx.effect(() => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    return () => style.remove();
  });
  ctx.effect(() =>
    ctx.sidebarRightTabs.register({
      id,
      kind: 'mindwrite',
      patterns: ['*.导图.json', '*.mindwrite.json'],
      title,
      keepMounted: true,
      guide: [
        {
          id: 'mindwrite',
          ...portalGuide,
          title,
          description: () =>
            ctx.locale.getSnapshot().active.startsWith('zh') ? zh.guide : en.guide,
        },
      ],
    }),
  );
  const request: Request = async <T,>(endpoint: string, payload: object): Promise<T> => {
    const result = await ctx.connection.rpc.call('/api', `mindwrite/${endpoint}`, payload);
    if (!result.ok)
      throw Object.assign(new Error(result.error.message), {
        code: result.error.code,
        details: result.error.details,
      });
    return result.value as T;
  };
  const fileSwitch = createFileSwitch();
  const seen = new Map<string, string>();
  const openFile = registerFileActions(ctx, request, fileSwitch, (sid, next) => {
    seen.set(sid, documentKey(next));
    writingBridge.updateSession(sid, { files: [], snapshot: next, locked: false });
    writingBridge.showDock(sid);
  });
  const mounted = ctx.sidebarRight.mounted;
  ctx.effect(() =>
    mounted.subscribe(() => {
      fileSwitch.clearPending();
      writingBridge.clearPendingMenus();
    }),
  );
  const language = {
    subscribe: (fn: () => void) => ctx.locale.subscribe(fn),
    get: () => ctx.locale.getSnapshot().active,
  };
  const portalStates = new Map<string, PortalState>();
  const portals: PortalActions = {
    subscribe: writingBridge.subscribe,
    onCommandOpen: writingBridge.onCommandOpen,
    get(sid) {
      const doc = writingBridge.document(sid);
      const visible = writingBridge.visible(sid);
      const cached = portalStates.get(sid);
      if (
        cached &&
        cached.title === doc?.title &&
        cached.path === doc?.path &&
        cached.pending === (doc?.pending ?? 0) &&
        cached.visible === visible
      )
        return cached;
      const state = { title: doc?.title, path: doc?.path, pending: doc?.pending ?? 0, visible };
      portalStates.set(sid, state);
      return state;
    },
    async list(sessionId) {
      return (await request<State>('state', { sessionId })).files;
    },
    canImportFromTree() {
      return !!ctx.sidebarRightTabs.get('files') && !!ctx.get('contextMenus');
    },
    open(sid, intent) {
      if (mounted.getSnapshot() !== sid) return;
      writingBridge.showDock(sid);
      if (intent && 'path' in intent) return openFile(sid, intent.path);
      if (intent?.action === 'import') {
        if (!portals.canImportFromTree()) return;
        ctx.sidebarRight.openTab('files');
        ctx
          .get('contextMenus')
          ?.notify(
            language.get().startsWith('zh')
              ? '右键 Word 或 Markdown 文件，选择「导入到导图写作」。'
              : 'Right-click a Word or Markdown file and choose Import into Mind Writing.',
          );
        return;
      }
      ctx.sidebarRight.openTab('mindwrite');
      if (intent?.action === 'new') fileSwitch.newDocument(sid, ctx.sidebarRight.active()?.id);
    },
    toggle(sid) {
      if (mounted.getSnapshot() !== sid) return;
      const tabId = writingBridge.visibleTabId(sid);
      if (tabId) ctx.sidebarRight.hide(tabId);
      else portals.open(sid);
    },
  };
  registerPortals(ctx, portals);
  // rc.3 reports right-panel presentation to the root layout store, even when
  // the active tab belongs to another plugin and no editor is visible.
  const subscribeLayout = (listener: () => void) =>
    ctx.get('layout')?.panelInfo?.subscribe(listener) ?? writingBridge.subscribe(listener);
  function Dock({ sessionId, input }: InputZone & { sessionId: SessionId }) {
    const locale = React.useSyncExternalStore(language.subscribe, language.get);
    const expanded = React.useSyncExternalStore(subscribeLayout, () =>
      ctx.sidebarRight.isExpanded(),
    );
    return (
      <ConversationActions
        bridge={writingBridge}
        sessionId={sessionId}
        language={locale}
        open={() => portals.open(sessionId)}
        expanded={expanded}
        commandActive={
          !!input && (/^\/\S*$/.test(input.draft) || input.claim?.name === 'mindwrite')
        }
      />
    );
  }
  ctx.effect(() =>
    ctx.slots.inject('conversation.input.dock', () =>
      ctx.slots.register(
        { name: 'conversation.input.dock', id: 'mindwrite-dock', order: 15 },
        Dock,
      ),
    ),
  );
  const sessionInput = (id: string) => {
    const scope = ctx.sessions.scope(id as SessionId);
    return scope?.get('conversation')?.input.for(scope);
  };
  const readComposer = (id: string) => {
    const input = sessionInput(id);
    // rc.3 exposes the semantic snapshot on the retained facade.
    if (!input || !('draftSnapshot' in input)) return;
    const snapshot = input.draftSnapshot as DraftSnapshot | undefined;
    if (snapshot && Array.isArray(snapshot.references))
      return { state: input.state.getSnapshot(), document: snapshot };
  };
  ctx.effect(() =>
    ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register(
        {
          name: 'sidebar.right.pane.tab',
          key: id,
          inject: () => ({
            request,
            bindComposerBlock: (id: string, removed: string) => bindComposerBlock(ctx, id, removed),
            bindSessionChat: (sessionId: string) => bindSessionChat(ctx, sessionId),
            readInput: (sessionId: string) => sessionInput(sessionId)?.state.getSnapshot(),
            readComposer,
            observeRunning(id: string, notify: (running: boolean) => void) {
              const status = ctx.get('uiSession')?.sessionStatus;
              if (!status) return;
              const emit = () =>
                notify(status.getSnapshot().get(id as SessionId)?.running === true);
              const off = status.subscribe(emit);
              emit();
              return off;
            },
            writingBridge,
            fileSwitch,
            appendInstruction,
            projectedCards,
            observeComposer: (
              id: string,
              notify: (draft?: ReturnType<typeof readComposer>) => void,
            ) => {
              const mounted = ctx.sidebarRight.mounted;
              const emit = () =>
                notify(mounted.getSnapshot() === id ? readComposer(id) : undefined);
              const offInput = sessionInput(id)?.state.subscribe(emit);
              const offSession = mounted.subscribe(emit);
              return () => {
                offInput?.();
                offSession();
              };
            },
            initialLanguage: ctx.locale.getSnapshot().active,
            languageSource: language,
          }),
        },
        Editor,
      ),
    ),
  );
  ctx.effect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const versions = new Map<
      string,
      { known: string; knownPath: string; knownSuggestions?: string }
    >();
    async function watch() {
      const sessionId = mounted.getSnapshot();
      if (sessionId) {
        try {
          const atStart = seen.get(sessionId);
          const previous = versions.get(sessionId);
          const state = await request<State>('state', { sessionId, ...previous });
          if (!alive) return;
          if (mounted.getSnapshot() === sessionId && seen.get(sessionId) === atStart) {
            writingBridge.updateSession(sessionId, state);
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
              // A restored session keeps its saved sidebar layout. Later file switches
              // (including host tool creation) still reveal the same editor as before.
              if (seen.has(sessionId) && seen.get(sessionId) !== key)
                ctx.sidebarRight.openTab('mindwrite', {
                  params: { path: snap.path, documentId: snap.id },
                });
              seen.set(sessionId, key);
            } else if (previous && state.suggestionToken) {
              previous.knownSuggestions = state.suggestionToken;
            }
          }
        } catch {
          /* An unbound or disposed conversation may have no workspace. */
        }
      }
      if (alive) timer = setTimeout(watch, 1200);
    }
    void watch();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  });
}
