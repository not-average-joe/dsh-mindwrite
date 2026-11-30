import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { styleTokens } from '../../style-tokens.ts';
import { composing } from '../keyboard.ts';
import { Icon, type IconName } from './Icon.tsx';

/** Keep the messages above the visible dock, including when its buttons wrap or it expands. */
export function NoticeRegion({
  children,
  hasDock,
  outline,
}: {
  children: ReactNode;
  hasDock: boolean;
  outline: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const region = ref.current;
    const app = region?.parentElement;
    if (!region || !app) return;
    const dock = hasDock && app.querySelector<HTMLElement>(':scope > .mw-writing-dock');
    if (!dock) return;
    const chapterBand = outline && app.querySelector<HTMLElement>('.mw-new-chapter-band');
    // Only these two overlays use the clearance. Writing it to the editor root
    // invalidates inherited styles on every node during the next map measurement.
    const observer = new ResizeObserver(([entry]) => {
      const offset =
        entry.borderBoxSize[0].blockSize + parseFloat(getComputedStyle(dock).marginBottom);
      region.style.setProperty('--mw-dock-offset', offset + 'px');
      if (chapterBand) chapterBand.style.setProperty('--mw-dock-offset', offset + 'px');
    });
    observer.observe(dock, { box: 'border-box' });
    return () => {
      observer.disconnect();
      region.style.removeProperty('--mw-dock-offset');
      if (chapterBand) chapterBand.style.removeProperty('--mw-dock-offset');
    };
  }, [hasDock, outline]);
  return (
    <div className="mw-notice-stack" ref={ref}>
      {children}
    </div>
  );
}

type Kind = 'undoable' | 'status' | 'error';
type Props = {
  kind: Kind;
  children: ReactNode;
  actions?: ReactNode;
  detail?: ReactNode;
  icon?: IconName;
  tone?: 'brand' | 'success' | 'warn' | 'error' | 'neutral';
  onDismiss?: () => void;
  closeLabel?: string;
  duration?: number;
};

function isAuthorAction(event: Event) {
  const target = event.target as Element;
  if (target.closest('.mw-notice-stack')) return false;
  if (event.type === 'input') return true;
  if (event.type === 'keydown') {
    const key = event as KeyboardEvent;
    if (composing(key) || ['Control', 'Meta', 'Shift', 'Alt'].includes(key.key)) return false;
    if (key.key === 'Tab') return !!target.closest('.mw-node-title');
    // Space on the map arms panning. A stationary release can open the node editor separately.
    return key.key !== ' ' || !target.closest('.mw-map');
  }
  if (event.type === 'contextmenu' && target.closest('.mw-map')) return false;
  return !!target.closest(
    '[data-node-id],button,input,textarea,select,summary,[role="menuitem"],[contenteditable="true"]',
  );
}

/** A new message gets a new React key, even if it repeats the preceding message. */
export function Notice({
  kind,
  children,
  actions,
  detail,
  icon,
  tone,
  onDismiss,
  closeLabel,
  duration = kind === 'undoable' ? styleTokens.motion.noticeUndo : styleTokens.motion.noticeStatus,
}: Props) {
  const el = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const exitTimer = useRef<ReturnType<typeof setTimeout>>();
  const paused = hovered || focused;
  const remaining = useRef(duration);
  const persistent = kind === 'error';

  useEffect(() => {
    if (persistent || paused || leaving) return;
    const start = performance.now();
    const timeout = setTimeout(() => {
      if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) dismiss.current?.();
      else setLeaving(true);
    }, remaining.current);
    return () => {
      clearTimeout(timeout);
      remaining.current = Math.max(0, remaining.current - (performance.now() - start));
    };
  }, [persistent, paused, leaving]);

  useEffect(() => {
    if (!leaving) return;
    // A hidden or interrupted animation may never deliver its end event.
    exitTimer.current = setTimeout(() => dismiss.current?.(), 2 * styleTokens.motion.noticeExit);
    return () => clearTimeout(exitTimer.current);
  }, [leaving]);

  useEffect(() => {
    const app = el.current?.closest?.('.mw-app');
    if (persistent || !app) return;
    const controller = new AbortController();
    const onAction = (event: Event) => {
      if (isAuthorAction(event)) dismiss.current?.();
    };
    // Bubble-phase pointer events respect the map's ownership of a completed pan.
    for (const name of ['click', 'contextmenu'])
      app.addEventListener(name, onAction, { signal: controller.signal });
    for (const name of ['keydown', 'input'])
      app.addEventListener(name, onAction, { capture: true, signal: controller.signal });
    return () => controller.abort();
  }, [persistent]);

  return (
    <div
      ref={el}
      className="mw-feedback"
      role={persistent ? 'alert' : 'status'}
      aria-atomic="true"
      data-kind={kind}
      data-icon={icon}
      data-tone={tone ?? (persistent ? 'error' : kind === 'undoable' ? 'brand' : 'success')}
      data-paused={paused || undefined}
      data-leaving={leaving || undefined}
      onAnimationEnd={(event) => {
        if (
          leaving &&
          event.target === event.currentTarget &&
          event.animationName === 'mw-feedback-out'
        ) {
          clearTimeout(exitTimer.current);
          dismiss.current?.();
        }
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <span className="mw-feedback-icon">
        <Icon name={icon ?? (persistent ? 'warning' : 'check')} />
      </span>
      <div className="mw-feedback-message">{children}</div>
      {persistent && onDismiss && closeLabel && (
        <button
          type="button"
          className="mw-feedback-close"
          aria-label={closeLabel}
          onClick={onDismiss}
        >
          <Icon name="close" />
        </button>
      )}
      {(actions || detail) && (
        <div className="mw-feedback-actions">
          {actions}
          {detail}
        </div>
      )}
      {!persistent && (
        <i
          className="mw-feedback-timer"
          aria-hidden="true"
          style={{ '--mw-notice-duration': duration + 'ms' } as React.CSSProperties}
        />
      )}
    </div>
  );
}
