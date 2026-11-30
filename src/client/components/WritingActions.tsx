import React, { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { sessionManuscripts, type ManuscriptTabId } from '../session-manuscripts.ts';
import { writingActions, type WritingAction } from '../instruction.ts';
import { Icon, type IconName } from './Icon.tsx';
import { MindwriteIcon } from './MindwriteIcon.tsx';
import { NamedResult } from './NamedResult.tsx';
import type { CopyKey } from '../../locales.ts';

const icons: Record<WritingAction['hint'], IconName> = {
  polishHint: 'ai',
  elaborateHint: 'body',
  shortenHint: 'shorten',
  formalHint: 'briefcase',
  conversationalHint: 'question',
  continueHint: 'edit',
};

export interface ActionRow {
  style?: string;
  language: string;
  t: (key: CopyKey) => string;
  send: (action: WritingAction) => void;
  feedback?: string;
  sentAction?: WritingAction;
  reason?: string;
}
export function WritingActions({
  language,
  t,
  send,
  reason,
  feedback,
  sentAction,
  tray = false,
}: ActionRow & { tray?: boolean }) {
  const [hover, setHover] = useState<WritingAction>();
  const echo = feedback || reason || (hover ? t(hover.hint) : t('presetSend'));
  const buttons = writingActions.map((a) => (
    <button
      type="button"
      key={a.hint}
      aria-label={language.startsWith('zh') ? a.zh : a.en}
      disabled={!!reason}
      data-applied={(tray && sentAction === a) || undefined}
      title={reason || t(a.hint) + ' · ' + t('presetSend')}
      onMouseEnter={() => setHover(a)}
      onMouseLeave={() => setHover(undefined)}
      onFocus={() => setHover(a)}
      onBlur={() => setHover(undefined)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => send(a)}
    >
      {!tray && <Icon name={icons[a.hint]} />}
      {language.startsWith('zh') ? a.zh : a.en}
    </button>
  ));
  if (tray)
    return (
      <div className="mw-writing-tray" lang={language} role="group" aria-label={t('nativeActions')}>
        <span className="mw-tray-lead">
          <Icon name="edit" />
        </span>
        <div className="mw-preset-row">{buttons}</div>
        <small
          className="mw-tray-echo"
          title={echo}
          data-message={!!(reason || feedback) || undefined}
          data-feedback={!!feedback || undefined}
        >
          {sentAction && feedback ? (
            <NamedResult
              template={t('presetSent')}
              name={language.startsWith('zh') ? sentAction.zh : sentAction.en}
            />
          ) : (
            echo
          )}
        </small>
        <span className="mw-sr-only" role="status">
          {feedback || reason}
        </span>
      </div>
    );
  return (
    <div className="mw-preset-row" role="group" aria-label={t('nativeActions')}>
      {buttons}
      {(feedback || reason) && <small role="status">{feedback || reason}</small>}
    </div>
  );
}

/** Each session publishes only its visible writing tab. A missing dock renders the
 * same actions in that tab. No host DOM inspection is needed to detect either case. */
export function createWritingBridge() {
  const rows = new Map<string, Map<ManuscriptTabId | undefined, ActionRow>>();
  const mounts = new Map<string, number>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((fn) => fn());
  const sessions = sessionManuscripts(emit);
  return {
    ...sessions,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    row: (id: string) => rows.get(id)?.get(sessions.visibleTabId(id)),
    mounted: (id: string) => mounts.has(id),
    mount(id: string) {
      mounts.set(id, (mounts.get(id) ?? 0) + 1);
      emit();
      return () => {
        const n = mounts.get(id)! - 1;
        if (n) mounts.set(id, n);
        else mounts.delete(id);
        emit();
      };
    },
    publish(id: string, row: ActionRow, tabId?: ManuscriptTabId) {
      const tabs = rows.get(id) ?? new Map<ManuscriptTabId | undefined, ActionRow>();
      tabs.set(tabId, row);
      rows.set(id, tabs);
      emit();
      return () => {
        if (tabs.get(tabId) === row) {
          tabs.delete(tabId);
          if (!tabs.size) rows.delete(id);
          emit();
        }
      };
    },
  };
}
export type WritingBridge = ReturnType<typeof createWritingBridge>;
function useSessionValue<T>(bridge: WritingBridge, session: string, get: (session: string) => T) {
  return useSyncExternalStore(bridge.subscribe, () => get(session));
}
export function ConversationActions({
  bridge,
  sessionId,
  language = 'zh',
  open,
  expanded,
  commandActive,
}: {
  bridge: WritingBridge;
  sessionId: string;
  language?: string;
  open?: () => void;
  expanded?: boolean;
  commandActive?: boolean;
}) {
  useLayoutEffect(() => bridge.mount(sessionId), [bridge, sessionId]);
  const row = useSessionValue(bridge, sessionId, bridge.row);
  const doc = useSessionValue(bridge, sessionId, bridge.document);
  const discovery = useSessionValue(bridge, sessionId, bridge.discovery);
  const locked = useSessionValue(bridge, sessionId, bridge.locked);
  const visible = useSessionValue(bridge, sessionId, bridge.visible);
  const hidden = useSessionValue(bridge, sessionId, bridge.dismissed);
  const popup = useSessionValue(bridge, sessionId, bridge.commandOpen);
  if (commandActive || popup) return null;
  if (row)
    return (
      <div className="mw-input-dock" data-mw-style={row.style ?? 'soft'}>
        <WritingActions {...row} tray />
      </div>
    );
  if (hidden || (!doc && !discovery) || !open) return null;
  const zh = language.startsWith('zh');
  const dismiss = zh ? '本次隐藏文稿条' : 'Hide manuscript bar for this session';
  const name =
    doc?.title ??
    (zh
      ? `本工作区已有 ${discovery!.count} 篇导图文稿`
      : `Workspace manuscripts (${discovery!.count})`);
  const t = (cn: string, en: string) => (zh ? cn : en);
  const pending = doc?.pending
    ? t(`${doc.pending} 条待审`, `${doc.pending} to review`)
    : t('无待审', 'No pending edits');
  const action = discovery
    ? t('打开导图写作', 'Open Mindwrite')
    : expanded
      ? t('切回导图', 'Back to manuscript')
      : t('展开右栏', 'Open sidebar');
  return (
    <div className="mw-input-dock" data-mw-style="soft" lang={language}>
      <div
        className="mw-writing-tray mw-manuscript-bar"
        role="group"
        aria-label={zh ? '本会话文稿' : 'Session manuscript'}
      >
        <span className="mw-manuscript-icon">
          <MindwriteIcon />
        </span>
        <strong className="mw-manuscript-title" title={name}>
          {name}
        </strong>
        <span className="mw-manuscript-info" data-pending={!!doc?.pending || undefined}>
          <span aria-hidden="true"> · </span>
          {doc ? pending : discovery?.title}
          {discovery && discovery.count > 1 ? t(' 等', ' and others') : ''}
        </span>
        {!!doc && (
          <span className="mw-manuscript-scope">
            <span aria-hidden="true"> · </span>
            {t(
              'AI 读选区和参考，改写先待审',
              'AI reads selections and references. Edits go to review.',
            )}
          </span>
        )}
        {(!visible || discovery) && (
          <button
            type="button"
            className="mw-manuscript-open"
            onClick={() => {
              open();
              if (discovery) bridge.requestFiles(sessionId);
            }}
          >
            {action}
          </button>
        )}
        {!!doc && (
          <button
            type="button"
            className="mw-manuscript-switch"
            disabled={locked}
            onClick={() => {
              open();
              bridge.requestFiles(sessionId);
            }}
          >
            {zh ? '切换文稿' : 'Switch manuscript'}
          </button>
        )}
        <button
          type="button"
          className="mw-manuscript-dismiss"
          aria-label={dismiss}
          title={dismiss}
          onClick={() => bridge.dismiss(sessionId)}
        >
          <Icon name="close" />
        </button>
      </div>
    </div>
  );
}
