import React, { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { writingActions, type WritingAction } from '../instruction.ts';
import { Icon, type IconName } from './Icon.tsx';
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
  const rows = new Map<string, ActionRow>();
  const mounts = new Map<string, number>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((fn) => fn());
  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    row: (id: string) => rows.get(id),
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
    publish(id: string, row: ActionRow) {
      rows.set(id, row);
      emit();
      return () => {
        if (rows.get(id) === row) {
          rows.delete(id);
          emit();
        }
      };
    },
  };
}
export type WritingBridge = ReturnType<typeof createWritingBridge>;
export function ConversationActions({
  bridge,
  sessionId,
}: {
  bridge: WritingBridge;
  sessionId: string;
}) {
  useLayoutEffect(() => bridge.mount(sessionId), [bridge, sessionId]);
  const row = useSyncExternalStore(bridge.subscribe, () => bridge.row(sessionId));
  return row ? (
    <div className="mw-input-dock" data-mw-style={row.style ?? 'soft'}>
      <WritingActions {...row} tray />
    </div>
  ) : null;
}
