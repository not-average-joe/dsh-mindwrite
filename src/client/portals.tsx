import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type {
  ShortcutCommand,
  ShortcutCatalogEntry,
  ShortcutCommandId,
  Shortcuts,
} from '@deepseek-ai/dsh-client-shortcuts/client';
import type { CommandContribution, SelectOption } from '@deepseek-ai/dsh-client-ui-commands/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type { UseSidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import {
  Button,
  Modal,
  Tooltip,
  StateDot,
  IconPanelLeftOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import React, { useSyncExternalStore } from 'react';
import { styleTokens } from '../style-tokens.ts';
import type { State } from './types.ts';
import { MindwriteIcon } from './components/MindwriteIcon.tsx';
import { Icon } from './components/Icon.tsx';
export { MindwriteIcon };

export interface PortalState {
  title?: string;
  path?: string;
  pending: number;
  visible: boolean;
}

export interface PortalActions {
  subscribe(listener: () => void): () => void;
  get(sessionId: string): PortalState;
  list(sessionId: string): Promise<State['files']>;
  canImportFromTree(): boolean;
  open(
    sessionId: string,
    intent?: { path: string } | { action: 'new' | 'import' },
  ): void | Promise<void>;
  onCommandOpen?(sessionId: string, lifetime: AbortSignal): void;
  toggle(sessionId: string): void;
}

const shortcutId = 'mindwrite.toggle' as ShortcutCommandId;
export const portalGuide = { order: 18, icon: MindwriteIcon, commandId: shortcutId };

const copy = {
  zh: {
    name: '导图写作',
    open: '打开导图写作',
    close: '关闭',
    later: '稍后',
    toggle: '展开 / 收起导图写作面板',
    enabled: '导图写作已启用',
    returnToSession: '选择工作区',
    start: '在会话中可以从以下位置打开导图写作。',
    header: '顶栏一键开关与快捷键',
    headerHint: '点击新会话工作区旁或对话顶栏的导图图标。',
    shortcut: '快捷键',
    comma: '逗号',
    import: '从 Word / Markdown 一键导入',
    importHint: '从文件右键菜单、预览顶栏或交付物卡片导入，原文件保留。',
    dock: '输入框文稿条与 /mindwrite',
    dockHint: '收起右栏后，点击文稿条返回。输入 /mindwrite 可切换文稿。',
    boundary:
      '改写时 AI 参考全文，超长稿参考全文提纲、相邻章节和你添加的参考。修改仅限选区，经你采用后写入。DSH 的文件和会话历史由宿主管理。',
    description: '打开、切换或导入工作区导图文稿',
    manuscripts: '当前工作区文稿',
    actions: '快捷操作',
    create: '新建空白导图文稿',
    fromFile: '从工作区文件导入…',
    keepFile: '保留原文件',
    bound: '本会话已绑定',
    pending: (count: number) => count + ' 条待审',
    tabPending: (count: number) => count + ' 待审',
  },
  en: {
    name: 'Mindwrite',
    open: 'Open Mindwrite',
    close: 'Close',
    later: 'Later',
    toggle: 'Toggle Mindwrite panel',
    enabled: 'Mindwrite is enabled',
    returnToSession: 'Choose a workspace',
    start: 'Open Mindwrite directly from your conversation.',
    header: 'Header and shortcut',
    headerHint: 'Use the map icon beside the workspace picker or in the conversation header.',
    shortcut: 'Shortcut',
    comma: 'Comma',
    import: 'Import Word or Markdown',
    importHint:
      'Use the file menu, preview toolbar, or deliverable card. Your source file is preserved.',
    dock: 'Manuscript bar and /mindwrite',
    dockHint:
      'Return from the manuscript bar after closing the panel. Type /mindwrite to switch documents.',
    boundary:
      'When revising, Mindwrite reads your manuscript for context. For long manuscripts it uses the outline, nearby chapters and your references. Only your selection can change, after you accept. DSH manages access to files and chat history.',
    description: 'Open, switch, or import workspace manuscripts',
    manuscripts: 'Workspace manuscripts',
    actions: 'Quick actions',
    create: 'New blank manuscript',
    fromFile: 'Import a workspace file…',
    keepFile: 'Keeps the source file',
    bound: 'Bound to this conversation',
    pending: (count: number) => count + ' pending',
    tabPending: (count: number) => count + ' pending',
  },
};

const language = (ctx: Context) =>
  ctx.locale.getSnapshot().active.startsWith('zh') ? copy.zh : copy.en;
const noopSubscribe = () => () => {};
function useCopy(ctx: Context) {
  return useSyncExternalStore(
    (listener) => ctx.locale.subscribe(listener),
    () => language(ctx),
  );
}

function shortcutHint(shortcuts: Shortcuts | undefined, comma: string) {
  const row = shortcuts?.catalog
    .getSnapshot()
    .find((entry: ShortcutCatalogEntry) => entry.id === shortcutId);
  if (!row || row.issue || row.conflicts.length) return '';
  return row.keys
    .filter((key: string) => key !== '+')
    .map((key: string) => (key === ',' ? comma : key))
    .join(shortcuts?.platform === 'macos' ? '' : '+');
}
function useShortcut(ctx: Context) {
  const keys = ctx.get('shortcuts');
  return useSyncExternalStore(
    (listener) => keys?.catalog.subscribe(listener) ?? noopSubscribe(),
    () => shortcutHint(keys, language(ctx).comma),
  );
}

function Header({
  ctx,
  actions,
  sessionId,
}: {
  ctx: Context;
  actions: PortalActions;
  sessionId: string;
}) {
  const c = useCopy(ctx);
  const key = useShortcut(ctx);
  const state = useSyncExternalStore(actions.subscribe, () => actions.get(sessionId));
  const label = state.title
    ? [c.name, state.title, state.pending ? c.pending(state.pending) : '']
        .filter(Boolean)
        .join(' · ')
    : c.open;
  return (
    <Tooltip label={[label, key].filter(Boolean).join('  ')} side="bottom" portal>
      <Button
        className="mw-portal-header"
        size="sm"
        aria-label={label}
        aria-pressed={state.visible}
        style={{ width: styleTokens.size.button, padding: 0 }}
        onClick={() => actions.toggle(sessionId)}
      >
        <MindwriteIcon />
        {state.pending > 0 && (
          <StateDot state="warning" size={6} className="mw-portal-header-dot" />
        )}
      </Button>
    </Tooltip>
  );
}

function Hero({
  ctx,
  actions,
  sessionId,
}: {
  ctx: Context;
  actions: PortalActions;
  sessionId: string;
}) {
  const c = useCopy(ctx);
  return (
    <Button
      size="sm"
      className="mw-portal-hero"
      icon={<MindwriteIcon />}
      onClick={() => actions.open(sessionId)}
    >
      {c.name}
    </Button>
  );
}

function TabTitle({
  ctx,
  actions,
  sessionId,
  useTabInfo,
}: {
  ctx: Context;
  actions: PortalActions;
  sessionId: string;
  useTabInfo: UseSidebarRightTabInfo;
}) {
  const c = useCopy(ctx);
  const state = useSyncExternalStore(actions.subscribe, () => actions.get(sessionId));
  const { tab } = useTabInfo();
  const file = /^dsh-resource:\/\/file\/session\/[^/]+\/(.+)$/.exec(
    tab.navigation.address.split(/[?#]/)[0],
  );
  let path: string | undefined;
  try {
    if (file) path = decodeURIComponent(file[1]);
  } catch {
    /* Keep malformed resource names readable. */
  }
  const otherPath = path && path !== state.path ? path : undefined;
  const title =
    otherPath
      ?.split(/[/\\]/)
      .pop()
      ?.replace(/\.(?:导图|mindwrite)\.json$/i, '') ||
    state.title ||
    c.name;
  const pending = otherPath ? 0 : state.pending;
  const fullTitle = [title, pending ? c.tabPending(pending) : ''].filter(Boolean).join(' · ');
  return (
    <span
      className="mw-portal-title"
      title={fullTitle}
      aria-label={fullTitle}
      data-pending={pending > 0 || undefined}
      style={{
        fontSize: styleTokens.type.aux.size,
        lineHeight: styleTokens.type.aux.size + 'px',
        columnGap: styleTokens.detail.focus,
        paddingInlineEnd: styleTokens.icon.size,
      }}
    >
      {!pending && <MindwriteIcon size={styleTokens.size.iconSmall} />}
      <span className="mw-portal-title-name">{title}</span>
      {pending > 0 && (
        <span className="mw-portal-title-count" style={{ gap: styleTokens.detail.focus }}>
          <MindwriteIcon size={styleTokens.size.iconSmall} />
          {c.tabPending(pending)}
        </span>
      )}
    </span>
  );
}

function Activation({
  ctx,
  onDismiss,
  onOpen,
}: {
  ctx: Context;
  onDismiss: () => void;
  onOpen: () => void;
}) {
  const c = useCopy(ctx);
  const key = useShortcut(ctx);
  const selected = ctx.get('uiSession')?.adapter.current.getSnapshot().key;
  const rows = [
    {
      icon: <IconPanelLeftOutlineRegular />,
      name: c.header,
      detail:
        c.headerHint + (key ? ' ' + c.shortcut + ' ' + key + (c === copy.zh ? '。' : '.') : ''),
    },
    {
      icon: <Icon name="import" />,
      name: c.import,
      detail: c.importHint,
    },
    { icon: <MindwriteIcon />, name: c.dock, detail: c.dockHint },
  ];
  return (
    <Modal
      open
      title={c.enabled}
      closeLabel={c.close}
      onClose={onDismiss}
      description={c.start}
      className="mw-portal-activation"
      footer={
        <>
          <Button variant="ghost" onClick={onDismiss}>
            {c.later}
          </Button>
          <Button
            variant="primary"
            data-modal-autofocus
            onClick={() => {
              onDismiss();
              onOpen();
            }}
          >
            {selected ? c.open : c.returnToSession}
          </Button>
        </>
      }
    >
      <div className="mw-portal-steps" style={{ gap: styleTokens.space.regular }}>
        {rows.map((row) => (
          <div
            key={row.name}
            className="mw-portal-step"
            style={{ padding: styleTokens.space.regular, gap: styleTokens.space.regular }}
          >
            {row.icon}
            <div>
              <strong
                style={{
                  fontWeight: styleTokens.weight.medium,
                  fontSize: styleTokens.type.body.size,
                }}
              >
                {row.name}
              </strong>
              <div style={{ fontSize: styleTokens.type.aux.size }}>{row.detail}</div>
            </div>
          </div>
        ))}
        <div style={{ fontSize: styleTokens.type.aux.size }}>{c.boundary}</div>
      </div>
    </Modal>
  );
}

function activationPreference() {
  const key = 'dsh.mindwrite.activation.dismissed';
  let dismissed = false;
  return {
    seen() {
      try {
        return dismissed || localStorage.getItem(key) === '1';
      } catch {
        return dismissed;
      }
    },
    dismiss() {
      dismissed = true;
      try {
        localStorage.setItem(key, '1');
      } catch {
        /* Retain the choice in this window. */
      }
    },
  };
}

function manuscriptCommand(
  actions: PortalActions,
  getCopy: () => typeof copy.zh,
  current: () => string | undefined,
  keys: () => string,
): CommandContribution {
  const menus = new Map<string, AbortController>();
  return {
    name: 'mindwrite',
    icon: MindwriteIcon,
    label: () => getCopy().name,
    description: () => getCopy().description,
    available: ({ sessionId }) => sessionId === current(),
    ui: {
      kind: 'popupSelect',
      async options({ sessionId }, signal) {
        if (signal.aborted || current() !== sessionId) return [];
        if (actions.onCommandOpen && !menus.has(sessionId)) {
          // rc.3 aborts on dismiss/reopen, but consumes a successful choice without aborting.
          const menu = new AbortController();
          menus.set(sessionId, menu);
          const close = () => menu.abort();
          signal.addEventListener('abort', close, { once: true });
          menu.signal.addEventListener(
            'abort',
            () => {
              signal.removeEventListener('abort', close);
              menus.delete(sessionId);
            },
            { once: true },
          );
          actions.onCommandOpen(sessionId, menu.signal);
        }
        const files = await actions.list(sessionId);
        if (signal.aborted || current() !== sessionId) return [];
        const c = getCopy();
        const group = { name: 'manuscripts', label: c.manuscripts };
        const quick = { name: 'actions', label: c.actions };
        const state = actions.get(sessionId);
        const docs: SelectOption[] = files.map((file) => ({
          id: 'file:' + file.path,
          label: file.title,
          group,
          ...(state.path === file.path
            ? {
                active: true,
                detail: [state.pending ? c.pending(state.pending) : '', c.bound]
                  .filter(Boolean)
                  .join(' · '),
              }
            : {}),
        }));
        return [
          ...docs,
          { id: 'new', label: c.create, group: quick },
          ...(actions.canImportFromTree()
            ? [{ id: 'import', label: c.fromFile, detail: c.keepFile, group: quick }]
            : []),
          { id: 'toggle', label: c.toggle, detail: keys(), group: quick },
        ];
      },
      async onSelect(option, { sessionId }) {
        const menu = menus.get(sessionId);
        if (current() !== sessionId) {
          menu?.abort();
          return;
        }
        if (option.id === 'toggle') actions.toggle(sessionId);
        else if (option.id === 'new' || option.id === 'import')
          await actions.open(sessionId, { action: option.id });
        else if (option.id.startsWith('file:'))
          await actions.open(sessionId, { path: option.id.slice('file:'.length) });
        menu?.abort();
      },
    },
  };
}

export function registerPortals(ctx: Context, actions: PortalActions) {
  const current = () => ctx.sidebarRight.mounted.getSnapshot();
  ctx.effect(() =>
    ctx.slots.inject('conversation.session.header.utilities', () =>
      ctx.slots.register(
        { name: 'conversation.session.header.utilities', id: 'mindwrite-panel', order: -7 },
        ({ sessionId }: { sessionId: SessionId }) => (
          <Header ctx={ctx} actions={actions} sessionId={sessionId} />
        ),
      ),
    ),
  );
  ctx.effect(() =>
    ctx.slots.inject('conversation.hero.options', () =>
      ctx.slots.register(
        { name: 'conversation.hero.options', id: 'mindwrite.hero' },
        ({ sessionId }: { sessionId: SessionId }) => (
          <Hero ctx={ctx} actions={actions} sessionId={sessionId} />
        ),
      ),
    ),
  );
  ctx.effect(() =>
    ctx.slots.inject('sidebar.right.pane.tab.title', () =>
      ctx.slots.register(
        { name: 'sidebar.right.pane.tab.title', key: 'dsh-mindwrite' },
        ({
          sessionId,
          useTabInfo,
        }: {
          sessionId: SessionId;
          useTabInfo: UseSidebarRightTabInfo;
        }) => (
          <TabTitle ctx={ctx} actions={actions} sessionId={sessionId} useTabInfo={useTabInfo} />
        ),
      ),
    ),
  );
  const activation = activationPreference();
  ctx.inject(['layout'], (scope) => {
    let frame: number | undefined;
    scope.effect(() => () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    });
    scope.effect(() =>
      scope.slots.inject('plugins.bundle.activation', () =>
        scope.slots.register(
          { name: 'plugins.bundle.activation', key: 'dsh-mindwrite' },
          ({ onDismiss }: { onDismiss: () => void }) =>
            activation.seen() ? null : (
              <Activation
                ctx={scope}
                onDismiss={() => {
                  activation.dismiss();
                  onDismiss();
                }}
                onOpen={() => {
                  scope.layout.selectPanel(null);
                  const sessionId = current();
                  if (sessionId)
                    frame = requestAnimationFrame(() => {
                      if (sessionId === current()) actions.open(sessionId);
                    });
                }}
              />
            ),
        ),
      ),
    );
  });
  ctx.inject(['shortcuts'], (scope) => {
    const service = scope.shortcuts;
    const desktop = { code: 'KeyM', modifiers: ['primary', 'shift'] as const };
    const web = { code: 'KeyM', modifiers: ['alt', 'shift'] as const };
    const webM = { code: 'KeyM', modifiers: ['primary', 'alt', 'shift'] as const };
    const linux = { code: 'Comma', modifiers: ['primary', 'shift'] as const };
    scope.effect(() => {
      const command: ShortcutCommand = {
        id: shortcutId,
        label: () => language(scope).toggle,
        aliases: ['mindwrite', '导图写作'],
        regions: ['page', 'editable', 'terminal'],
        modals: [],
        defaults: {
          'desktop:macos': desktop,
          'desktop:windows': desktop,
          'desktop:linux': desktop,
          'web:macos': webM,
          'web:windows': webM,
          'web:linux': linux,
          ...(service.runtime === 'web' && !service.describeBinding(web).issue
            ? { ['web:' + service.platform]: web }
            : {}),
        },
        resolve: ({ modal }) => {
          const sid = current();
          if (!sid || modal !== null) return { status: 'pass' };
          return {
            status: 'handled',
            run: () => {
              if (current() === sid) actions.toggle(sid);
            },
          };
        },
      };
      try {
        return service.register(command);
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !/shortcut default|unsupported web shortcut/i.test(error.message)
        )
          throw error;
        // An installed plugin already owns a default. Keep the action in the user's shortcut catalog.
        return service.register({ ...command, defaults: {} });
      }
    });
  });
  ctx.inject(['commandUi'], (scope) => {
    scope.effect(() =>
      scope.commandUi.register(
        manuscriptCommand(
          actions,
          () => language(scope),
          current,
          () => shortcutHint(scope.get('shortcuts'), language(scope).comma),
        ),
      ),
    );
  });
}
