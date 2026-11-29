import React, { useLayoutEffect, useRef } from 'react';
import { composing } from '../keyboard.ts';
import type { WithEditor } from './toolbar.tsx';

/** The manuscript and proposal share paper typography, growth and IME handling. */
export function InPlaceEditor({
  editor: c,
  nodeId,
  reviewKey,
  submitKey,
  label,
  value,
  prefix,
  children,
  disabled,
  invalid,
  onChange,
  onCancel,
  onSubmit,
}: WithEditor & {
  nodeId: string;
  reviewKey?: string;
  submitKey: 'Enter' | 'Ctrl+Enter';
  label: string;
  value?: string;
  prefix?: string;
  children?: React.ReactNode;
  disabled: boolean;
  invalid?: boolean;
  onChange: (text: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const ime = useRef(false),
    ended = useRef(-Infinity);
  const review = submitKey === 'Ctrl+Enter';
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    function resize() {
      el!.style.height = 'auto';
      el!.style.height = el!.scrollHeight + 'px';
    }
    resize();
    const parent = el.parentElement;
    if (!parent) return;
    let width = parent.clientWidth;
    const observer = new ResizeObserver(() => {
      if (parent.clientWidth === width) return;
      width = parent.clientWidth;
      resize();
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [value]);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.scrollIntoView({ block: 'nearest' });
  }, [nodeId, reviewKey]);
  return (
    <div
      className="mw-inplace"
      data-review-key={reviewKey}
      data-node-id={nodeId}
      onCompositionStart={() => {
        ime.current = true;
      }}
      onCompositionEnd={() => {
        ime.current = false;
        ended.current = Date.now();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (ime.current || composing(e.nativeEvent) || disabled) return;
        // Some IMEs dispatch their commit key immediately after compositionend.
        if (
          Date.now() - ended.current < 60 &&
          (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey))
        ) {
          e.preventDefault();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          if (!e.repeat) onCancel();
        } else if (
          e.key === 'Enter' &&
          !e.shiftKey &&
          !e.altKey &&
          !!(e.ctrlKey || e.metaKey) === review &&
          !(e.target as HTMLElement)?.closest?.('button')
        ) {
          e.preventDefault();
          if (!invalid && !e.repeat) onSubmit();
        }
      }}
    >
      {value !== undefined && (
        <div className="mw-inplace-field">
          {prefix && <span className="mw-paper-number">{prefix}</span>}
          <textarea
            aria-label={label}
            rows={1}
            ref={input}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      )}
      {children}
      <div className="mw-inplace-tools">
        <small>{c.t('editHere')}</small>
        <button
          aria-label={c.t(review ? 'abandonEdited' : 'cancelEsc')}
          disabled={disabled}
          onClick={onCancel}
        >
          {c.t('cancel')} <kbd>Esc</kbd>
        </button>
        <button
          aria-label={c.t(review ? 'acceptEdited' : 'saveEnter')}
          className="mw-primary"
          disabled={disabled || invalid}
          onClick={onSubmit}
        >
          {c.t(review ? 'useEdit' : 'saveText')} <kbd>{review ? 'Ctrl+↵' : 'Enter'}</kbd>
        </button>
      </div>
    </div>
  );
}
