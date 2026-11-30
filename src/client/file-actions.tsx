import { en, zh } from '../locales.ts';
import type { ImportMode } from '../import.ts';
import { ImportManuscript } from './components/ImportManuscript.tsx';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-deliverables/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client';
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client';
import { manuscriptSource } from '../manuscript-source.ts';
import { isDocumentPath } from '../filenames.ts';
import { styleTokens } from '../style-tokens.ts';
import { MindwriteIcon } from './components/MindwriteIcon.tsx';
import type { Request, Snapshot } from './types.ts';

interface FileEditor {
  flush(): Promise<void>;
  newDocument(): void;
  imported(snapshot: Snapshot): void;
}

/** A Session may retain editors in multiple panes or floats. Each owns its unsaved keystrokes. */
export function createFileSwitch() {
  const editors = new Map<string, Map<string, FileEditor>>();
  let pending: { sessionId: string; tabId: string; run: (editor: FileEditor) => void } | undefined;
  function deliver(
    sessionId: string,
    tabId: string | undefined,
    run: (editor: FileEditor) => void,
  ) {
    if (!tabId) return;
    const editor = editors.get(sessionId)?.get(tabId);
    pending = undefined;
    if (editor) run(editor);
    else pending = { sessionId, tabId, run };
  }
  return {
    bind(sessionId: string, tabId: string, editor: FileEditor) {
      const tabs = editors.get(sessionId) ?? new Map<string, FileEditor>();
      tabs.set(tabId, editor);
      editors.set(sessionId, tabs);
      if (pending?.sessionId === sessionId && pending.tabId === tabId) {
        const { run } = pending;
        pending = undefined;
        run(editor);
      }
      return () => {
        if (tabs.get(tabId) === editor) tabs.delete(tabId);
        if (!tabs.size && editors.get(sessionId) === tabs) editors.delete(sessionId);
      };
    },
    async flush(sessionId: string) {
      for (const editor of editors.get(sessionId)?.values() ?? []) await editor.flush();
    },
    newDocument(sessionId: string, tabId: string | undefined) {
      deliver(sessionId, tabId, (editor) => editor.newDocument());
    },
    imported(sessionId: string, tabId: string | undefined, snapshot: Snapshot) {
      deliver(sessionId, tabId, (editor) => editor.imported(snapshot));
    },
    clearPending() {
      pending = undefined;
    },
  };
}

/** rc.3 supplies authenticated event coordinates in this slot, and the file declarations on the turn. */
export function deliveredPath(
  actionUrl: string,
  sessionId: string,
  timeline: ChatSnapshot['timeline'],
) {
  if (typeof actionUrl !== 'string' || !timeline?.turns) return;
  const [route, query] = actionUrl.split('?');
  if (route !== 'api/present.open' || !query) return;
  const params = new URLSearchParams(query);
  const seq = params.get('seq'),
    index = params.get('index');
  if (
    params.get('sessionId') !== sessionId ||
    !seq ||
    !index ||
    !/^\d+$/.test(seq) ||
    !/^\d+$/.test(index)
  )
    return;
  for (const turn of timeline.turns.values()) {
    const reader: { get(key: string): unknown } = turn.data;
    const data = reader.get('deliverables');
    if (
      !data ||
      typeof data !== 'object' ||
      !('presented' in data) ||
      !Array.isArray(data.presented)
    )
      continue;
    const file = data.presented.find((f) => f?.seq === Number(seq) && f.index === Number(index));
    if (typeof file?.path === 'string') return file.path;
  }
}

const copy = {
  zh: {
    open: '在导图写作中打开',
    import: '导入到导图写作',
    hint: '导入为导图写作稿件（保留原文件不变）',
    openShort: '导图打开',
    importShort: '导入导图',
    compact: '导图',
    busy: '正在切换文稿，请稍后重试',
    conflict: '已有同名导图',
    existing: '打开已有导图',
    copy: '导入为新副本',
    cancel: '取消',
  },
  en: {
    open: 'Open in Mindwrite',
    import: 'Import into Mindwrite',
    hint: 'Import into Mindwrite and keep the source file',
    openShort: 'Open in Mindwrite',
    importShort: 'Import to Mindwrite',
    compact: 'Mindwrite',
    busy: 'A manuscript is opening. Try again shortly.',
    conflict: 'A manuscript with this name already exists',
    existing: 'Open existing manuscript',
    copy: 'Import a new copy',
    cancel: 'Cancel',
  },
};
type Labels = typeof copy.zh;
type OpenFile = (sessionId: string, path: string) => Promise<void>;
interface ButtonProps {
  sessionId: string;
  path: string;
  open: OpenFile;
  labels: Labels;
  surface: 'delivery' | 'preview' | 'unpreviewable';
  notifyError: (message: string) => boolean;
}
function FileButton({ sessionId, path, open, labels, surface, notifyError }: ButtonProps) {
  const kind = manuscriptSource(path);
  const button = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (surface !== 'preview' || typeof ResizeObserver === 'undefined') return;
    // A slot may wrap its children in display: contents, which has no box to observe.
    let row = button.current?.parentElement;
    while (row && getComputedStyle(row).display === 'contents') row = row.parentElement;
    if (!row) return;
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width <= 370));
    observer.observe(row);
    return () => observer.disconnect();
  }, [surface, kind]);
  if (!kind) return null;
  const native = kind === 'document';
  const fullLabel = native ? labels.open : labels.import;
  const prominent = surface === 'unpreviewable';
  const label = prominent
    ? fullLabel
    : compact
      ? labels.compact
      : native
        ? labels.openShort
        : labels.importShort;
  return (
    <>
      <Button
        ref={button}
        variant="outline"
        size={prominent ? 'md' : 'sm'}
        style={{
          height: prominent ? styleTokens.size.heading : styleTokens.size.controlSmall,
          flexShrink: 0,
          whiteSpace: 'nowrap',
        }}
        data-mw-file-action={surface}
        disabled={pending}
        icon={<MindwriteIcon />}
        aria-label={fullLabel}
        title={native ? fullLabel : labels.hint}
        onClick={(event) => {
          event.stopPropagation();
          setPending(true);
          setError('');
          void open(sessionId, path)
            .catch((cause: unknown) => {
              const text = cause instanceof Error ? cause.message : String(cause);
              if (!notifyError(text)) setError(text);
            })
            .finally(() => setPending(false));
        }}
      >
        {label}
      </Button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}

export function registerFileActions(
  ctx: Context,
  request: Request,
  switching: ReturnType<typeof createFileSwitch>,
  onOpen?: (sessionId: string, next: Snapshot) => void,
): OpenFile {
  const labels = () => (ctx.locale.getSnapshot().active.startsWith('zh') ? copy.zh : copy.en);
  const subscribe = (update: () => void) => ctx.locale.subscribe(update);
  function useLabels() {
    return useSyncExternalStore(subscribe, labels);
  }
  const notifyError = (message: string) => {
    const menus = ctx.get('contextMenus');
    menus?.notify(message, false);
    return !!menus;
  };
  const opening = new Set<string>();
  type ImportChoice = { sessionId: string; path: string };
  type Conflict = ImportChoice & { existingPath: string; importMode: ImportMode };
  let dialog: Conflict | ImportChoice | undefined;
  const listeners = new Set<() => void>();
  const publish = (next?: typeof dialog) => {
    dialog = next;
    for (const notify of listeners) notify();
  };
  const subscribeDialog = (notify: () => void) => {
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
    };
  };
  let overlayAvailable = false;
  const open = async (sessionId: string, path: string, importMode?: ImportMode, asCopy = false) => {
    if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return;
    if (opening.has(sessionId)) throw new Error(labels().busy);
    const kind = manuscriptSource(path);
    const importing = kind === 'word' || kind === 'markdown';
    if (importing && !importMode) {
      if (!overlayAvailable)
        throw new Error((labels() === copy.zh ? zh : en).importDialogUnavailable);
      if (dialog?.sessionId === sessionId) throw new Error(labels().busy);
      publish({ sessionId, path });
      return;
    }
    opening.add(sessionId);
    try {
      const endpoint = isDocumentPath(path) && !kind ? 'select' : 'workspace-file';
      await switching.flush(sessionId);
      if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return;
      const askOnConflict = !asCopy && importing;
      const next = await request<Snapshot | { existingPath: string }>(endpoint, {
        sessionId,
        path,
        ...(askOnConflict && { askOnConflict }),
        ...(importing && { importMode }),
      });
      if (ctx.sidebarRight.mounted.getSnapshot() === sessionId) {
        if ('existingPath' in next && importMode) {
          publish({ sessionId, path, existingPath: next.existingPath, importMode });
          return;
        }
        if ('existingPath' in next) throw new Error(labels().conflict);
        ctx.sidebarRight.openTab('mindwrite', { params: { path: next.path, documentId: next.id } });
        onOpen?.(sessionId, next);
        if (importing) switching.imported(sessionId, ctx.sidebarRight.active()?.id, next);
      }
    } finally {
      opening.delete(sessionId);
    }
  };
  function ImportOverlay() {
    const item = useSyncExternalStore(subscribeDialog, () => dialog);
    const words = useLabels();
    if (!item) return null;
    return 'existingPath' in item ? (
      <ChooseImport key={JSON.stringify([item.sessionId, item.path])} item={item} words={words} />
    ) : (
      <ImportManuscript
        key={JSON.stringify([item.sessionId, item.path])}
        path={item.path}
        language={words === copy.zh ? 'zh' : 'en'}
        onImport={(mode) => open(item.sessionId, item.path, mode)}
        onClose={() => {
          if (dialog === item) publish();
        }}
      />
    );
  }
  function ChooseImport({ item, words }: { item: Conflict; words: Labels }) {
    const [error, setError] = useState('');
    const [pending, setPending] = useState(false);
    const close = () => {
      if (!pending) publish();
    };
    const choose = (asCopy: boolean) => {
      setPending(true);
      setError('');
      void open(
        item.sessionId,
        asCopy ? item.path : item.existingPath,
        asCopy ? item.importMode : undefined,
        asCopy,
      )
        .then(() => {
          if (dialog === item) publish();
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : String(cause));
          setPending(false);
        });
    };
    return (
      <Modal
        open
        title={words.conflict}
        description={item.existingPath}
        closeLabel={words.cancel}
        onClose={close}
        footer={
          <>
            <Button variant="outline" disabled={pending} onClick={() => choose(true)}>
              {words.copy}
            </Button>
            <Button
              variant="primary"
              disabled={pending}
              data-modal-autofocus
              onClick={() => choose(false)}
            >
              {words.existing}
            </Button>
          </>
        }
      >
        {error && <span role="alert">{error}</span>}
      </Modal>
    );
  }
  ctx.effect(() =>
    ctx.slots.inject('shell.overlay', () => {
      overlayAvailable = true;
      const off = ctx.slots.register(
        { name: 'shell.overlay', id: 'mindwrite.import-collision' },
        ImportOverlay,
      );
      return () => {
        overlayAvailable = false;
        publish();
        off();
      };
    }),
  );
  ctx.effect(() =>
    ctx.sidebarRight.mounted.subscribe?.(() => {
      if (dialog && dialog.sessionId !== ctx.sidebarRight.mounted.getSnapshot()) publish();
    }),
  );

  ctx.inject?.(['contextMenus'], (scope) => {
    scope.effect(() =>
      scope.contextMenus.register({
        id: 'mindwrite.file',
        target: 'file',
        order: 120,
        resolve({ sessionId, path }) {
          const source = manuscriptSource(path);
          if (!source) return [];
          const label = source === 'document' ? labels().open : labels().import;
          return [
            {
              id: 'mindwrite.file.open',
              label,
              icon: { key: 'mindwrite.map' },
              separatorBefore: true,
              failureLabel: label,
              run: async () => {
                try {
                  await open(sessionId, path);
                } catch (cause) {
                  scope.contextMenus.notify(
                    cause instanceof Error ? cause.message : String(cause),
                    false,
                  );
                }
              },
            },
          ];
        },
      }),
    );
  });
  ctx.effect(() =>
    ctx.slots.inject('contextMenu.icon', () =>
      ctx.slots.register({ name: 'contextMenu.icon', key: 'mindwrite.map' }, () => (
        <MindwriteIcon />
      )),
    ),
  );
  for (const [name, surface] of [
    ['sidebar.right.tab.document.actions', 'preview'],
    ['sidebar.right.tab.document.unpreviewable', 'unpreviewable'],
  ] as const) {
    ctx.effect(() =>
      ctx.slots.inject(name, () =>
        ctx.slots.register(
          { name, id: 'mindwrite.file', order: 90 },
          ({ sessionId, absolutePath }: { sessionId: string; absolutePath: string }) => (
            <FileButton
              sessionId={sessionId}
              path={absolutePath}
              surface={surface}
              open={open}
              labels={useLabels()}
              notifyError={notifyError}
            />
          ),
        ),
      ),
    );
  }
  function Delivery({
    sessionId,
    actionUrl,
    useChat,
  }: {
    sessionId: string;
    actionUrl: string;
    useChat: <T>(select: (snapshot: ChatSnapshot) => T) => T;
  }) {
    const words = useLabels();
    const path = useChat?.((state) => deliveredPath(actionUrl, sessionId, state.timeline));
    return path ? (
      <FileButton
        sessionId={sessionId}
        path={path}
        surface="delivery"
        labels={words}
        open={open}
        notifyError={notifyError}
      />
    ) : null;
  }
  ctx.effect(() =>
    ctx.slots.inject('deliverables.file.actions', () =>
      ctx.slots.register(
        { name: 'deliverables.file.actions', id: 'mindwrite.file', order: 90 },
        Delivery,
      ),
    ),
  );
  return open;
}
