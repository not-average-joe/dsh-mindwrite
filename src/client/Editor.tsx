import { OriginalNumberingNotice } from './components/DocumentProfile.tsx';
import { ImportFilePicker } from './components/ImportManuscript.tsx';
import { RemoveManuscriptDialog } from './components/RemoveManuscriptDialog.tsx';
import { MindwriteIcon } from './components/MindwriteIcon.tsx';
import {
  canPreviewManuscriptDrag,
  extractDroppedManuscripts,
  resetHostDropMask,
} from './start-drop.ts';
import { isProjectedTarget } from './structure-projection.ts';
import { breakpoints } from '../style-tokens.ts';
import { Icon } from './components/Icon.tsx';
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useBlockQuotes } from './hooks/useBlockQuotes.ts';
import { composing } from './keyboard.ts';
import { itemKey } from './selection.ts';
import { NodeMenu, type MenuTarget } from './components/NodeMenu.tsx';
import { documentKey, type EditorProps } from './types.ts';
import { useEditor } from './hooks/useEditor.ts';
import { MindMapView } from './components/MindMapView.tsx';
import { OutlineView } from './components/OutlineView.tsx';
import { FullTextView, QuoteFeedback } from './components/FullTextView.tsx';
import { SessionChat, useChatCover } from './components/SessionChat.tsx';
import { suspendCoveredColumns } from './session-chat.ts';
import { NodeDetails, NewHeadingInput } from './components/NodeEditor.tsx';
import { finalHitTargets } from './motion.ts';
import { OnboardingHint } from './components/OnboardingHint.tsx';
import { CompactToolbar } from './components/CompactToolbar.tsx';
import { Diagnostics } from './components/Diagnostics.tsx';
import { ActionDrawer } from './components/ActionDrawer.tsx';
import { ExportReview } from './components/ExportReview.tsx';
import { ActionButton } from './components/toolbar.tsx';
import { NavigationBar } from './components/NavigationBar.tsx';
import { Settings } from './components/Settings.tsx';
import { ConflictReview } from './components/ConflictReview.tsx';
import { ReviewProvider, AppliedHistory } from './components/AiReview.tsx';
import { DocumentTools } from './components/DocumentTools.tsx';
import { EditorNotices } from './components/EditorNotices.tsx';
import { PasteFeedback } from './components/PasteFeedback.tsx';
import { WritingDock } from './components/WritingDock.tsx';

export function Editor(props: EditorProps) {
  const c = useEditor(props);
  const cover = useChatCover(c);
  const { writingBridge, sessionId } = props;
  const { tab } = c.tabInfo;
  const path = c.snapshot?.path;
  useLayoutEffect(() => {
    if (!writingBridge || !tab.visible) return;
    return writingBridge.mountVisible(sessionId, {
      id: tab.id,
      path,
      showFiles() {
        // The file picker owns draft flushing, locked-state checks and keyboard focus.
        c.editorElement.current
          ?.querySelector<HTMLButtonElement>('.mw-file-trigger[aria-expanded="false"]')
          ?.click();
      },
    });
  }, [writingBridge, sessionId, tab.id, tab.visible, path, c.editorElement]);

  useEffect(() => {
    const app = c.editorElement.current;
    if (cover === 'dom' && app && app.ownerDocument?.fullscreenElement === app)
      return suspendCoveredColumns(app);
  }, [cover, c.editorElement]);
  const chatHost = useMemo(
    () => props.bindSessionChat?.(props.sessionId),
    [props.bindSessionChat, props.sessionId],
  );
  const pasteNameHintId = useId();
  const quotes = useBlockQuotes(c, props, !!cover);
  const [menu, setMenu] = useState<MenuTarget>();
  const menuSelectionKey = c.hasScopedItems
    ? JSON.stringify(c.orderedItems.map(itemKey))
    : c.targets.key;
  useEffect(() => setMenu(undefined), [c.view, menuSelectionKey]);
  useEffect(() => {
    const app = c.editorElement.current;
    if (app?.ownerDocument) return finalHitTargets(app);
  }, [c.editorElement]);
  function focusDock() {
    const wasOverlay = c.startOverlay;
    if (wasOverlay) c.exitStartOverlay();
    if (!c.locked && c.aiReviewCount) c.enterReview();
    const focus = () =>
      c.editorElement.current
        ?.querySelector<HTMLElement>('.mw-writing-dock')
        ?.focus({ preventScroll: true });
    if (wasOverlay) requestAnimationFrame(focus);
    else focus();
  }
  function openWriting() {
    c.setReviewSummary(undefined);
    c.openDrawer(null);
    requestAnimationFrame(() => {
      const dock = c.editorElement.current?.querySelector<HTMLElement>('.mw-writing-dock');
      if (cover) dock?.querySelector<HTMLButtonElement>('.mw-flow-prompt')?.click();
      else {
        dock?.focus({ preventScroll: true });
        c.setNotice(c.t('nativeHint'));
      }
    });
  }
  async function revealSession() {
    if (!c.editorElement.current) return;
    try {
      if (!chatHost || (await chatHost.reveal(c.editorElement.current, c.tabInfo)) === false)
        throw new Error(c.t('chatReturnUnavailable'));
    } catch (error) {
      if (c.currentDocument())
        c.setError(error instanceof Error ? error.message : c.t('chatReturnUnavailable'));
    }
  }
  function target(e: React.SyntheticEvent) {
    const el = e.target as HTMLElement;
    if (
      el.closest(
        'input,textarea,select,[contenteditable=true],.mw-measure,.mw-inline-editor,.mw-inplace',
      )
    )
      return;
    const node = el.closest<HTMLElement>('[data-node-id]');
    return node && node.dataset.nodeId !== c.newHeading?.node.id ? node : undefined;
  }
  function show(el: HTMLElement, x: number, y: number) {
    if (!c.snapshot || !el.dataset.nodeId) return;
    const paragraph = el.dataset.bodyOrdinal ? Number(el.dataset.bodyOrdinal) : undefined;
    const original =
      paragraph === undefined ? undefined : c.paragraphOriginal(el.dataset.nodeId, paragraph);
    if (paragraph !== undefined && original === undefined) return;
    c.dismissFeedback();
    setMenu({
      id: el.dataset.nodeId,
      paragraph,
      original,
      x,
      y,
      element: el,
      returnFocus:
        document.activeElement &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
          ? document.activeElement
          : undefined,
      path: c.snapshot.path,
      documentId: c.snapshot.id,
      selectionKey: menuSelectionKey,
      view: c.view,
    });
  }
  const sameParagraph =
    !menu?.paragraph || c.paragraphOriginal(menu.id, menu.paragraph) === menu.original;
  useEffect(() => {
    if (!sameParagraph) setMenu(undefined);
  }, [sameParagraph]);
  const hasWorkspace = !!(
    c.snapshot &&
    !c.startOverlay &&
    (c.navigation.hasContent ||
      c.creatingParentId ||
      c.structurePreview ||
      (c.view === 'preview' && c.aiReviewCount > 0))
  );
  const isStartPage = (!c.snapshot && c.loaded) || (!!c.snapshot && c.startOverlay);
  const canAcceptStartDrop =
    isStartPage && !c.locked && !c.removeDialogOpen && !c.pendingImportFile;
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);
  const resettingHost = useRef(false);
  function clearHostMask() {
    resettingHost.current = true;
    try {
      resetHostDropMask();
    } finally {
      resettingHost.current = false;
    }
  }
  useEffect(() => {
    if (!canAcceptStartDrop) {
      dragDepth.current = 0;
      setDragOver(false);
    }
  }, [canAcceptStartDrop]);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const clear = () => {
      if (resettingHost.current) return;
      dragDepth.current = 0;
      setDragOver(false);
    };
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear);
    };
  }, []);
  function openTopFileMenu() {
    c.editorElement.current
      ?.querySelector<HTMLButtonElement>('.mw-file-trigger[aria-expanded="false"]')
      ?.click();
  }
  const createForm = c.creating && (
    <form
      className="mw-drawer mw-create"
      onSubmit={(e) => {
        e.preventDefault();
        void c.perform(c.createDocument);
      }}
    >
      <div className="mw-drawer-heading">
        <strong>
          {c.t(
            c.startAction === 'structure'
              ? 'startStructure'
              : c.startAction === 'paste'
                ? 'pasteTree'
                : c.startAction === 'manual'
                  ? 'manualChapter'
                  : 'new',
          )}
        </strong>
        <button
          type="button"
          disabled={c.busy}
          aria-label={c.t('close')}
          onClick={() => c.setCreating(false)}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="mw-drawer-content">
        {c.startOverlay && c.snapshot && (
          <div className="mw-create-safe" role="note" data-testid="create-isolated-hint">
            <Icon name="info" />
            <span>{c.t('createIsolatedHint').replace('{title}', c.snapshot.root.title)}</span>
          </div>
        )}
        {c.startAction === 'paste' && <p id={pasteNameHintId}>{c.t('pasteNameHint')}</p>}
        <label>
          {c.t('newTitle')}
          <input
            autoFocus
            required
            aria-describedby={c.startAction === 'paste' ? pasteNameHintId : undefined}
            value={c.newTitle}
            onChange={(e) => c.setNewTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !composing(e.nativeEvent) && !c.busy) {
                e.stopPropagation();
                c.setCreating(false);
              }
            }}
          />
        </label>
      </div>
      <div className="mw-drawer-footer">
        {isStartPage && (
          <button type="button" disabled={c.busy} onClick={() => c.setCreating(false)}>
            {c.t('backToStartChoices')}
          </button>
        )}
        <button className="mw-primary" type="submit" disabled={c.busy}>
          {c.t(c.startAction === 'paste' ? 'nextStep' : 'create')}
        </button>
      </div>
    </form>
  );
  const recentFiles = !c.startOverlay && !c.snapshot ? c.files.slice(0, 3) : [];
  return (
    <section
      ref={c.editorElement}
      className="mw-app mw-compact"
      data-mw-style={c.uiStyle}
      data-mw-view={hasWorkspace ? c.view : c.snapshot && !c.startOverlay ? 'empty' : undefined}
      lang={c.language}
      style={{ '--mw-editor-height': c.navigation.editorHeight + 'px' } as React.CSSProperties}
      data-wide={c.navigation.editorWidth >= breakpoints.wide}
      data-covered={!!cover || undefined}
      data-testid="mindwrite"
      tabIndex={0}
      onDragEnter={(e) => {
        if (!canAcceptStartDrop || !canPreviewManuscriptDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        dragDepth.current += 1;
        setDragOver(true);
        clearHostMask();
      }}
      onDragOver={(e) => {
        if (!canAcceptStartDrop || !canPreviewManuscriptDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        if (!dragOver) {
          setDragOver(true);
          clearHostMask();
        }
      }}
      onDragLeave={(e) => {
        if (!canAcceptStartDrop || !canPreviewManuscriptDrag(e.dataTransfer)) return;
        e.stopPropagation();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        const rect = e.currentTarget.getBoundingClientRect();
        const outside =
          (e.clientX !== 0 || e.clientY !== 0) &&
          (e.clientX <= rect.left ||
            e.clientX >= rect.right ||
            e.clientY <= rect.top ||
            e.clientY >= rect.bottom);
        if (dragDepth.current === 0 || outside) {
          dragDepth.current = 0;
          setDragOver(false);
        }
        const leftViewport =
          e.clientX <= 0 ||
          e.clientY <= 0 ||
          e.clientX >= window.innerWidth ||
          e.clientY >= window.innerHeight;
        if (leftViewport) clearHostMask();
      }}
      onDrop={(e) => {
        if (!canAcceptStartDrop) return;
        dragDepth.current = 0;
        setDragOver(false);
        const { accepted, totalNonDirectory } = extractDroppedManuscripts(e.dataTransfer);
        if (!accepted.length) return;
        e.preventDefault();
        e.stopPropagation();
        clearHostMask();
        c.offerDroppedManuscript(accepted, totalNonDirectory);
      }}
      onPointerDownCapture={(e) => {
        c.rememberPointer(e);
        if (
          e.button === 2 &&
          !c.startOverlay &&
          target(e) &&
          !isProjectedTarget(e.target as Element, c.structurePreview)
        )
          e.preventDefault();
      }}
      onClickCapture={(e) => {
        // A mouse decision can replace the button with the next proposal's identical action.
        // Leave keyboard activation and its normal focus order under the author's control.
        if (e.detail > 0 && (e.target as Element).closest('button[data-return-to-surface]')) {
          c.editorElement.current?.querySelector<HTMLElement>('.mw-workspace')?.focus({
            preventScroll: true,
          });
        }
      }}
      onContextMenu={(e) => {
        if (c.startOverlay || c.removeDialogOpen) return;
        if (isProjectedTarget(e.target as Element, c.structurePreview)) {
          // Keep the native selection/copy menu. A projected fragment grants no manuscript access.
          setMenu(undefined);
          return;
        }
        const el = target(e);
        if (el) {
          e.preventDefault();
          show(el, e.clientX, e.clientY);
        }
      }}
      onKeyDownCapture={(e) => {
        if (composing(e.nativeEvent) || c.startOverlay || c.removeDialogOpen) return;
        const focus = e.target as HTMLElement;
        // Undo from a visible adoption receipt restores the reviewed group with its draft.
        if (
          ((!!c.reviewSummary?.structure && !c.aiReviewCount) ||
            (c.feedback?.type === 'review' &&
              c.snapshot?.undoAdoptionId?.startsWith('structure:'))) &&
          c.canUndoReview &&
          (e.ctrlKey || e.metaKey) &&
          !e.shiftKey &&
          !e.altKey &&
          e.key.toLowerCase() === 'z' &&
          !focus.closest('input,textarea,select,[contenteditable=true]')
        ) {
          e.preventDefault();
          e.stopPropagation();
          void c.perform(c.undoReview);
          return;
        }
        const el = target(e);
        if (!el?.dataset.nodeId) return;
        if (el.dataset.reviewKey !== undefined || isProjectedTarget(focus, c.structurePreview)) {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
            e.preventDefault();
            e.stopPropagation();
          }
          return;
        }
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
          const rect = el.getBoundingClientRect();
          show(el, rect.left, rect.bottom);
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat && (!c.locked || e.shiftKey))
            void c.perform(() =>
              quotes.add(
                el.dataset.nodeId!,
                e.shiftKey ? 'reference' : 'quote',
                el.dataset.bodyOrdinal ? Number(el.dataset.bodyOrdinal) : undefined,
              ),
            );
        }
      }}
      onKeyDown={c.keydown}
      onPaste={c.paste}
      aria-label={c.t('title')}
    >
      <ReviewProvider
        key={JSON.stringify([props.sessionId, documentKey(c.snapshot)])}
        editor={c}
        addReview={quotes.addReview}
      >
        <CompactToolbar editor={c} onFocusDock={focusDock} />
        {!c.startOverlay && <OriginalNumberingNotice editor={c} />}
        {menu &&
          !c.startOverlay &&
          sameParagraph &&
          c.snapshot?.path === menu.path &&
          c.snapshot.id === menu.documentId &&
          menuSelectionKey === menu.selectionKey &&
          c.numbers.has(menu.id) &&
          c.view === menu.view && (
            <NodeMenu
              key={menu.id + menu.x + '/' + menu.y}
              editor={c}
              target={menu}
              openWriting={openWriting}
              addQuote={(id, kind, paragraph) =>
                quotes.add(id, kind, paragraph, undefined, menu.original)
              }
              close={() => setMenu(undefined)}
            />
          )}
        {c.recovery && !c.startOverlay && (
          <div className="mw-recovery" role="status">
            <strong>{c.t('recoverDraft')}</strong>
            <p>{c.t('recoverDraftHint')}</p>
            <button className="mw-primary" onClick={() => void c.perform(c.restoreDraft)}>
              {c.t('restoreDraft')}
            </button>
            <button onClick={c.discardDraft}>{c.t('discardDraft')}</button>
          </div>
        )}
        <ImportFilePicker editor={c} />
        {!isStartPage && createForm}
        {isStartPage && (
          <div
            className="mw-start-view"
            data-drop-active={dragOver || undefined}
            data-testid="start-view"
          >
            {c.startOverlay && c.snapshot && (
              <div className="mw-start-return" data-testid="start-return-bar">
                <button type="button" className="mw-return-btn" onClick={c.exitStartOverlay}>
                  <Icon name="left" />
                  <span>{c.t('returnToManuscript').replace('{title}', c.snapshot.root.title)}</span>
                </button>
                <span className="mw-return-note">{c.t('returnToManuscriptHint')}</span>
              </div>
            )}
            {dragOver && (
              <div className="mw-start-dropzone" role="status" data-testid="start-dropzone">
                <div className="mw-start-dropzone-inner">
                  <span className="mw-start-dropzone-icon">
                    <Icon name="import" />
                  </span>
                  <strong>{c.t('startDropActiveTitle')}</strong>
                  <span>{c.t('startDropActiveHint')}</span>
                </div>
              </div>
            )}
            <div className="mw-empty">
              {c.creating ? (
                createForm
              ) : (
                <>
                  <span className="mw-empty-icon">
                    <Icon name="note" />
                  </span>
                  <h2>{c.t(c.startOverlay ? 'newManuscriptTitle' : 'empty')}</h2>
                  <p className="mw-empty-guide">{c.t('emptyGuide')}</p>
                  <small className="mw-start-drop-hint">{c.t('startDropHint')}</small>
                  <div className="mw-empty-actions">
                    <ActionButton
                      editor={c}
                      label="startStructure"
                      className="mw-primary"
                      icon={
                        <>
                          <Icon name="ai" />
                          <span>{c.t('startStructure')}</span>
                        </>
                      }
                      disabled={c.locked}
                      action={() => c.startFromEmpty('structure')}
                    />
                    <div className="mw-empty-secondary">
                      <ActionButton
                        editor={c}
                        label="manualChapter"
                        icon={
                          <>
                            <Icon name="edit" />
                            <span>{c.t('manualChapter')}</span>
                          </>
                        }
                        disabled={c.locked || !!c.recovery}
                        action={() => c.startFromEmpty('manual')}
                      />
                      <ActionButton
                        editor={c}
                        label="pasteTree"
                        icon={
                          <>
                            <Icon name="paste" />
                            <span>{c.t('pasteTree')}</span>
                          </>
                        }
                        disabled={c.locked || !!c.recovery}
                        action={() => c.startFromEmpty('paste')}
                      />
                      <ActionButton
                        editor={c}
                        label="importDraft"
                        icon={
                          <>
                            <Icon name="import" />
                            <span>{c.t('importDraft')}</span>
                          </>
                        }
                        disabled={c.locked}
                        action={() => c.inputFile.current?.click()}
                      />
                    </div>
                  </div>
                  {recentFiles.length > 0 && (
                    <div className="mw-recent-block" data-testid="recent-docs-list">
                      <div className="mw-recent-head">
                        <span>{c.t('workspaceManuscripts')}</span>
                        {c.files.length > 3 && (
                          <button
                            type="button"
                            className="mw-recent-all-btn"
                            onClick={openTopFileMenu}
                          >
                            {c.t('viewAllManuscripts').replace('{n}', String(c.files.length))}
                            <Icon name="down" />
                          </button>
                        )}
                      </div>
                      <div className="mw-recent-list">
                        {recentFiles.map((file) => (
                          <button
                            key={file.path}
                            type="button"
                            className="mw-recent-row"
                            disabled={c.locked || c.busy}
                            onClick={() => void c.perform(() => c.selectDocument(file.path))}
                          >
                            <span className="mw-recent-row-icon">
                              <MindwriteIcon />
                            </span>
                            <span className="mw-recent-row-main">
                              <span className="mw-recent-row-title">{file.title}</span>
                              <span className="mw-recent-row-meta">
                                {file.sourceFile
                                  ? `${file.path} · ${c.t('originalFileMeta').replace('{name}', file.sourceFile)}`
                                  : file.path}
                              </span>
                            </span>
                            {!!file.pending && (
                              <span className="mw-recent-row-pending">
                                {c.t('pendingCountShort').replace('{n}', String(file.pending))}
                              </span>
                            )}
                            <span className="mw-recent-row-arrow">
                              <Icon name="right" />
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
        {c.snapshot &&
          !c.startOverlay &&
          !c.creating &&
          !hasWorkspace &&
          !(c.view === 'preview' && c.aiReviewCount) && (
            <div className="mw-empty">
              <span className="mw-empty-icon">
                <Icon name="note" />
              </span>
              <div className="mw-empty-root mw-block" data-node-id={c.snapshot.root.id}>
                <h2 className="mw-node-title" tabIndex={0} {...c.focusProps(c.snapshot.root.id)}>
                  {c.t('emptyGuide')}
                </h2>
              </div>
              <div className="mw-empty-actions">
                <ActionButton
                  editor={c}
                  label="startStructure"
                  className="mw-primary"
                  disabled={c.locked}
                  action={() => c.startFromEmpty('structure')}
                />
                <div className="mw-empty-secondary">
                  <ActionButton
                    editor={c}
                    label="manualChapter"
                    disabled={c.locked || !!c.recovery}
                    action={() => c.startFromEmpty('manual')}
                  />
                  <ActionButton
                    editor={c}
                    label="pasteTree"
                    disabled={c.locked || !!c.recovery}
                    action={() => c.startFromEmpty('paste')}
                  />
                  <ActionButton
                    editor={c}
                    label="importDraft"
                    disabled={c.locked}
                    action={() => c.inputFile.current?.click()}
                  />
                </div>
              </div>
              {!!c.aiReviewCount && (
                <ActionButton
                  editor={c}
                  label="aiReview"
                  action={() => c.openDrawer('ai-review')}
                />
              )}
            </div>
          )}
        {c.snapshot && !c.startOverlay && (
          <>
            <Diagnostics key={c.snapshot.path} editor={c} />
            <NavigationBar editor={c} />
            <PasteFeedback editor={c} />
            {hasWorkspace && c.navigation.viewportReady && (
              <main className="mw-workspace" data-mw-view={c.view} tabIndex={-1}>
                {c.view === 'map' && <MindMapView editor={c} openMenu={show} />}
                {c.view === 'outline' && <OutlineView editor={c} />}
                {c.view === 'preview' && (
                  <>
                    {c.newHeading && (
                      <div className="mw-new-paper-heading">
                        <NewHeadingInput editor={c} node={c.newHeading.node} />
                      </div>
                    )}
                    <FullTextView
                      key={props.sessionId + c.snapshot.path}
                      editor={c}
                      quotes={quotes}
                      covered={!!cover}
                    />
                  </>
                )}
                <QuoteFeedback editor={c} quotes={quotes} />
                <OnboardingHint editor={c} />
              </main>
            )}
            {!hasWorkspace && <OnboardingHint editor={c} />}
            <ActionDrawer editor={c} openWriting={openWriting} />
            <ExportReview editor={c} />
            <ConflictReview editor={c} />
            {c.drawer === 'ai-history' && <AppliedHistory editor={c} />}
            <DocumentTools editor={c} />
            {c.view === 'map' && <NodeDetails editor={c} />}
          </>
        )}
        <RemoveManuscriptDialog editor={c} />
        <SessionChat
          key={JSON.stringify([props.sessionId, documentKey(c.snapshot)])}
          editor={c}
          host={chatHost}
          onReturn={revealSession}
          cover={cover}
        />
        {c.snapshot && !c.startOverlay && (
          <WritingDock editor={c} covered={!!cover} quotes={quotes} host={props} />
        )}
      </ReviewProvider>
      <Settings editor={c} />
      {!c.loaded && !c.snapshot && (
        <div className="mw-loading" role="status">
          {c.t('loadingDocument')}
        </div>
      )}
      <EditorNotices
        key={documentKey(c.snapshot)}
        editor={c}
        revealSession={cover && chatHost ? revealSession : undefined}
      />
    </section>
  );
}
