import React, { useId } from 'react';
import { Icon } from './Icon.tsx';
import { ActionButton, type WithEditor } from './toolbar.tsx';

const cards = [
  { value: 'docx', name: 'Word', icon: 'wordFile', detail: 'wordCardDetail' },
  { value: 'pdf', name: 'PDF', icon: 'pdfFile', detail: 'pdfCardDetail' },
  { value: 'md', name: 'Markdown', icon: 'markdownFile', detail: 'mdCardDetail' },
  { value: 'revisions', name: 'revisionTable', icon: 'comparison', detail: 'revisionsCardDetail' },
  { value: 'text', name: 'copyPlainText', icon: 'copy', detail: 'textCardDetail' },
] as const;

function SourcePicker({ editor: c }: WithEditor) {
  return (
    <label className="mw-source-picker">
      <span className="mw-source-control">
        <input
          type="file"
          aria-label={c.t('chooseWordSource')}
          title={c.exportSource?.name ?? c.t('chooseWordSource')}
          accept=".docx"
          disabled={c.busy}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            if (file) c.setExportSource(file);
            e.currentTarget.value = '';
          }}
        />
        <span className="mw-source-browse" aria-hidden="true">
          {c.t('chooseWordSource')}
        </span>
        <bdi aria-hidden="true">{c.exportSource?.name ?? c.t('noSourceChosen')}</bdi>
      </span>
    </label>
  );
}

export function ExportFormats({ editor: c }: WithEditor) {
  const group = useId();
  const card = c.exportCard;
  const review = c.exportReview;
  const prompt = c.sourcePrompt;
  const receipt = c.exportReceipt;
  const baselineOnly =
    prompt && 'sourceChanged' in prompt && (prompt.sourceMissing || prompt.sourceUnavailable);
  const wordLayout = card === 'docx' || card === 'pdf';
  return (
    <aside className="mw-drawer mw-export-formats" aria-label={c.t('export')}>
      <div className="mw-drawer-heading">
        <strong>{c.t(receipt ? 'exportComplete' : 'chooseFormat')}</strong>
        <button aria-label={c.t('close')} onClick={() => c.openDrawer(null)}>
          <Icon name="close" />
        </button>
      </div>
      {receipt ? (
        <div className="mw-drawer-content mw-export-receipt" role="status">
          {receipt.fallbacks && (
            <p className="mw-export-preserved">
              <Icon name="check" />{' '}
              {c.t(
                receipt.fallbacks.some((item) => item.kind !== 'structure')
                  ? 'preservedElsewhere'
                  : 'originalPreserved',
              )}
            </p>
          )}
          {!!receipt.fallbacks?.length && (
            <>
              <p>
                {c
                  .t(
                    receipt.fallbacks.every((item) => item.kind === 'structure')
                      ? 'preservedWithFallbacks'
                      : 'fallbackLocations',
                  )
                  .replace('{n}', String(receipt.fallbacks.length))}
              </p>
              <ul>
                {receipt.fallbacks.map((item, index) => (
                  <li key={index}>
                    <button onClick={() => c.locateExportFallback(item)}>
                      <Icon name="locate" />
                      <span>
                        {c.labels.get(item.nodeId) ?? c.snapshot?.root.title}
                        {!!item.paragraph &&
                          ' · ' + c.t('paragraphNumber').replace('{n}', String(item.paragraph))}
                        <small>{item.reason}</small>
                      </span>
                      <span className="mw-export-locate">
                        {c.t('locateFallback')} <Icon name="right" />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!!receipt.missingFonts?.length && (
            <p>
              <Icon name="warning" />{' '}
              {c
                .t('pdfMissingFonts')
                .replace(
                  '{fonts}',
                  receipt.missingFonts.join(c.language.startsWith('zh') ? '、' : ', '),
                )}
            </p>
          )}
          <p className="mw-muted">
            {c.t('exportHint')}
            <bdi className="mw-saved-filename">{receipt.filename}</bdi>
          </p>
          <button type="button" onClick={c.backToExportOptions}>
            {c.t('exportAnother')}
          </button>
        </div>
      ) : prompt && review ? (
        <>
          <div className="mw-drawer-content" role="status">
            {'sourceRequired' in prompt ? (
              <>
                <h3>{c.t('recoverSourceTitle')}</h3>
                <p>{c.t('recoverSourceDetail')}</p>
                <SourcePicker editor={c} />
              </>
            ) : (
              <>
                <h3>
                  {c.t(
                    prompt.sourceUnavailable
                      ? 'sourceUnavailable'
                      : prompt.sourceMissing
                        ? 'sourceMissing'
                        : 'sourceChanged',
                  )}
                </h3>
                <p>{c.t(baselineOnly ? 'sourceMissingDetail' : 'sourceChangedDetail')}</p>
              </>
            )}
          </div>
          <div className="mw-drawer-footer">
            {'sourceRequired' in prompt ? (
              <ActionButton
                editor={c}
                label="continueExport"
                className="mw-primary"
                disabled={!c.exportSource}
                action={() => c.completeExport(review.format, review)}
              />
            ) : (
              <>
                {!baselineOnly && (
                  <ActionButton
                    editor={c}
                    label="useNewSource"
                    className="mw-primary"
                    action={() =>
                      c.completeExport(review.format, review, c.exportFilename, 'realign')
                    }
                  />
                )}
                <ActionButton
                  editor={c}
                  label="useImportBaseline"
                  action={() =>
                    c.completeExport(review.format, review, c.exportFilename, 'baseline')
                  }
                />
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="mw-drawer-content">
            <fieldset className="mw-format-grid" aria-label={c.t('chooseFormat')} disabled={c.busy}>
              {cards.map(({ value, name, icon, detail }) => {
                const title =
                  name === 'revisionTable' || name === 'copyPlainText' ? c.t(name) : name;
                return (
                  <label key={value} className="mw-format-card" data-selected={value === card}>
                    <input
                      type="radio"
                      name={group}
                      value={value}
                      aria-label={title}
                      checked={value === card}
                      onChange={() => c.chooseExportCard(value)}
                    />
                    <Icon name={icon} />
                    <span>
                      <strong>{title}</strong>
                      <small>{c.t(detail)}</small>
                    </span>
                  </label>
                );
              })}
            </fieldset>
            {wordLayout && (
              <div className="mw-format-options">
                {c.hasOriginalWord ? (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        disabled={c.busy}
                        checked={c.preserveOriginal}
                        onChange={(e) => c.setPreserveOriginal(e.target.checked)}
                      />
                      {c.t('preserveOriginal')}
                    </label>
                    {card === 'docx' && (
                      <label>
                        <input
                          type="checkbox"
                          disabled={!c.preserveOriginal || c.busy}
                          checked={c.preserveOriginal && c.trackChanges}
                          onChange={(e) => c.setTrackChanges(e.target.checked)}
                        />
                        {c.t('trackWordChanges')}
                      </label>
                    )}
                    {c.preserveOriginal && c.snapshot?.sourceFile?.location === 'upload' && (
                      <details className="mw-optional-source">
                        <summary>
                          <Icon name="right" />
                          {c.exportSource ? (
                            <span>
                              {c.t('selectedCheckSource')} · <bdi>{c.exportSource.name}</bdi>
                            </span>
                          ) : (
                            c.t('checkUploadedSource')
                          )}
                        </summary>
                        <SourcePicker editor={c} />
                        {c.exportSource && (
                          <button
                            type="button"
                            disabled={c.busy}
                            onClick={() => c.setExportSource(undefined)}
                          >
                            {c.t('useSavedCopy')}
                          </button>
                        )}
                      </details>
                    )}
                  </>
                ) : null}
                {(!c.hasOriginalWord || !c.preserveOriginal) && <p>{c.t('usePluginLayout')}</p>}
              </div>
            )}
            {card === 'revisions' && (
              <div className="mw-format-options">
                <label>
                  <input
                    type="checkbox"
                    checked={c.onlyChanges}
                    onChange={(e) => c.setOnlyChanges(e.target.checked)}
                  />
                  {c.t('allChanges')}
                </label>
              </div>
            )}
            {card !== 'text' && (
              <label className="mw-export-filename">
                {c.t('filename')}
                <input
                  aria-label={c.t('filename')}
                  disabled={c.busy}
                  value={c.exportFilename}
                  onChange={(e) => c.setExportFilename(e.target.value)}
                />
                {c.hasOriginalWord && wordLayout && <small>{c.t('saveNewFile')}</small>}
              </label>
            )}
            {card !== 'revisions' && <p className="mw-muted">{c.t('notesExportHint')}</p>}
          </div>
          <div className="mw-drawer-footer">
            <ActionButton
              editor={c}
              className="mw-primary"
              label={
                card === 'text'
                  ? 'copyPlainText'
                  : card === 'docx'
                    ? 'saveWord'
                    : card === 'pdf'
                      ? 'savePdf'
                      : card === 'md'
                        ? 'saveMarkdown'
                        : 'exportRevisionTable'
              }
              disabled={card !== 'text' && !c.exportFilename.trim()}
              action={() =>
                card === 'revisions' ? c.exportRevisions(c.exportFilename) : c.reviewExport(card)
              }
            />
          </div>
        </>
      )}
    </aside>
  );
}
