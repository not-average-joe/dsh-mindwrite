import React, { useLayoutEffect, useSyncExternalStore } from 'react';
import { writingActions, type WritingAction } from '../instruction.ts';
import { Icon, type IconName } from './Icon.tsx';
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
  fill: (action: WritingAction) => void;
  reason?: string;
}
export function WritingActions({ language, t, fill, reason }: ActionRow) {
  return (
    <div className="mw-preset-row" role="group" aria-label={t('nativeActions')}>
      {writingActions.map((a) => (
        <button
          type="button"
          key={a.hint}
          aria-label={language.startsWith('zh') ? a.zh : a.en}
          disabled={!!reason}
          title={reason || t(a.hint)}
          onClick={() => fill(a)}
        >
          <Icon name={icons[a.hint]} />
          {language.startsWith('zh') ? a.zh : a.en}
        </button>
      ))}
      {reason && <small role="status">{reason}</small>}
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
    <div className="mw-input-dock" data-mw-style="soft">
      <WritingActions {...row} />
    </div>
  ) : null;
}
