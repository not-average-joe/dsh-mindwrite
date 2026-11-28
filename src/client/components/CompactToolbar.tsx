import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Button, Pill } from '@deepseek-ai/dsh-client-ui-primitives';
import { composing, modifierKey } from '../keyboard.ts';
import { DocumentProfile } from './DocumentProfile.tsx';
import { documentTypes, profileLabel } from '../../document-profile.ts';
import { Icon, type IconName } from './Icon.tsx';
import { ChapterDirectory } from './ChapterDirectory.tsx';
import { ChapterSelection } from './ChapterSelection.tsx';
import { ActionButton, type WithEditor } from './toolbar.tsx';

const moreIcons = {
  actions: 'selection',
  editBodyNote: 'edit',
  undo: 'undo',
  redo: 'redo',
  pasteTree: 'paste',
  searchLabel: 'search',
  fullscreen: 'fit',
  locate: 'locate',
  allChapters: 'list',
  focusChapter: 'map',
  health: 'check',
  revisionTable: 'comparison',
  aiReviewHistory: 'history',
  saveAs: 'copy',
  importDraft: 'import',
  settings: 'settings',
  keyboard: 'help',
} as const satisfies Record<string, IconName>;

function MenuAction(
  props: React.ComponentProps<typeof ActionButton> & {
    label: keyof typeof moreIcons;
    shortcut?: string;
  },
) {
  const { shortcut, action, ...button } = props;
  const run =
    props.label === 'settings'
      ? action
      : () => {
          props.editor.commitSuspendedTitleEdit();
          return action();
        };
  return (
    <ActionButton
      {...button}
      action={run}
      icon={
        <>
          <Icon name={moreIcons[props.label]} />
          <span>{props.editor.t(props.label)}</span>
          {shortcut && <kbd>{shortcut}</kbd>}
        </>
      }
    />
  );
}

export function CompactToolbar({
  editor: c,
  onFocusDock,
}: WithEditor & { onFocusDock: () => void }) {
  const header = useRef<HTMLElement>(null);
  const moreMenu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (c.menu) moreMenu.current?.focus?.({ preventScroll: true });
  }, [c.menu]);
  useEffect(() => {
    if (!c.menu && c.drawer !== 'profile') return;
    const close = (event: PointerEvent) => {
      if (!header.current?.contains(event.target as Node)) {
        const wasMenu = c.menu;
        c.setMenu(false);
        if (wasMenu && !(event.target as HTMLElement | null)?.closest?.('.mw-title-input'))
          c.commitSuspendedTitleEdit();
        if (c.drawer === 'profile') c.openDrawer(null);
      }
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [c.menu, c.drawer]);
  const files = new Map(c.files.map((file) => [file.path, file.title]));
  if (c.snapshot) files.set(c.snapshot.path, c.snapshot.root.title);
  const hasContent = c.navigation.hasContent;
  const moreButton = useRef<HTMLButtonElement>(null);
  const mod = modifierKey();
  return (
    <header className="mw-topbar" ref={header}>
      <div className="mw-topbar-main">
        <span className="mw-file-picker">
          <span aria-hidden="true">{c.snapshot?.root.title ?? c.t('file')}</span>
          <Icon name="down" />
          <select
            aria-label={c.t('file')}
            title={c.snapshot?.root.title ?? c.t('file')}
            value={c.snapshot?.path ?? ''}
            disabled={c.locked}
            onChange={(event) => {
              const value = event.target.value;
              if (value === ':new') void c.startFromEmpty('new');
              else void c.perform(() => c.selectDocument(value));
            }}
          >
            <option value="" disabled>
              {c.t('file')}
            </option>
            {[...files].map(([path, title]) => (
              <option key={path} value={path}>
                {title}
              </option>
            ))}
            <option value=":new">{c.t('new')}</option>
          </select>
        </span>
        {c.snapshot && (
          <span className="mw-profile-switch">
            <select
              aria-label={c.t('documentType')}
              title={c.t('sameNumbering')}
              value={c.profile.type}
              disabled={c.busy || c.locked}
              onChange={(e) => {
                const type = documentTypes.find((t) => t === e.target.value);
                if (type)
                  void c.perform(async () => {
                    await c.setDocumentProfile(type, c.scheme, c.pageStyle);
                    c.setNotice(c.t('sameNumbering'));
                  });
              }}
            >
              {documentTypes.map((t) => (
                <option key={t} value={t}>
                  {profileLabel(
                    t,
                    c.snapshot!.root.title,
                    c.language.startsWith('zh') ? 'zh' : 'en',
                  )}
                </option>
              ))}
            </select>
            <Pill
              className="mw-profile-tag"
              aria-label={c.t('documentProfile')}
              title={c.t('documentProfile')}
              aria-expanded={c.drawer === 'profile'}
              disabled={c.locked}
              onClick={() => c.openDrawer(c.drawer === 'profile' ? null : 'profile')}
            >
              <Icon name="down" />
              <span className="mw-scheme-label">
                {' '}
                ·{' '}
                {c.scheme === 'none'
                  ? c.t('none')
                  : c.scheme === 'heading'
                    ? '一、（一）'
                    : c.scheme === 'decimal'
                      ? '1 / 1.1'
                      : c.t('chapterArticle')}
              </span>
            </Pill>
          </span>
        )}
        {c.snapshot && c.drawer === 'profile' && (
          <DocumentProfile editor={c} key={c.snapshot.path} />
        )}
        {(c.locked || c.aiReviewCount > 0) && (
          <button type="button" className="mw-top-status" onClick={onFocusDock}>
            {c.locked
              ? [
                  c.t('busyState'),
                  c.progress &&
                    c.progress.batch.entries.length +
                      c.progress.unchanged.length +
                      '/' +
                      c.activeIds.length,
                ]
                  .filter(Boolean)
                  .join(' ')
              : c.t('pendingAi').replace('{n}', String(c.aiReviewCount))}
          </button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="mw-ghost"
          disabled={!hasContent || c.busy}
          onClick={() =>
            void c.perform(async () => {
              c.setExportFilename(c.snapshot!.root.title);
              c.openDrawer(c.drawer === 'export-formats' ? null : 'export-formats');
            })
          }
        >
          {c.t('export')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          ref={moreButton}
          className="mw-more-trigger"
          aria-label={c.t('more')}
          title={c.t('more')}
          aria-expanded={c.menu}
          onPointerDown={() => {
            if (!c.menu) c.captureTitleEdit();
          }}
          onClick={() => {
            if (c.menu) {
              c.setMenu(false);
              c.restoreTitleEdit();
            } else c.setMenu(true);
          }}
        >
          <Icon name="more" />
        </Button>
      </div>
      <div className="mw-topbar-navigation">
        <nav className="mw-view-switch mw-segments" aria-label={c.t('document')}>
          {(['outline', 'map', 'preview'] as const).map((view) => (
            <button
              key={view}
              aria-pressed={c.view === view}
              disabled={!hasContent && !(view === 'preview' && c.aiReviewCount)}
              onClick={() =>
                void c.perform(async () => {
                  c.commitSuspendedTitleEdit();
                  await c.flush();
                  c.setView(view);
                  if (c.drawer !== 'ai-review') c.openDrawer(null);
                })
              }
            >
              {c.t(view)}
            </button>
          ))}
        </nav>
        <ChapterDirectory key={c.snapshot?.id} editor={c} />
        {c.snapshot && <ChapterSelection key={c.snapshot?.path} editor={c} />}
        <Button
          variant="ghost"
          size="sm"
          className="mw-help-trigger"
          aria-label={c.t('keyboard')}
          title={c.t('keyboard')}
          aria-haspopup="dialog"
          onClick={(e) => c.openHelp(e.currentTarget)}
        >
          <Icon name="help" />
        </Button>
      </div>
      {c.menu && (
        <div
          className="mw-more-menu"
          role="dialog"
          aria-label={c.t('more')}
          ref={moreMenu}
          tabIndex={-1}
          onKeyDown={(e) => {
            if (composing(e.nativeEvent)) return;
            if (e.key === 'Escape') {
              e.stopPropagation();
              e.preventDefault();
              c.setMenu(false);
              if (!c.restoreTitleEdit()) moreButton.current?.focus?.({ preventScroll: true });
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              const items = [
                ...(moreMenu.current?.querySelectorAll<HTMLElement>(
                  'button:not(:disabled), summary',
                ) ?? []),
              ].filter((el) => el.tagName === 'SUMMARY' || !el.closest('details:not([open])'));
              if (!items.length) return;
              e.stopPropagation();
              e.preventDefault();
              const idx = items.indexOf(document.activeElement as HTMLElement);
              const step = e.key === 'ArrowDown' ? 1 : -1;
              const next =
                idx < 0
                  ? step > 0
                    ? 0
                    : items.length - 1
                  : (idx + step + items.length) % items.length;
              items[next].focus({ preventScroll: true });
            }
          }}
        >
          {c.snapshot && (
            <div role="group">
              <MenuAction
                editor={c}
                label="actions"
                disabled={c.locked}
                action={() => {
                  c.openDrawer('actions');
                }}
              />
              <MenuAction
                editor={c}
                label="editBodyNote"
                disabled={!c.selected}
                action={() => {
                  if (c.view === 'outline') {
                    c.setOutlineEditing(c.selected!.id);
                    c.openDrawer(null);
                  } else {
                    c.setView('map');
                    c.openDrawer('edit');
                  }
                }}
              />

              <MenuAction
                editor={c}
                queueable
                shortcut={mod + '+Z'}
                label="undo"
                disabled={!c.snapshot.canUndo || c.locked}
                action={() => c.history()}
              />
              <MenuAction
                editor={c}
                queueable
                shortcut={mod + '+Shift+Z'}
                label="redo"
                disabled={!c.snapshot.canRedo || c.locked}
                action={() => c.history(true)}
              />
              {c.snapshot.historyLimited && <small>{c.t('historyLimited')}</small>}
              <MenuAction
                editor={c}
                label="pasteTree"
                disabled={c.locked}
                action={() => {
                  if (!c.selected) c.setSelection([c.snapshot!.root.id]);
                  c.openDrawer('paste');
                }}
              />
              <MenuAction
                editor={c}
                shortcut={mod + '+F'}
                label="searchLabel"
                action={() => {
                  c.setMenu(false);
                  c.setSearchOpen(true);
                }}
              />
              <MenuAction
                editor={c}
                label="fullscreen"
                action={() => {
                  c.setMenu(false);
                  c.fullscreen();
                }}
              />
              <details>
                <summary>
                  <Icon name="right" />
                  <span>{c.t('navigation')}</span>
                  <Icon name="down" />
                </summary>
                <MenuAction
                  editor={c}
                  label="locate"
                  disabled={!c.selected}
                  action={() => {
                    c.setMenu(false);
                    c.locateSelection();
                  }}
                />
                {c.view === 'map' && (
                  <>
                    <MenuAction
                      editor={c}
                      label={c.navigation.focused ? 'allChapters' : 'focusChapter'}
                      action={() => {
                        const next = c.navigation.focused ? 'all' : 'chapter';
                        if (next === 'chapter' && c.navigation.chapter) {
                          c.navigation.expandChapter(c.navigation.chapter);
                          c.focusNode(c.navigation.chapter);
                        }
                        c.navigation.setFocusMode(next);
                        c.setMenu(false);
                      }}
                    />
                  </>
                )}
              </details>
            </div>
          )}
          {c.snapshot && (
            <div role="group">
              <MenuAction editor={c} label="health" action={() => c.openDrawer('health')} />
              <MenuAction editor={c} label="revisionTable" action={c.reviewRevisions} />
              <MenuAction
                editor={c}
                label="aiReviewHistory"
                action={() => c.openDrawer('ai-history')}
              />
              <MenuAction editor={c} label="saveAs" action={c.saveAs} />
            </div>
          )}
          <div role="group">
            <MenuAction
              editor={c}
              label="importDraft"
              disabled={c.locked}
              action={() => {
                c.setMenu(false);
                c.inputFile.current?.click();
              }}
            />
            <MenuAction editor={c} label="settings" action={() => c.openDrawer('settings')} />
            <MenuAction
              editor={c}
              label="keyboard"
              shortcut="?"
              action={() => c.openHelp(moreButton.current)}
            />
          </div>
        </div>
      )}
    </header>
  );
}
