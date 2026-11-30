import { styleTokens } from '../../style-tokens.ts';
import React, { useLayoutEffect, useRef } from 'react';
import { editedTitle, type NumberedTitle } from '../../numbering.ts';
import { naturalParagraphs } from '../../paragraphs.ts';
import { InPlaceEditor } from './InPlaceEditor.tsx';
import { composing } from '../keyboard.ts';
import type { WithEditor } from './toolbar.tsx';

export function InlineEditor({ editor: c }: WithEditor) {
  const base = c.inlineEdit!;
  const resolved = !c.profile.legacy ? c.numbers.get(base.id) : undefined;
  const prefix = resolved?.sourcePrefix ?? '';
  const number = resolved?.prefix.trim();
  const original = base.title.startsWith(prefix) ? base.title.slice(prefix.length) : base.title;
  const title = base.draftTitle ?? original;
  const body = base.draftBody ?? base.body;
  function update(patch: { draftTitle?: string; draftBody?: string }) {
    c.setInlineEdit((active) =>
      active &&
      active.id === base.id &&
      active.path === base.path &&
      active.documentId === base.documentId
        ? { ...active, ...patch }
        : active,
    );
  }
  const stored = title === original ? base.title : editedTitle(title, resolved);
  const disabled = c.busy || c.locked || !!c.recovery || !title.trim() || stored.length > 500;
  const save = () => {
    if (!disabled) void c.perform(() => c.saveInline(stored, body));
  };
  return (
    <div
      className="mw-inline-editor"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (composing(e.nativeEvent)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          c.setInlineEdit(undefined);
        }
        if (e.key === 'Enter' && !e.shiftKey && !(e.target as HTMLElement)?.closest?.('button')) {
          e.preventDefault();
          if (!e.repeat) save();
        }
      }}
    >
      {number && <strong className="mw-paper-number">{number}</strong>}
      <input
        autoFocus
        aria-label={c.t('nodeTitle')}
        value={title}
        onChange={(e) => update({ draftTitle: e.target.value })}
      />
      {c.originalTableText(base.id) && (
        <small className="mw-original-table-hint">{c.t('originalTableEditHint')}</small>
      )}
      <textarea
        aria-label={c.t('body')}
        rows={4}
        value={body}
        onChange={(e) => update({ draftBody: e.target.value })}
      />
      <footer>
        <button className="mw-primary" disabled={disabled} onClick={save}>
          {c.t('saveEnter')}
        </button>
        <button onClick={() => c.setInlineEdit(undefined)}>{c.t('cancelEsc')}</button>
      </footer>
    </div>
  );
}

export function PaperTextEditor({ editor: c, heading }: WithEditor & { heading?: NumberedTitle }) {
  const base = c.inlineEdit!;
  const part =
    base.paragraph === undefined ? undefined : naturalParagraphs(base.body)[base.paragraph - 1];
  const prefix = heading?.sourcePrefix ?? '';
  const original =
    part?.text ?? (base.title.startsWith(prefix) ? base.title.slice(prefix.length) : base.title);
  const text = (part ? base.draftBody : base.draftTitle) ?? original;
  const title = part || text === original ? base.title : editedTitle(text, heading);
  const body = part ? base.body.slice(0, part.start) + text + base.body.slice(part.end) : base.body;
  return (
    <InPlaceEditor
      editor={c}
      nodeId={base.id}
      submitKey="Enter"
      label={c.t(part ? 'body' : 'nodeTitle')}
      value={text}
      prefix={part ? undefined : heading?.prefix}
      disabled={c.busy || c.locked || !!c.recovery}
      invalid={(!part && !text.trim()) || title.length > 500}
      onChange={(value) =>
        c.setInlineEdit((active) =>
          active?.path === base.path &&
          active.documentId === base.documentId &&
          active.id === base.id &&
          active.paragraph === base.paragraph
            ? {
                ...active,
                ...(part ? { draftBody: value } : { draftTitle: value.replace(/[\r\n]+/g, ' ') }),
              }
            : active,
        )
      }
      onCancel={() => c.setInlineEdit(undefined)}
      onSubmit={() => void c.perform(() => c.saveInline(title, body))}
    >
      {part && c.originalTableText(base.id) && (
        <small className="mw-original-table-hint">{c.t('originalTableEditHint')}</small>
      )}
    </InPlaceEditor>
  );
}

export function MapEditCard({ editor: c }: WithEditor) {
  const card = useRef<HTMLDivElement>(null);
  const id = c.inlineEdit!.id;
  useLayoutEffect(() => {
    const el = card.current,
      board = c.board.current,
      wrap = el?.parentElement;
    const node = board?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
    if (!board || !el || !wrap || !node) return;
    function position() {
      const at = node!.getBoundingClientRect(),
        bounds = wrap!.getBoundingClientRect();
      const inset = styleTokens.space.small;
      el!.style.left =
        Math.max(inset, Math.min(at.left - bounds.left, bounds.width - el!.offsetWidth - inset)) +
        'px';
      el!.style.top =
        Math.max(inset, Math.min(at.top - bounds.top, bounds.height - el!.offsetHeight - inset)) +
        'px';
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(wrap);
    observer.observe(el);
    board.addEventListener('scroll', position);
    return () => {
      observer.disconnect();
      board.removeEventListener('scroll', position);
    };
  }, [id, c.layout, c.zoom]);
  return (
    <div className="mw-map-edit-card" ref={card}>
      <InlineEditor editor={c} />
    </div>
  );
}
