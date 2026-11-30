import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Button, Pill } from '@deepseek-ai/dsh-client-ui-primitives';
import { composing, modifierKey } from '../keyboard.ts';
import { DocumentProfile, OriginalProfile } from './DocumentProfile.tsx';
import { documentTypes, profileLabel } from '../../document-profile.ts';
import { Icon, type IconName } from './Icon.tsx';
import { ChoiceMenu } from './ChoiceMenu.tsx';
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

function DocumentTypeMenu({ editor: c }: WithEditor) {
  const label = (type: (typeof documentTypes)[number]) =>
    profileLabel(type, c.snapshot!.root.title, c.language.startsWith('zh') ? 'zh' : 'en');
  return (
    <ChoiceMenu
      kind="type"
      ariaLabel={c.t('documentType') + ' · ' + label(c.profile.type)}
      menuLabel={c.t('documentType')}
      title={c.t('sameNumbering')}
      value={c.profile.type}
      options={documentTypes.map((value) => ({ value, label: label(value) }))}
      disabled={c.locked || c.busy}
      onOpen={() => {
        c.setMenu(false);
        if (c.drawer === 'profile') c.openDrawer(null);
      }}
      onSelect={(type) =>
        void c.perform(async () => {
          await c.setDocumentProfile(type, c.scheme, c.pageStyle);
          c.setNotice(c.t('sameNumbering'));
        })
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
  const files = new Map<string, { title: string; pending: number }>(
    c.files.map((file) => [file.path, { title: file.title, pending: file.pending ?? 0 }]),
  );
  if (c.snapshot)
    files.set(c.snapshot.path, {
      title: c.snapshot.root.title,
      pending: c.aiReviewCount,
    });
  const fileEntries = [...files];
  const hasContent = c.navigation.hasContent;
  const moreButton = useRef<HTMLButtonElement>(null);
  const mod = modifierKey();
  return (
    <header className="mw-topbar" ref={header}>
      <div className="mw-topbar-main">
        <ChoiceMenu
          kind="file"
          menuLabel={c.snapshot ? c.t('file') : c.t('chooseManuscript')}
          ariaLabel={c.t('file')}
          title={c.snapshot?.root.title ?? c.t('chooseManuscript')}
          value={c.snapshot?.path ?? ''}
          empty={!c.snapshot}
          options={fileEntries.map(([value, info]) => ({
            value,
            label: info.title,
            disabled: c.locked,
            badge:
              info.pending > 0
                ? c.t('pendingCountShort').replace('{n}', String(info.pending))
                : undefined,
          }))}
          header={
            <>
              {c.locked && (
                <div
                  className="mw-menu-lock-banner"
                  role="note"
                  data-testid="file-menu-lock-banner"
                >
                  <Icon name="lock" />
                  <span>{c.t('lockedSwitchHint')}</span>
                </div>
              )}
              <div className="mw-menu-section-caption">
                {fileEntries.length > 0
                  ? c.t('workspaceManuscriptsCount').replace('{n}', String(fileEntries.length))
                  : c.t('noWorkspaceManuscripts')}
              </div>
            </>
          }
          footer={(close) => (
            <>
              <div className="mw-menu-divider" role="separator" />
              <button
                type="button"
                role="menuitemradio"
                aria-checked={false}
                tabIndex={-1}
                data-value=":new"
                className="mw-file-action mw-file-action-new"
                disabled={c.locked}
                onClick={() => {
                  close();
                  void c.perform(() => c.startFromEmpty('new'));
                }}
              >
                <Icon name="plus" />
                <span className="mw-menu-label">{c.t('newManuscript')}</span>
              </button>
              {c.snapshot && (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={false}
                  tabIndex={-1}
                  data-value=":close"
                  className="mw-file-action mw-file-action-close"
                  disabled={c.locked}
                  onClick={() => {
                    close();
                    void c.perform(c.closeDocument);
                  }}
                >
                  <Icon name="logout" />
                  <span className="mw-menu-label">
                    <span>{c.t('closeManuscript')}</span>
                    <small className="mw-file-action-sub">
                      {c.t(c.locked ? 'closeLockedHint' : 'closeManuscriptHint')}
                    </small>
                  </span>
                </button>
              )}
            </>
          )}
          onOpen={() => {
            c.setMenu(false);
            if (c.drawer === 'profile') c.openDrawer(null);
          }}
          onSelect={(path) => {
            if (c.snapshot?.path === path) {
              if (c.startOverlay) c.exitStartOverlay();
              return;
            }
            void c.perform(() => c.selectDocument(path));
          }}
        />
        {c.snapshot && !c.startOverlay && c.snapshot.originalNumbering ? (
          <span className="mw-profile-switch">
            <Pill
              className="mw-profile-tag mw-original-tag"
              data-irregular={!!c.snapshot.originalNumbering.irregular}
              aria-label={c.t('originalMode')}
              title={c.t('originalMode')}
              aria-haspopup="dialog"
              aria-expanded={c.drawer === 'profile'}
              onClick={() => c.openDrawer(c.drawer === 'profile' ? null : 'profile')}
            >
              {c.t('originalManuscript')}
              <span className="mw-scheme-label">
                {' · '}
                {c.snapshot.originalNumbering.irregular
                  ? c.t('originalIrregular')
                  : c.snapshot.originalNumbering.levels
                      .map((s) => s.trim())
                      .filter(Boolean)
                      .slice(0, 2)
                      .join('') || c.t('none')}
              </span>
              <Icon name="down" />
            </Pill>
          </span>
        ) : (
          c.snapshot &&
          !c.startOverlay && (
            <span className="mw-profile-switch">
              <DocumentTypeMenu key={c.snapshot.path} editor={c} />
              <Pill
                className="mw-profile-tag"
                aria-label={c.t('documentProfile')}
                title={c.t('documentProfile')}
                aria-expanded={c.drawer === 'profile'}
                disabled={c.locked}
                onClick={() => c.openDrawer(c.drawer === 'profile' ? null : 'profile')}
              >
                <Icon name="settings" />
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
          )
        )}
        {c.snapshot &&
          !c.startOverlay &&
          c.drawer === 'profile' &&
          (c.snapshot.originalNumbering ? (
            <OriginalProfile editor={c} />
          ) : (
            <DocumentProfile editor={c} key={c.snapshot.path} />
          ))}
        {c.snapshot && (c.locked || c.aiReviewCount > 0) && (
          <button
            type="button"
            className="mw-top-status"
            data-locked={c.locked || undefined}
            onClick={onFocusDock}
          >
            {c.locked && <Icon name="lock" />}
            <span>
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
            </span>
          </button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="mw-ghost"
          disabled={!hasContent || c.startOverlay || c.busy || c.locked}
          onClick={c.openExportFormats}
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
              aria-pressed={!!c.snapshot && !c.startOverlay && c.view === view}
              disabled={
                !c.snapshot ||
                c.startOverlay ||
                (!hasContent &&
                  !c.creatingParentId &&
                  !c.structurePreview &&
                  !(view === 'preview' && c.aiReviewCount))
              }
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
        {c.snapshot && !c.startOverlay && <ChapterDirectory key={c.snapshot.id} editor={c} />}
        {c.snapshot && !c.startOverlay && <ChapterSelection key={c.snapshot?.path} editor={c} />}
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
          {c.snapshot && !c.startOverlay && (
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
          {c.snapshot && !c.startOverlay && (
            <div role="group" aria-label={c.t('documentGroup')}>
              <div className="mw-more-group-label">{c.t('documentGroup')}</div>
              <MenuAction editor={c} label="health" action={() => c.openDrawer('health')} />
              <MenuAction editor={c} label="revisionTable" action={c.reviewRevisions} />
              <MenuAction
                editor={c}
                label="aiReviewHistory"
                action={() => c.openDrawer('ai-history')}
              />
              <MenuAction editor={c} label="saveAs" action={c.saveAs} />
              <button
                type="button"
                data-danger="true"
                disabled={c.locked || c.busy}
                onClick={() => c.openRemoveDialog(moreButton.current)}
              >
                <Icon name="trash" />
                <span>{c.t('removeManuscript')}</span>
                {c.locked && <span className="mw-disabled-tag">{c.t('lockedShort')}</span>}
              </button>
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
