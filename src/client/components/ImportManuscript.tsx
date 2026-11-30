import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { en, zh } from '../../locales.ts';
import type { ImportMode } from '../../import.ts';
import { useEditorStyle } from '../editor-style.ts';
import type { WithEditor } from './toolbar.tsx';
import { Icon } from './Icon.tsx';

export function ImportManuscript({
  path,
  language,
  onImport,
  onClose,
}: {
  path: string;
  language: string;
  onImport: (mode: ImportMode) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const group = useId();
  const [mode, setMode] = useState<ImportMode>('original');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [style] = useEditorStyle();
  const copy = language.startsWith('zh') ? zh : en;
  const filename = path.split(/[/\\]/u).at(-1);
  const format = /\.docx$/iu.test(path) ? 'Word' : 'Markdown';
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  async function submit() {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      await onImport(mode);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setPending(false);
    }
  }
  function cancel() {
    if (!pending) onClose();
  }
  return (
    <dialog
      ref={dialog}
      className="mw-import-dialog"
      data-mw-style={style}
      data-shortcut-modal="mindwrite.import"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <header>
          <h2 id={titleId}>{copy.importManuscript.replace('{format}', format)}</h2>
          <button type="button" aria-label={copy.close} disabled={pending} onClick={cancel}>
            <Icon name="close" />
          </button>
        </header>
        <p className="mw-import-intro">{copy.originalUnchanged.replace('{format}', format)}</p>
        <div className="mw-import-source">
          <Icon name="note" />
          <div>
            <strong>{filename}</strong>
            {path !== filename && <small>{path}</small>}
          </div>
        </div>
        <fieldset disabled={pending} aria-label={copy.chooseImportMode}>
          {(['original', 'smart'] as const).map((value) => (
            <label className="mw-import-option" key={value} data-checked={mode === value}>
              <input
                type="radio"
                name={group}
                value={value}
                checked={mode === value}
                aria-label={value === 'original' ? copy.importOriginal : copy.importSmart}
                onChange={() => setMode(value)}
                autoFocus={value === 'original'}
              />
              <span>
                <strong>{value === 'original' ? copy.importOriginal : copy.importSmart}</strong>
                {value === 'original' && <small>{copy.importDefault}</small>}
                <span>
                  {value === 'original'
                    ? format === 'Word'
                      ? copy.importOriginalWordDetail
                      : copy.importOriginalDetail
                    : copy.importSmartDetail}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <footer>
          <small>{copy.importOneWayHint}</small>
          <button type="button" onClick={cancel} disabled={pending}>
            {copy.cancel}
          </button>
          <button type="submit" className="mw-primary" disabled={pending}>
            {copy.confirmImport}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export function ImportFilePicker({ editor: c }: WithEditor) {
  const file = c.pendingImportFile;
  return (
    <>
      <input
        type="file"
        ref={c.inputFile}
        accept=".md,.docx"
        hidden
        onChange={(e) => {
          c.setPendingImportFile(e.target.files?.[0]);
          e.currentTarget.value = '';
        }}
      />
      {file && (
        <ImportManuscript
          path={file.webkitRelativePath || file.name}
          language={c.language}
          onClose={() => c.setPendingImportFile(undefined)}
          onImport={(mode) => c.importFile(file, mode)}
        />
      )}
    </>
  );
}
