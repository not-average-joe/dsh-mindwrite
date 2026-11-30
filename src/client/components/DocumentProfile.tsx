import React, { useState } from 'react';
import {
  documentTypes,
  typeOptions,
  numberingSchemes,
  presets,
  schemeExamples,
  type PageStyle,
} from '../../document-profile.ts';
import { makeNode } from '../../model.ts';
import { compose } from '../../format.ts';
import { Icon } from './Icon.tsx';
import type { WithEditor } from './toolbar.tsx';

export function DocumentProfile({ editor: c }: WithEditor) {
  const [type, setType] = useState(c.profile.type);
  const [authorScheme, setAuthorScheme] = useState(c.scheme);
  const [usePreset, setUsePreset] = useState(false);
  const scheme = usePreset ? presets[type].scheme : authorScheme;
  const [layout, setLayout] = useState<PageStyle>(c.pageStyle);
  const language = c.language.startsWith('zh') ? 'zh' : 'en';
  const root = c.snapshot!.root;
  const previewRoot = React.useMemo(() => {
    const section = root.children.find((n) => n.kind !== 'preamble');
    if (section) return { ...root, children: [section] };
    return makeNode({
      title: root.title,
      children: [
        {
          title: language === 'zh' ? '一级小节' : 'Section',
          children: [{ title: language === 'zh' ? '二级小节' : 'Subsection' }],
        },
      ],
    });
  }, [root, language]);
  const sections = compose(previewRoot, { ...c.profile, scheme });
  const preview = sections.slice(1, 3);
  const sample =
    (sections.find((p) => p.body.trim())?.body || '').trim().split(/[，。；！？\r\n]/u)[0] ||
    c.t('previewParagraph');
  const options = (key: typeof scheme) =>
    key === 'official' ? c.t('chapterArticle') : key === 'none' ? c.t('none') : schemeExamples[key];
  return (
    <section
      className="mw-profile-panel"
      role="dialog"
      aria-label={c.t('documentProfile')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          c.openDrawer(null);
        }
      }}
    >
      <fieldset>
        <legend>
          <span>{c.t('documentType')}</span>
        </legend>
        <div className="mw-profile-grid">
          {documentTypes.map((t) => (
            <button
              key={t}
              aria-pressed={t === type}
              onClick={() => {
                if (t === type) return;
                setType(t);
                setUsePreset(t !== c.profile.type);
                setLayout(t === c.profile.type ? c.pageStyle : presets[t].layout);
              }}
            >
              {language === 'zh' ? typeOptions[t] : presets[t].en}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>{c.t('scheme')}</legend>
        <div className="mw-profile-grid">
          {numberingSchemes.map((s) => (
            <button
              key={s}
              aria-pressed={s === scheme}
              onClick={() => {
                setAuthorScheme(s);
                setUsePreset(false);
              }}
            >
              {options(s)}
            </button>
          ))}
        </div>
        {type !== c.profile.type && scheme === c.scheme && (
          <small role="status">{c.t('sameNumbering')}</small>
        )}
        {usePreset && scheme !== authorScheme && (
          <div className="mw-import-counts" role="status">
            <p>
              {c
                .t('numberingChange')
                .replace('{from}', options(authorScheme))
                .replace('{to}', options(scheme))}
            </p>
            <button onClick={() => setUsePreset(false)}>
              {c.t('keepNumbering').replace('{scheme}', options(authorScheme))}
            </button>
          </div>
        )}
      </fieldset>
      <fieldset>
        <legend>{c.t('pageStyle')}</legend>
        <div className="mw-profile-grid">
          {(['standard', 'official'] as const).map((s) => (
            <button
              key={s}
              className="mw-layout-choice"
              aria-pressed={s === layout}
              onClick={() => setLayout(s)}
            >
              <span>{c.t(s === 'standard' ? 'standardPage' : 'officialPage')}</span>
              <small>{c.t(s === 'standard' ? 'standardPageDetail' : 'officialPageDetail')}</small>
            </button>
          ))}
        </div>
      </fieldset>
      <strong>{c.t('livePreview')}</strong>
      <div className="mw-profile-preview" data-layout={layout}>
        {preview.length ? (
          preview.map((p) => (
            <div key={p.id} data-depth={p.depth}>
              {p.heading}
            </div>
          ))
        ) : (
          <div>{c.snapshot!.root.title}</div>
        )}
        <p>{sample}</p>
      </div>
      <footer>
        <button onClick={() => c.openDrawer(null)}>{c.t('cancel')}</button>
        <button
          className="mw-primary"
          disabled={c.busy || c.locked}
          onClick={() => void c.perform(() => c.setDocumentProfile(type, scheme, layout))}
        >
          {c.t('applyProfile')}
        </button>
      </footer>
    </section>
  );
}

export function OriginalNumberingNotice({ editor: c }: WithEditor) {
  const issue = c.snapshot?.originalNumbering?.irregular;
  if (!issue) return null;
  return (
    <aside className="mw-original-warning" role="status">
      <Icon name="warning" />
      <span>
        {c.t('originalIrregular')}（{issue}） · {c.t('originalRetained')}
      </span>
      <button
        type="button"
        disabled={c.busy || c.locked}
        onClick={() => {
          // This button disappears after renumbering. Keep the next undo keystroke in the editor.
          c.editorElement.current?.focus({ preventScroll: true });
          void c.perform(() => c.updateOriginalNumbering('original-renumber'));
        }}
      >
        {c.t('renumberOriginal')}
      </button>
    </aside>
  );
}

export function OriginalProfile({ editor: c }: WithEditor) {
  const snapshot = c.snapshot!;
  const levels = snapshot.originalNumbering!.levels;
  const samples = levels.some((s) => s.trim())
    ? levels.map((s) => s.trim() || c.t('none')).join(' → ')
    : '';
  return (
    <section
      role="dialog"
      aria-label={c.t('originalMode')}
      className="mw-profile-panel mw-original-profile"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          c.openDrawer(null);
        }
      }}
    >
      <header>
        <strong>{c.t('originalMode')}</strong>
        <button type="button" aria-label={c.t('close')} onClick={() => c.openDrawer(null)}>
          <Icon name="close" />
        </button>
      </header>
      <dl>
        <dt>{c.t('scheme')}</dt>
        <dd>{samples ? c.t('continueNumbering') + ' · ' + samples : c.t('originalNoNumber')}</dd>
        <dt>{c.t('documentType')}</dt>
        <dd>{c.t('originalGenericGuide')}</dd>
        <dt>{c.t('pageStyle')}</dt>
        <dd>{c.t('originalPageStyle')}</dd>
        {snapshot.sourceFile && (
          <>
            <dt>
              {c.t(snapshot.sourceFile.location === 'upload' ? 'originalUpload' : 'originalSource')}
            </dt>
            <dd>
              <bdi>{snapshot.sourceFile.path}</bdi>
            </dd>
          </>
        )}
      </dl>
      <div className="mw-original-convert">
        <p>{c.t(c.hasOriginalWord ? 'convertWordWarning' : 'convertWarning')}</p>
        <button
          type="button"
          className="mw-primary"
          disabled={c.locked || c.busy}
          onClick={() => void c.perform(() => c.updateOriginalNumbering('original-convert'))}
        >
          {c.t('convertOriginal')}
        </button>
      </div>
    </section>
  );
}
