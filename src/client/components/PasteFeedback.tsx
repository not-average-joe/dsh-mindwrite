import React, { useState } from 'react';
import { composing } from '../keyboard.ts';
import { ActionButton, type WithEditor } from './toolbar.tsx';
import { Icon } from './Icon.tsx';

function SectionCard({ editor: c, name, initial }: WithEditor & { name: string; initial: string }) {
  const [title, setTitle] = useState(''),
    [body, setBody] = useState(initial);
  const disabled = !title.trim() || c.busy || c.locked || !!c.recovery;
  return (
    <form
      className="mw-inline-editor mw-paste-card"
      aria-label={c.t('pasteAsSection')}
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled)
          void c.perform(async () => {
            await c.savePasteSection(title.trim(), body);
          });
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (composing(e.nativeEvent)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          c.dismissPaste();
        }
        if (e.key === 'Enter' && !e.shiftKey && e.target instanceof HTMLTextAreaElement) {
          e.preventDefault();
          if (!e.repeat) e.currentTarget.requestSubmit();
        }
      }}
    >
      <strong>{c.t('pasteSectionOf').replace('{title}', () => name)}</strong>
      <label>
        {c.t('nodeTitle')}
        <input
          autoFocus
          required
          maxLength={500}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        {c.t('body')}
        <textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <footer>
        <button className="mw-primary" type="submit" disabled={disabled}>
          {c.t('saveEnter')}
        </button>
        <button type="button" onClick={c.dismissPaste}>
          {c.t('cancelEsc')}
        </button>
      </footer>
    </form>
  );
}
export function PasteFeedback({ editor: c }: WithEditor) {
  const f = c.pasteFeedback;
  if (!f || (f.stage !== 'section' && f.stage !== 'review')) return null;
  if (f.stage === 'section')
    return <SectionCard key={f.token} editor={c} name={f.at.name} initial={f.text} />;
  return (
    <div role="status" className="mw-notice mw-paste-notice">
      <span>{c.t('pastePending').replace('{n}', String(f.count))}</span>
      <ActionButton
        key={f.consent}
        editor={c}
        label="pasteReview"
        className="mw-primary"
        autoFocus
        action={() => c.reviewPaste(false)}
      />
      <ActionButton editor={c} label="pasteAnyway" action={() => c.reviewPaste(true)} />
      <button type="button" aria-label={c.t('close')} onClick={c.dismissPaste}>
        <Icon name="close" />
      </button>
    </div>
  );
}
