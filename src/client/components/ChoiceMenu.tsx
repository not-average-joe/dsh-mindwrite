import React, { useEffect, useId, useRef, useState } from 'react';
import { composing } from '../keyboard.ts';
import { Icon } from './Icon.tsx';

interface ChoiceProps<T extends string> {
  kind: 'file' | 'type' | 'layout';
  menuLabel: string;
  ariaLabel?: string;
  title: string;
  value: T | '';
  options: { value: T; label: string }[];
  disabled?: boolean;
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
    >
      <button
        type="button"
        ref={trigger}
        className={`mw-${kind}-trigger`}
        data-value={value}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={title}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (composing(e.nativeEvent) || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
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
              const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
              const at = items.indexOf(e.target as HTMLButtonElement);
              const step = e.key === 'ArrowDown' ? 1 : -1;
              e.preventDefault();
              e.stopPropagation();
              items[(at + step + items.length) % items.length]?.focus();
            }
          }}
        >
          {options.map((item, index) => (
            <button
              key={item.value}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              autoFocus={item.value === value || (!value && index === 0)}
              aria-checked={item.value === value}
              data-value={item.value}
              onClick={() => {
                close();
                if (item.value !== value) onSelect(item.value);
              }}
            >
              <span>{item.label}</span>
              {item.value === value && <Icon name="check" />}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
