import React, { useEffect, useId, useRef, useState } from 'react';
import { composing } from '../keyboard.ts';
import { Icon } from './Icon.tsx';

interface ChoiceProps<T extends string> {
  kind: 'file' | 'type' | 'layout';
  menuLabel: string;
  ariaLabel?: string;
  title: string;
  value: T | '';
  options: { value: T; label: string; badge?: string; disabled?: boolean }[];
  disabled?: boolean;
  empty?: boolean;
  header?: React.ReactNode;
  footer?: (close: () => void) => React.ReactNode;
  onOpen?: () => void;
  onSelect: (value: T) => void;
}

export function ChoiceMenu<T extends string>({
  kind,
  menuLabel,
  ariaLabel = menuLabel,
  title,
  value,
  options,
  disabled,
  empty,
  header,
  footer,
  onOpen,
  onSelect,
}: ChoiceProps<T>) {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const selectedText = options.find((o) => o.value === value)?.label ?? menuLabel;
  useEffect(() => {
    if (!open) return;
    if (disabled) {
      setOpen(false);
      return;
    }
    const outside = (e: PointerEvent) => {
      if (!holder.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, disabled]);
  function show() {
    onOpen?.();
    setOpen(true);
  }
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  return (
    <span
      className={`mw-${kind}-picker`}
      ref={holder}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (!open || composing(e.nativeEvent) || e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <button
        type="button"
        ref={trigger}
        className={`mw-${kind}-trigger`}
        data-value={value}
        data-empty={empty || undefined}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={title}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (composing(e.nativeEvent)) return;
          if (open && e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
            return;
          }
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          e.stopPropagation();
          show();
        }}
      >
        <span>{selectedText}</span>
        <Icon name="down" />
      </button>
      {open && !disabled && (
        <div
          id={menuId}
          className={`mw-${kind}-menu`}
          data-choice-menu=""
          role="menu"
          aria-label={menuLabel}
          onKeyDown={(e) => {
            if (composing(e.nativeEvent)) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              const items = [
                ...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
              ];
              if (!items.length) return;
              const at = items.indexOf(e.target as HTMLButtonElement);
              const step = e.key === 'ArrowDown' ? 1 : -1;
              e.preventDefault();
              e.stopPropagation();
              const next =
                at < 0
                  ? step > 0
                    ? 0
                    : items.length - 1
                  : (at + step + items.length) % items.length;
              items[next]?.focus();
            }
          }}
        >
          {header}
          {options.map((item, index) => (
            <button
              key={item.value}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              disabled={item.disabled}
              autoFocus={!item.disabled && (item.value === value || (!value && index === 0))}
              aria-checked={item.value === value}
              data-value={item.value}
              onClick={() => {
                close();
                onSelect(item.value);
              }}
            >
              <span className="mw-menu-label" title={item.label}>
                {item.label}
              </span>
              {item.badge && <span className="mw-menu-badge">{item.badge}</span>}
              {item.value === value && <Icon name="check" />}
            </button>
          ))}
          {footer?.(close)}
        </div>
      )}
    </span>
  );
}
