import {
  defaultExportFilename,
  downloadFile,
  fileBase64,
  originalWordName,
  type DownloadedFile,
  type ExportCard,
  type ExportFallback,
  type ExportSourceChoice,
  type ExportSourcePrompt,
  type ManuscriptFormat as ExportFormat,
} from '../manuscript-export.ts';
import type { ImportMode } from '../../import.ts';
import { creationParent } from '../../creation-request.ts';
import {
  structureCounts,
  combinedStructureCounts,
  type StructureCounts,
} from '../structure-copy.ts';
import { isProjectedTarget, projectStructure } from '../structure-projection.ts';
import { reviewKey, type ReviewDraft, type RevisionPin } from '../../suggestions.ts';
import { useReviewSelection } from '../review-selection.ts';
import type { PaperMode } from '../paper-projection.ts';
import { printLayout, type EditorStyle } from '../../style-tokens.ts';
import { profileFor, type DocumentType, type PageStyle } from '../../document-profile.ts';
import { scopeKindOf, isBranch } from '../../selection-scope.ts';
import { isReferenceQuote, type BlockQuote, type ResolvedQuote } from '../../quotes.ts';
import { naturalParagraphs } from '../../paragraphs.ts';
import { numberedTitles } from '../../numbering.ts';
import { checkReferences } from '../../references.ts';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  flatten,
  selectedRoots,
  type DeletionReceipt,
  type MindNode,
  type Operation,
  type Expansion,
} from '../../model.ts';
import { type Numbering, type ArticleTitle } from '../../format.ts';
import { documentCopy, type CopyKey } from '../../locales.ts';
import { nodeTitleParts, type MapCardSource } from '../map-card.ts';
import { ancestors, siblingBlock } from '../navigation.ts';
import { documentKey } from '../types.ts';
import type { Snapshot, State, EditorProps, Draft } from '../types.ts';
import { OperationQueue } from '../operation-queue.ts';
import { useNavigation, type EditorView } from './useNavigation.ts';
import { useOriginalTables } from './useOriginalTables.ts';
import type { exportCheck } from '../../export-check.ts';
import {
  DraftRepository,
  editDraft,
  mergeDraft,
  acknowledgeDraft,
  type FieldConflict,
} from '../drafts.ts';
import {
  defaultPreferences,
  readPreferences,
  writePreferences,
  type DocumentPreferences,
} from '../preferences.ts';
/* Typeset style. */
import { useEditorStyle } from '../editor-style.ts';
import { healthy, pollFailed, retryDelay } from '../poll-health.ts';
import { composing, nodeCommand } from '../keyboard.ts';
import { headingIndex, projectHeading, type NewHeading } from '../new-heading.ts';
import {
  clickSelection,
  itemKey,
  addressKey,
  nodeItems,
  type SelectionItem,
  type SelectionSource,
} from '../selection.ts';
import { preferChapterHint, useOnboarding } from '../onboarding.ts';
import {
  parsePaste,
  cleanPasteText,
  type PastePreview,
  type PasteCommand,
  type PasteTarget,
  type PasteReceipt,
  pasteTextLimit,
} from '../../paste-tree.ts';
import { paragraphAnchor, type ReadingAnchor } from '../reading.ts';
import { copiedNodeTitle } from '../node-clipboard.ts';
import type { RevisionRow } from '../../revisions.ts';
import type {
  BulkResult,
  BulkTarget,
  ReviewedBatch,
  ReviewReceipt,
  SuggestionEdit,
} from '../../suggestions.ts';
import { cleanFilename } from '../../filenames.ts';
import {
  instructionSelectionKey,
  actionTargetIds,
  instructionForSelection,
  writingInstruction,
  type AiTargets,
  type WritingAction,
} from '../instruction.ts';

type ExportCheck = ReturnType<typeof exportCheck> & {
  token: string;
  suggestionToken: string;
  pendingCount: number;
};
type SidebarTarget = { path: string; documentId?: string };
type DocumentSwitch = { pendingSidebar?: SidebarTarget };
type PastePlace = PasteTarget & { name: string; preamble: boolean; reading?: ReadingAnchor };
type PasteFeedback = { at: PastePlace; token: string } & (
  | { stage: 'done'; receipt: PasteReceipt }
  | {
      stage: 'review';
      command: PasteCommand;
      replace?: string;
      consent: string;
      key: string;
      count: number;
    }
  | { stage: 'section'; text: string }
  | { stage: 'keyboard'; view: EditorView }
);
type Feedback =
  | { type: 'renumbered'; token: string }
  | { type: 'moved'; title: string; token: string }
  | ({ type: 'deleted'; token: string } & Pick<DeletionReceipt, 'nodeCount' | 'pendingCount'>)
  | { type: 'closed'; path: string; title: string }
  | { type: 'removed'; trashPath: string }
  | { type: 'removed-elsewhere'; title: string }
  | { type: 'bulk-review'; message: string; tone?: 'warn' | 'success'; canUndo?: boolean }
  | { type: 'status'; message: string; icon?: 'lock' | 'warning' | 'copy' | 'import' }
  | { type: 'paste' | 'review' };
type PasteResult =
  | { snapshot: Snapshot; receipt?: PasteReceipt }
  | {
      pending: { suggestions: ReviewedBatch[]; key: string; consent: string; count: number };
    };

function selectedAutoTitles(rows: ReturnType<typeof flatten>, selection: string[]) {
  const selected = new Set(selection);
  return rows
    .filter(({ node }) => selected.has(node.id) && node.titleSource === 'auto')
    .map(({ node }) => node.id);
}

export function useEditor({
  sessionId,
  useTabInfo,
  readComposer,
  fileSwitch,
  writingBridge,
  request,
  initialLanguage,
  languageSource,
}: EditorProps) {
  const tabInfo = useTabInfo();
  const { tab } = tabInfo;
  const hostLanguage = useSyncExternalStore(languageSource.subscribe, languageSource.get);
  const [language, setLanguage] = useState(initialLanguage);
  useEffect(() => setLanguage(hostLanguage), [hostLanguage]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const snapRef = useRef(snapshot);
  const importReceipt = useRef<Snapshot>();

  const [files, setFiles] = useState<State['files']>([]);
  const [generationStarted, setGenerationStarted] = useState<number | null>(null);
  const locked = generationStarted !== null;
  function setLocked(active: boolean) {
    setGenerationStarted((since) => (active ? (since ?? Date.now()) : null));
  }
  const [progress, setProgress] = useState<State['progress']>();
  const knownProgress = useRef<string>();
  const [previewSection, setPreviewSection] = useState('');
  const stoppedGeneration = useRef(false);
  useEffect(() => {
    if (!locked) {
      knownProgress.current = undefined;
      setProgress(undefined);
      setPreviewSection('');
    }
  }, [locked]);
  const [recentAdoption, setRecentAdoption] = useState<string[]>([]);
  const [activeScope, setActiveScope] = useState<NonNullable<State['scope']>>({
    ids: [],
    mode: '',
  });
  const { ids: activeIds, paragraphs: activeParagraphs } = activeScope;
  const [queueNotice, setQueueNotice] = useState<{ message: string; warning: boolean } | null>(
    null,
  );
  const [integrityAlert, setIntegrityAlert] = useState<State['alert']>(null);
  const [drawer, setDrawer] = useState<
    | 'edit'
    | 'actions'
    | 'export'
    | 'conflicts'
    | 'writing-actions'
    | 'chapter-selection'
    | 'profile'
    | 'settings'
    | 'ai-history'
    | 'health'
    | 'help'
    | 'ai-review'
    | 'paste'
    | 'export-formats'
    | 'revisions'
    | null
  >(null);
  const [menu, setMenu] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [outlineEditing, setOutlineEditing] = useState<string>();
  const [exportReview, setExportReview] = useState<(ExportCheck & { format: ExportFormat }) | null>(
    null,
  );
  const anchor = useRef<SelectionItem>();
  const treePointer = useRef<{ id?: string; type: string }>();
  function rememberPointer(event: React.PointerEvent) {
    treePointer.current = {
      id: (event.target as Element).closest<HTMLElement>('[data-node-id]')?.dataset?.nodeId,
      type: event.pointerType,
    };
  }
  const deselectTimer = useRef<ReturnType<typeof setTimeout>>();
  const syncSelection = useRef<(items: SelectionItem[]) => void>();
  const selectionCard = useRef<(item: SelectionItem) => ResolvedQuote | undefined>();
  const onAiSubmitted = useRef<() => void>();
  const stopDeselect = () => clearTimeout(deselectTimer.current);
  useEffect(() => stopDeselect, []);
  const [diagnostics, setDiagnosticsState] = useState<'import' | 'references' | null>(null);
  const [error, writeError] = useState('');
  const [errorDetails, setErrorDetails] = useState('');
  // Failed switches still belong to the visible manuscript. Ignore late failures
  // only once another manuscript has actually opened, including an A → B → A trip.
  const openedDocument = useRef(0);
  const errorOwner = openedDocument.current;
  function setError(message: string, details = '') {
    if (errorOwner !== openedDocument.current) return;
    writeError(message);
    setErrorDetails(details);
  }
  const [exportFilename, setExportFilename] = useState('');
  const [exportCard, setExportCard] = useState<ExportCard>('docx');
  const [preserveOriginal, setPreserveOriginal] = useState(true);
  const [trackChanges, setTrackChanges] = useState(false);
  const [exportSource, setExportSource] = useState<File>();
  const [exportLocation, setExportLocation] = useState<ExportFallback>();
  const [sourcePrompt, setSourcePrompt] = useState<ExportSourcePrompt>();
  const [exportReceipt, setExportReceipt] =
    useState<Pick<DownloadedFile, 'filename' | 'fallbacks' | 'missingFonts'>>();
  const hasOriginalWord = !!originalWordName(snapshot);
  function openExportFormats() {
    if (drawer === 'export-formats') return openDrawer(null);
    setExportFilename(defaultExportFilename(snapshot, 'docx', language));
    setExportCard('docx');
    setPreserveOriginal(hasOriginalWord);
    setTrackChanges(false);
    setExportSource(undefined);
    setSourcePrompt(undefined);
    setExportReceipt(undefined);
    setExportReview(null);
    openDrawer('export-formats');
  }
  function chooseExportCard(next: ExportCard) {
    if (exportFilename === defaultExportFilename(snapshot, exportCard, language))
      setExportFilename(defaultExportFilename(snapshot, next, language));
    setExportCard(next);
  }

  const [suggestions, setSuggestions] = useState<ReviewedBatch[]>([]);
  const [reviewSummary, setReviewSummary] = useState<{
    adopted: number;
    discarded: number;
    edited: number;
    historyIds: string[];
    owner: string;
    structure?: { counts: StructureCounts; splitParentIds: string[] };
    token: string;
  }>();
  const [paperMode, setPaperMode] = useState<PaperMode>('markup');
  const [reviewDrafts, setReviewDrafts] = useState<ReviewDraft[]>([]);
  const [reviewRequest, setReviewRequest] = useState<{ key: string; digest: string }>();
  const [revising, setRevising] = useState<string[]>([]);
  const knownDrafts = useRef<string>();
  const knownSuggestions = useRef<string>();
  const reviewSnapshot = useRef<string>();
  const [expansion, setExpansion] = useState<Expansion>('one');
  const [startAction, setStartAction] = useState<'structure' | 'paste' | 'new' | 'manual'>('new');
  const stateEpoch = useRef(0);
  const documentEpoch = useRef(0);
  const switching = useRef<DocumentSwitch>();
  const renderEpoch = documentEpoch.current;
  const lastSidebarRead = useRef(0);
  const [pasteText, setPasteText] = useState('');
  const [pastePreview, setPastePreview] = useState<PastePreview | null>(null);
  const [pasteFeedback, setPasteFeedback] = useState<PasteFeedback>();
  const [clipboardBlocked, setClipboardBlocked] = useState(false);
  useEffect(() => {
    let active = true;
    let permission: PermissionStatus | undefined;
    const update = () => setClipboardBlocked(permission?.state === 'denied');
    void navigator.permissions
      ?.query({ name: 'clipboard-read' as PermissionName })
      .then((status) => {
        if (!active) return;
        permission = status;
        if (status.state === 'denied') update();
        status.addEventListener('change', update);
      })
      .catch(() => {});
    return () => {
      active = false;
      permission?.removeEventListener('change', update);
    };
  }, []);
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [revisionData, setRevisionData] = useState<{
    rows: RevisionRow[];
    token: string;
    hasSource: boolean;
  } | null>(null);
  const [pollHealth, setPollHealth] = useState(healthy);
  const pollHealthRef = useRef(healthy);
  const [loaded, setLoaded] = useState(false);
  const [localError, setLocalError] = useState('');
  const [recovery, setRecoveryState] = useState<Draft | null>(null);
  const recoveryRef = useRef<Draft | null>(null);
  function setRecovery(value: Draft | null) {
    recoveryRef.current = value;
    setRecoveryState(value);
  }
  const mounted = useRef(true);
  const [conflicts, setConflicts] = useState<FieldConflict[]>([]);
  const conflictSnapshot = useRef<Snapshot>();
  const composingNodes = useRef(new Set<string>());
  const [feedback, setFeedback] = useState<Feedback & { id: number }>();
  const feedbackId = useRef(0);
  function showFeedback(item: Feedback) {
    setFeedback({ ...item, id: ++feedbackId.current });
  }
  function dismissFeedback() {
    setFeedback(undefined);
  }
  function setNotice(
    message: string | ((previous: string) => string),
    icon?: Extract<Feedback, { type: 'status' }>['icon'],
  ) {
    if (typeof message === 'string' && message) {
      showFeedback({ type: 'status', message, icon });
      return;
    }
    // Quote cleanup only owns its own status. Leave newer operation receipts intact.
    setFeedback((old) => {
      if (old?.type !== 'status') return old;
      const next = typeof message === 'function' ? message(old.message) : message;
      if (next === old.message) return old;
      return next ? { ...old, message: next } : undefined;
    });
  }
  const [busy, setBusy] = useState(false);
  const [instructionDraft, setInstructionDraft] = useState({ key: '', text: '' });
  const [startOverlay, setStartOverlay] = useState(false);
  const [removeDialogOpen, setRemoveDialogOpen] = useState(false);
  const removeOrigin = useRef<HTMLElement | null>(null);
  const [pendingImportFile, setPendingImportFile] = useState<File>();
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [preferences, setPreferences] = useState(defaultPreferences);
  /* Typeset style. */
  const [uiStyle, writeUiStyle] = useEditorStyle();
  type SuspendedTitleEdit = {
    kind: 'editing' | 'newHeading' | 'inline';
    nodeId: string;
    field?: 'title' | 'body';
    selectionStart: number | null;
    selectionEnd: number | null;
    selectionDirection: 'forward' | 'backward' | 'none' | null;
    documentId: string;
  };
  const suspendedEdit = useRef<SuspendedTitleEdit | null>(null);
  const pendingCaretRestore = useRef<SuspendedTitleEdit | null>(null);
  const previousUiStyle = useRef(uiStyle);
  const preferencesRef = useRef(preferences);
  const { articleTitle, fontSize, arabic } = preferences;
  const profile = profileFor(snapshot ?? {}, preferences.scheme);
  const t = (key: CopyKey) => documentCopy(language, profile.type, key);
  const scheme = profile.scheme;
  const pageStyle = snapshot?.originalNumbering
    ? 'standard'
    : (preferences.layout ?? profile.layout);
  const [editing, setEditing] = useState<string>();
  const [newHeading, setNewHeading] = useState<NewHeading>();
  const headingText = useRef('');
  const adding = useRef<NewHeading>();
  const submittingHeading = useRef<NewHeading>();
  const starting = useRef(false);
  const [inlineEdit, setInlineEdit] = useState<{
    id: string;
    title: string;
    body: string;
    path: string;
    documentId: string;
    fragment?: string;
    paragraph?: number;
    draftTitle?: string;
    draftBody?: string;
    view: EditorView;
  }>();
  function beginInlineEdit(
    node: MindNode,
    fragment?: string,
    destination = view,
    selectNode: boolean | SelectionItem = true,
    paragraph = typeof selectNode === 'object' ? selectNode.paragraph : undefined,
  ) {
    if (locked) {
      setNotice(t('previewLocked'), 'lock');
      return;
    }
    if (!snapshot || recovery) return;
    dismissFeedback();
    setPasteFeedback(undefined);
    setEditing(undefined);
    stopDeselect();
    if (selectNode)
      chooseItems([typeof selectNode === 'object' ? selectNode : { nodeId: node.id }]);
    openDrawer(null);
    if (destination !== view) {
      navigation.reveal(node.id);
      setView(destination);
      locateSelection(node.id);
    }
    setInlineEdit({
      view: destination,
      id: node.id,
      path: snapshot.path,
      fragment,
      paragraph,
      documentId: snapshot.id,
      title: value(node, 'title'),
      body: value(node, 'body'),
    });
  }
  async function saveInline(title: string, body: string) {
    const base = inlineEdit;
    if (!base) return;
    await structureChange((root) => {
      const current = flatten(root).find((row) => row.node.id === base.id)?.node;
      if (!current || snapRef.current?.path !== base.path || snapRef.current.id !== base.documentId)
        throw new Error(t('conflictChangedAgain'));
      const patch: Partial<Pick<MindNode, 'title' | 'body'>> = {};
      for (const field of ['title', 'body'] as const) {
        const next = field === 'title' ? title : body;
        if (next === base[field] || next === current[field]) continue;
        if (base[field] !== current[field]) throw new Error(t('conflictChangedAgain'));
        patch[field] = next;
      }
      return Object.keys(patch).length ? [{ type: 'update', id: base.id, ...patch }] : [];
    });
    setInlineEdit((active) => (active === base ? undefined : active));
  }
  const [draftVersion, refreshDraft] = useState(0);
  const draft = useRef<Draft | null>(null);
  function repository() {
    return new DraftRepository(localStorage);
  }
  function persistDraft() {
    const id = draft.current?.documentId ?? snapRef.current?.id;
    if (!id) return;
    try {
      repository().save(id, draft.current, draft.current?.path ?? snapRef.current?.path);
      setLocalError((old) => (old === t('draftStorageError') ? '' : old));
    } catch {
      setLocalError(t('draftStorageError'));
    }
  }
  function updatePreferences(update: Partial<DocumentPreferences>) {
    const next = { ...preferencesRef.current, ...update };
    preferencesRef.current = next;
    setPreferences(next);
    try {
      if (snapRef.current) {
        writePreferences(localStorage, documentKey(snapRef.current), next);
        setLocalError((old) => (old === t('preferencesError') ? '' : old));
      }
    } catch {
      setLocalError(t('preferencesError'));
    }
  }
  const setScheme = (scheme: Numbering) => {
    if (profile.legacy) updatePreferences({ scheme });
    else void perform(() => setDocumentProfile(profile.type, scheme, pageStyle));
  };
  const setArticleTitle = (articleTitle: ArticleTitle) => updatePreferences({ articleTitle });
  const setFontSize = (fontSize: number) =>
    updatePreferences({
      fontSize:
        fontSize === printLayout.official.smallBodyPt
          ? printLayout.official.smallBodyPt
          : printLayout.official.bodyPt,
    });
  const setArabic = (arabic: boolean) => updatePreferences({ arabic });
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const saving = useRef<Promise<void>>();
  const operations = useRef(new OperationQueue());
  const busyActions = useRef(0);
  const pathRef = useRef<string>();
  const editorElement = useRef<HTMLElement>(null);
  const treeFocus = useRef<{ documentId: string; id: string }>();
  const focusRequest = useRef(0);
  const inputFile = useRef<HTMLInputElement>(null);
  const rows = useMemo(() => (snapshot ? flatten(snapshot.root) : []), [snapshot?.root]);
  const originalTableText = useOriginalTables(snapshot, rows, request, sessionId);
  const displayRoot = useMemo(
    () =>
      snapshot && newHeading?.owner === documentKey(snapshot)
        ? projectHeading(snapshot.root, newHeading)
        : snapshot?.root,
    [snapshot?.root, newHeading],
  );
  const review = useReviewSelection(suggestions, rows, documentKey(snapshot));
  const numbers = useMemo(
    () =>
      displayRoot
        ? numberedTitles(
            displayRoot,
            { ...profile, scheme: profile.legacy ? 'official' : scheme },
            profile.legacy && arabic,
          )
        : new Map<string, import('../../numbering.ts').NumberedTitle>(),
    [
      displayRoot,
      profile.legacy,
      profile.matchPosition,
      profile.prefixes,
      profile.originalNumbering,
      scheme,
      arabic,
    ],
  );
  const structurePreview = useMemo(
    () =>
      drawer === 'ai-review' && snapshot && displayRoot === snapshot.root
        ? projectStructure(
            displayRoot,
            review.current,
            { ...profile, scheme: profile.legacy ? 'official' : scheme },
            profile.legacy && arabic,
            numbers,
          )
        : undefined,
    [
      numbers,
      displayRoot,
      snapshot?.root,
      review.current,
      drawer,
      profile.legacy,
      profile.matchPosition,
      profile.prefixes,
      profile.originalNumbering,
      scheme,
      arabic,
    ],
  );
  const liveProjection = useRef(structurePreview);
  liveProjection.current = structurePreview;
  const creatingParentId = locked && !structurePreview ? activeScope.creatingParentId : undefined;
  const reviewStatuses = useMemo(() => {
    const result = new Map<string, 'applied' | 'pending' | 'processing' | 'conflict'>();
    const pending = new Map<string, Set<number> | 'whole'>();
    for (const id of recentAdoption) result.set(id, 'applied');
    for (const batch of suggestions)
      for (const entry of batch.entries) {
        result.set(entry.id, 'pending');
        const prior = pending.get(entry.id);
        if (entry.field !== 'body' || !entry.paragraphs) pending.set(entry.id, 'whole');
        else if (prior !== 'whole') {
          const ordinals = prior ?? new Set<number>();
          for (const ordinal of entry.paragraphs) ordinals.add(ordinal);
          pending.set(entry.id, ordinals);
        }
      }
    for (const conflict of conflicts) result.set(conflict.id, 'conflict');
    return { result, pending };
  }, [recentAdoption, suggestions, conflicts]);
  const statuses = useMemo(() => {
    const result = new Map(reviewStatuses.result);
    const processing = new Map<string, Set<number>>();
    if (locked) {
      const done = new Set([
        ...(progress?.batch.entries.map((e) => e.id) ?? []),
        ...(progress?.unchanged ?? []),
      ]);
      for (const id of activeIds)
        if (!done.has(id) && result.get(id) !== 'conflict') result.set(id, 'processing');
      for (const { nodeId, ordinal } of activeParagraphs ?? []) {
        const ordinals = processing.get(nodeId) ?? new Set<number>();
        ordinals.add(ordinal);
        processing.set(nodeId, ordinals);
      }
    }
    return { result, pending: reviewStatuses.pending, processing };
  }, [reviewStatuses, locked, activeScope, progress]);
  const cardSource = useMemo<MapCardSource>(
    () => ({
      value,
      numbers: structurePreview?.numbers ?? numbers,
      structureMarks: structurePreview?.marks,
      language,
      legacy: profile.legacy,
      statuses: reviewStatuses.result,
    }),
    // The editor reads through its mutable draft ref, including IME and retry windows.
    [numbers, language, profile.legacy, reviewStatuses, draftVersion, structurePreview],
  );
  const navigation = useNavigation(
    snapshot,
    editorElement,
    cardSource,
    review.items,
    structureChange,
    structurePreview?.root ?? displayRoot,
    !!readComposer,
    sessionId,
    !!structurePreview,
    locked,
  );
  const { visible, layout } = navigation;
  const { view, zoom, board, center } = navigation;
  function setView(next: EditorView) {
    if (view !== next) dismissFeedback();
    navigation.setView(next);
  }
  function chooseItems(items: SelectionItem[], source: SelectionSource = 'action') {
    focusRequest.current++;
    stopDeselect();
    if (source === 'action' && items.length) {
      dismissFeedback();
      setReviewSummary((old) => (old?.structure ? old : undefined));
    }
    const previous = navigation.currentSelection.current.items;
    const chosen = items.map((i) =>
      i.scopeKind || i.reviewBatch || source === 'history' || previous.includes(i)
        ? i
        : { ...i, scopeKind: scopeKindOf(i), version: snapshot?.token },
    );
    navigation.setItems(chosen, source);
    syncSelection.current?.(navigation.currentSelection.current.items);
  }
  function setSelection(ids: string[]) {
    chooseItems(nodeItems(ids));
  }
  useEffect(() => {
    stopDeselect();
  }, [view]);
  const selection = useMemo(
    () =>
      newHeading && !newHeading.preserveSelection ? [newHeading.node.id] : navigation.selection,
    [newHeading, navigation.selection],
  );
  const fileKey = documentKey(snapshot);
  const onboarding = useOnboarding(fileKey);
  useEffect(() => {
    if (newHeading && newHeading.owner === fileKey && displayRoot === snapshot?.root) {
      adding.current = undefined;
      setNewHeading(undefined);
      setNotice(t('conflictChangedAgain'), 'warning');
    }
  }, [fileKey, displayRoot, snapshot?.root, newHeading]);
  const orderedItems = useMemo(() => {
    const order = new Map(rows.map(({ node }, index) => [node.id, index]));
    return [...navigation.items].sort(
      (a, b) =>
        (order.get(a.nodeId) ?? 0) - (order.get(b.nodeId) ?? 0) ||
        (a.paragraph ?? 0) - (b.paragraph ?? 0),
    );
  }, [rows, navigation.items]);
  const hasScopedItems = navigation.items.some((i) => i.paragraph !== undefined || i.reviewBatch);
  const scopeModel = navigation.model;
  const scopeFor = (items: SelectionItem[]): AiTargets => {
    const resolved = scopeModel.resolve(items);
    return {
      ...resolved,
      key: instructionSelectionKey(
        fileKey,
        resolved.cards.map((i) => JSON.stringify([itemKey(i), !!i.readOnly])),
      ),
    };
  };
  const targets = useMemo(
    () => scopeFor(newHeading && !newHeading.preserveSelection ? [] : navigation.items),
    [scopeModel, fileKey, navigation.items, newHeading],
  );
  const chatOnlySelection =
    !!navigation.items.length &&
    (targets.conflict || !targets.bodyIds.length || navigation.items.some((i) => i.reviewBatch));
  function pickScope(id: string, paragraph?: number) {
    return scopeModel.pick(id, paragraph);
  }
  const autoTitleIds = useMemo(
    () => (diagnostics === 'import' ? selectedAutoTitles(rows, targets.ids) : []),
    [diagnostics, rows, targets],
  );
  async function generateTitles() {
    await requestAi('title', autoTitleIds, t('autoTitleInstruction'), expansion, (saved) => {
      if (!currentDocument() || latestTargets.current.key !== targets.key) return false;
      const eligible = selectedAutoTitles(flatten(saved.root), targets.ids);
      return (
        eligible.length === autoTitleIds.length && eligible.every((id, i) => id === autoTitleIds[i])
      );
    });
  }
  function nodeTargets(id: string) {
    return scopeFor(
      id !== newHeading?.node.id && numbers.has(id)
        ? [{ nodeId: id, scopeKind: 'node', version: snapshot?.token }]
        : [],
    );
  }
  const targetNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const { node } of rows) {
      const heading = numbers.get(node.id)!;
      const title = nodeTitleParts(node, value(node, 'title'), heading, profile.legacy).text;
      let position: string;
      if (!heading.depth) position = t('targetDocument');
      else if (node.kind === 'preamble') position = t('targetPreamble');
      else if (profile.originalNumbering) {
        names.set(node.id, heading.prefix + title);
        continue;
      } else if (scheme === 'none')
        position = heading.path
          .map((n, i) =>
            t(i === 0 ? 'chapterPosition' : i === 1 ? 'sectionPosition' : 'itemPosition').replace(
              '{n}',
              String(n),
            ),
          )
          .join(language.startsWith('zh') ? '' : ', ');
      else position = heading.path.join('.');
      names.set(node.id, title && title !== position ? position + ' ' + title : position);
    }
    return names;
  }, [rows, numbers, draftVersion, profile.legacy, profile.originalNumbering, language, scheme]);
  function targetName(id: string) {
    return targetNames.get(id) ?? t('referenceDeleted');
  }
  function targetLine(label: CopyKey, ids: string[], count = ids.length) {
    return t(label)
      .replace('{n}', String(count))
      .replace('{names}', () => ids.map(targetName).join(' · '));
  }
  useEffect(
    () =>
      setInlineEdit((old) =>
        old?.view === view && old.path === snapshot?.path && old.documentId === snapshot?.id
          ? old
          : undefined,
      ),
    [snapshot?.path, snapshot?.id, view],
  );
  const latestTargets = useRef(targets);
  latestTargets.current = targets;
  function instructionFor(scope: AiTargets) {
    return instructionForSelection(instructionDraft, scope.key);
  }
  const instruction = instructionFor(targets);
  function setInstruction(text: string, scope = targets) {
    setInstructionDraft({ key: scope.key, text });
  }
  useEffect(() => setInstructionDraft({ key: targets.key, text: '' }), [targets.key]);
  const aiReviewCount = suggestions.reduce((count, b) => count + b.entries.length, 0);
  useEffect(() => {
    if (aiReviewCount) onboarding.offer('review');
  }, [fileKey, aiReviewCount, onboarding.offer]);
  useEffect(() => setReviewSummary(undefined), [fileKey]);
  useEffect(() => {
    if (!locked && !aiReviewCount && reviewSummary && !reviewSummary.structure)
      showFeedback({ type: 'review' });
  }, [reviewSummary, aiReviewCount, locked]);
  function enterReview(key = review.current?.key) {
    if (!key) return;
    review.select(key);
    const field = review.byKey.get(key)?.entry.field;
    if (field !== 'structure' && field !== 'title') setView('preview');
    openDrawer('ai-review');
  }
  function announceSuggestions(field = review.current?.entry.field) {
    setReviewSummary(undefined);
    setPaperMode('markup');
    openDrawer('ai-review');
    if (field !== 'structure' && field !== 'title') setView('preview');
  }
  // One paper activation entry point for pointer, touch and keyboard.
  function activatePaperSuggestion(key: string) {
    const item = review.byKey.get(key);
    if (!item) return;
    review.select(key, false);
    openDrawer('ai-review');
  }
  const wasLocked = useRef(false);
  const priorBatches = useRef(new Set<string>());
  const stagedReview =
    useRef<Pick<State, 'suggestions' | 'suggestionToken' | 'queueNotice' | 'queueWarning'>>();
  useEffect(() => {
    if (wasLocked.current && !locked) {
      if (aiReviewCount) announceSuggestions(suggestions.at(-1)?.entries[0]?.field);
      else if (!stoppedGeneration.current && !integrityAlert && snapRef.current)
        setReviewSummary({
          owner: fileKey,
          adopted: 0,
          discarded: 0,
          edited: 0,
          historyIds: [],
          token: snapRef.current.token,
        });
      stoppedGeneration.current = false;
    }
    wasLocked.current = locked;
  }, [locked, aiReviewCount]);
  function setDiagnostics(value: 'import' | 'references' | null) {
    if (value) setDrawer(null);
    setDiagnosticsState(value);
    setMenu(false);
  }
  /* Typeset style. */
  function setUiStyle(next: EditorStyle) {
    if (next !== uiStyle) navigation.captureStyleAnchor();
    writeUiStyle(next);
  }
  useLayoutEffect(() => {
    if (previousUiStyle.current !== uiStyle) {
      previousUiStyle.current = uiStyle;
      navigation.restoreStyleAnchor();
    }
  }, [uiStyle]);
  function captureTitleEdit(
    input?: HTMLInputElement | HTMLTextAreaElement | null,
    kind?: SuspendedTitleEdit['kind'],
    nodeId?: string,
  ): boolean {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const el =
      input ??
      (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')
        ? (active as HTMLInputElement | HTMLTextAreaElement)
        : null);
    if (!el || (editorElement.current?.contains && !editorElement.current.contains(el))) {
      return false;
    }
    let resolvedKind: SuspendedTitleEdit['kind'] | undefined;
    let resolvedId: string | undefined;
    let field: 'title' | 'body' | undefined;
    if (
      newHeading &&
      (!kind || kind === 'newHeading') &&
      (!nodeId || nodeId === newHeading.node.id) &&
      (input || el.classList?.contains('mw-title-input'))
    ) {
      resolvedKind = 'newHeading';
      resolvedId = newHeading.node.id;
    } else if (
      editing &&
      (!kind || kind === 'editing') &&
      (!nodeId || nodeId === editing) &&
      (input || el.classList?.contains('mw-title-input'))
    ) {
      resolvedKind = 'editing';
      resolvedId = editing;
    } else if (
      inlineEdit &&
      (!kind || kind === 'inline') &&
      (!nodeId || nodeId === inlineEdit.id) &&
      el.closest?.('.mw-inline-editor, .mw-paper-edit')
    ) {
      resolvedKind = 'inline';
      resolvedId = inlineEdit.id;
      field =
        inlineEdit.view === 'preview'
          ? inlineEdit.paragraph
            ? 'body'
            : 'title'
          : el.tagName === 'TEXTAREA'
            ? 'body'
            : 'title';
    } else {
      return false;
    }
    suspendedEdit.current = {
      kind: resolvedKind,
      nodeId: resolvedId,
      field,
      selectionStart: el.selectionStart ?? null,
      selectionEnd: el.selectionEnd ?? null,
      selectionDirection: el.selectionDirection ?? null,
      documentId: documentKey(snapRef.current),
    };
    clearTimeout(saveTimer.current);
    return true;
  }
  function suspendTitleEditOnBlur(
    kind: 'editing' | 'newHeading',
    nodeId: string,
    event: React.FocusEvent<HTMLInputElement>,
  ): boolean {
    if (suspendedEdit.current?.kind === kind && suspendedEdit.current.nodeId === nodeId) {
      clearTimeout(saveTimer.current);
      return true;
    }
    const next = event.relatedTarget as HTMLElement | null;
    if (
      next &&
      (!editorElement.current?.contains || editorElement.current.contains(next)) &&
      next.closest?.('.mw-topbar, .mw-settings')
    ) {
      return captureTitleEdit(event.currentTarget, kind, nodeId);
    }
    return false;
  }
  function applyTitleEditRestore(target: SuspendedTitleEdit): boolean {
    if (target.documentId !== documentKey(snapRef.current)) return false;
    if (target.kind === 'editing' && editing !== target.nodeId) return false;
    if (target.kind === 'newHeading' && newHeading?.node.id !== target.nodeId) return false;
    if (target.kind === 'inline' && inlineEdit?.id !== target.nodeId) return false;
    const root = editorElement.current;
    if (!root?.querySelectorAll) return false;
    let el: HTMLInputElement | HTMLTextAreaElement | null = null;
    if (target.kind === 'inline') {
      el = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        inlineEdit?.view === 'preview'
          ? '.mw-paper-edit textarea'
          : target.field === 'body'
            ? '.mw-inline-editor textarea'
            : '.mw-inline-editor input',
      );
    } else {
      const inputs = root.querySelectorAll<HTMLInputElement>('.mw-title-input');
      for (const candidate of inputs) {
        const host = candidate.closest?.<HTMLElement>('[data-node-id]');
        if (!host || host.dataset.nodeId === target.nodeId) {
          el = candidate;
          break;
        }
      }
    }
    if (!el) return false;
    focusWithoutSelecting(el);
    if (
      typeof el.setSelectionRange === 'function' &&
      target.selectionStart !== null &&
      target.selectionEnd !== null
    ) {
      const len = el.value.length;
      el.setSelectionRange(
        Math.min(target.selectionStart, len),
        Math.min(target.selectionEnd, len),
        target.selectionDirection ?? undefined,
      );
    }
    return true;
  }
  function restoreTitleEdit(): boolean {
    const saved = suspendedEdit.current;
    if (!saved) return !!pendingCaretRestore.current;
    suspendedEdit.current = null;
    pendingCaretRestore.current = saved;
    return true;
  }
  function commitSuspendedTitleEdit() {
    const saved = suspendedEdit.current;
    suspendedEdit.current = null;
    pendingCaretRestore.current = null;
    if (!saved || saved.documentId !== documentKey(snapRef.current)) return;
    if (saved.kind === 'editing' && editing === saved.nodeId) {
      if (composingNodes.current.has(saved.nodeId)) return;
      const node = rows.find((r) => r.node.id === saved.nodeId)?.node;
      if (node) {
        const raw = value(node, 'title');
        const editable = nodeTitleParts(node, raw, numbers.get(node.id), profile.legacy).editable;
        if (editable.trim() && raw.length <= 500) setEditing(undefined);
      }
      void perform(flush);
    } else if (saved.kind === 'newHeading' && newHeading?.node.id === saved.nodeId) {
      void perform(() => finishHeading(headingText.current, 'blur'));
    }
  }
  useLayoutEffect(() => {
    const pending = pendingCaretRestore.current;
    if (!pending || drawer || menu) return;
    pendingCaretRestore.current = null;
    applyTitleEditRestore(pending);
  }, [drawer, menu, uiStyle]);
  const handleSuspendedBoundary = useRef<(event: Event) => void>();
  handleSuspendedBoundary.current = (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !suspendedEdit.current) return;
    if (!editorElement.current?.contains(target)) {
      if (event.type === 'pointerdown' && !drawer && !menu) commitSuspendedTitleEdit();
      return;
    }
    if (target.closest('.mw-topbar, .mw-settings')) return;
    if (target.closest('.mw-title-input, .mw-inline-editor, .mw-paper-edit')) {
      suspendedEdit.current = null;
      pendingCaretRestore.current = null;
      return;
    }
    commitSuspendedTitleEdit();
  };
  function openDrawer(value: typeof drawer) {
    if (drawer === 'paste' && value !== 'paste') {
      setPasteText('');
      setPastePreview(null);
    }
    if (value && value !== 'settings') commitSuspendedTitleEdit();
    if (value === null && drawer === 'settings') restoreTitleEdit();
    if (value) {
      setDiagnosticsState(null);
      setSearchOpen(false);
    }
    if (value !== 'export' && value !== 'export-formats') {
      setExportSource(undefined);
      setSourcePrompt(undefined);
    }
    setDrawer(value);
    setMenu(false);
  }
  const helpOrigin = useRef<HTMLElement | null>(null);
  function openHelp(origin?: HTMLElement | null) {
    helpOrigin.current = origin ?? (document.activeElement as HTMLElement);
    openDrawer('help');
  }
  function closeHelp() {
    openDrawer(null);
    focusWithoutSelecting(
      helpOrigin.current?.isConnected ? helpOrigin.current : editorElement.current,
    );
  }
  const labels = useMemo(
    () => new Map([...numbers].map(([id, n]) => [id, profile.legacy ? n.label : n.heading])),
    [numbers, profile.legacy],
  );
  const references = useMemo(
    () => (snapshot ? checkReferences(snapshot.root, !!snapshot.originalNumbering) : []),
    [snapshot?.root, snapshot?.originalNumbering],
  );
  const selected = rows.find((r) => r.node.id === selection[selection.length - 1])?.node;
  const call = useCallback(
    <T>(method: string, args: object = {}) =>
      request<T>(method, { sessionId, path: pathRef.current, ...args }),
    [request, sessionId],
  );
  function isCurrentGeneration(generation: number) {
    return mounted.current && generation === documentEpoch.current;
  }
  function currentDocument(token?: string) {
    return (
      !switching.current &&
      isCurrentGeneration(renderEpoch) &&
      documentKey(snapshot) === documentKey(snapRef.current) &&
      (token === undefined || token === snapRef.current?.token)
    );
  }
  function isOpenDocument({ path, documentId }: SidebarTarget) {
    return path === pathRef.current && (!documentId || documentId === snapRef.current?.id);
  }
  async function documentRequest<T>(method: string, args: object = {}, current = currentDocument) {
    if (!current()) return;
    try {
      const result = await call<T>(method, { path: snapshot?.path, ...args });
      if (current()) return result;
    } catch (error) {
      if (current()) throw error;
    }
  }
  useEffect(() => {
    if (drawer !== 'export' || !exportReview) return;
    let alive = true;
    void perform(async () => {
      const check = await call<ExportCheck>('export-check', {
        scheme,
        articleTitle,
      });
      if (alive) setExportReview({ ...check, format: exportReview.format });
    });
    return () => {
      alive = false;
    };
  }, [drawer, scheme, articleTitle, snapshot?.token, suggestions]);
  useEffect(() => {
    if (drawer !== 'revisions' || revisionData?.token === snapshot?.token) return;
    let alive = true;
    void perform(async () => {
      const data = await call<{ rows: RevisionRow[]; token: string; hasSource: boolean }>(
        'revisions',
      );
      if (alive) setRevisionData(data);
    });
    return () => {
      alive = false;
    };
  }, [drawer, snapshot?.token]);
  function acceptSuggestions(
    result: Pick<State, 'suggestions' | 'suggestionToken' | 'queueNotice' | 'queueWarning'>,
  ) {
    if (!result.suggestions) return;
    priorBatches.current = new Set(result.suggestions.map((b) => b.id));
    knownSuggestions.current = result.suggestionToken;
    setSuggestions(result.suggestions);
    setQueueNotice(
      result.queueNotice ? { message: result.queueNotice, warning: !!result.queueWarning } : null,
    );
  }
  function accept(s: Snapshot, recovered = false, fromDisk = false, historyFrom?: string) {
    const old = snapRef.current;
    const same = documentKey(old) === documentKey(s);
    if (!fromDisk && old && (!same || (old.revision > s.revision && historyFrom !== old.token)))
      return;
    if (same && fromDisk && old?.token !== s.token) navigation.keepReading();
    if (!fromDisk || !same) navigation.resumeLayout();
    if (same && old?.detection && !s.detection)
      s = { ...s, detection: old.detection, importSummary: old.importSummary };
    if (old?.token !== s.token || !same) {
      stateEpoch.current++;
      setFeedback((old) => (same && old?.type === 'status' ? old : undefined));
    }
    if (!same || old?.token !== s.token)
      setPasteFeedback((old) => (same && old?.stage === 'section' ? old : undefined));
    if (!same) {
      openedDocument.current++;
      writeError('');
      setErrorDetails('');
      setIntegrityAlert(null);
      documentEpoch.current++;
      priorBatches.current = new Set();
      stagedReview.current = undefined;
      wasLocked.current = false;
      stopDeselect();
      navigation.setSelection([]);
      setEditing(undefined);
      suspendedEdit.current = null;
      pendingCaretRestore.current = null;
      adding.current = undefined;
      setNewHeading(undefined);
      setInlineEdit(undefined);
      setPasteText('');
      setPastePreview(null);
      setActiveScope({ ids: [], mode: '' });
      setRecentAdoption([]);
      anchor.current = undefined;
      treeFocus.current = undefined;
      if (draft.current) persistDraft();
      draft.current = null;
      setConflicts([]);
      conflictSnapshot.current = undefined;
      try {
        const settings = readPreferences(localStorage, documentKey(s), s.id);
        preferencesRef.current = settings;
        setPreferences(settings);
        setRecovery(repository().load(s.id, s.path));
      } catch {
        setLocalError(t('draftStorageError'));
      }
      knownProgress.current = undefined;
      setProgress(undefined);
      setPreviewSection('');
      knownDrafts.current = undefined;
      setReviewRequest(undefined);
      setReviewDrafts([]);
      setRevising([]);
      knownSuggestions.current = undefined;
      setSuggestions([]);
      setPaperMode('markup');
      setQueueNotice(null);
      setExportSource(undefined);
      setSourcePrompt(undefined);
      setExportLocation(undefined);
      setExportReceipt(undefined);
      setExportReview(null);
      setDrawer(null);
      setSearchOpen(false);
      setDiagnostics(null);
      setExpansion(s.expansionDefault ?? 'one');
      setOutlineEditing(undefined);
      setStartOverlay(false);
      setRemoveDialogOpen(false);
    }
    if (!same || old?.token !== s.token) {
      // Undo/redo moves the cursor while the last recorded adoption keeps its ID.
      const newlyAdopted =
        same && !recovered && !s.canRedo && s.adoptionId && s.adoptionId !== old?.adoptionId;
      setRecentAdoption(newlyAdopted ? (s.adoptedIds ?? []) : []);
    }
    if (s.deletionReviews) {
      acceptSuggestions(s.deletionReviews);
      reviewSnapshot.current = s.token;
    }
    if (importReceipt.current && documentKey(importReceipt.current) === documentKey(s)) {
      const { detection, importSummary } = importReceipt.current;
      importReceipt.current = undefined;
      s = { ...s, detection, importSummary };
      if (!s.originalNumbering) setDiagnostics('import');
    }
    snapRef.current = s;
    setSnapshot(s);
    pathRef.current = s.path;
  }
  function resetToUnbound(nextFiles?: State['files']) {
    openedDocument.current++;
    writeError('');
    setErrorDetails('');
    setIntegrityAlert(null);
    documentEpoch.current++;
    stateEpoch.current++;
    priorBatches.current = new Set();
    stagedReview.current = undefined;
    wasLocked.current = false;
    stopDeselect();
    navigation.setSelection([]);
    setEditing(undefined);
    suspendedEdit.current = null;
    pendingCaretRestore.current = null;
    adding.current = undefined;
    setNewHeading(undefined);
    setInlineEdit(undefined);
    setPasteText('');
    setPastePreview(null);
    setPasteFeedback(undefined);
    setActiveScope({ ids: [], mode: '' });
    setRecentAdoption([]);
    anchor.current = undefined;
    treeFocus.current = undefined;
    draft.current = null;
    setConflicts([]);
    conflictSnapshot.current = undefined;
    setRecovery(null);
    knownProgress.current = undefined;
    setProgress(undefined);
    setPreviewSection('');
    knownDrafts.current = undefined;
    setReviewRequest(undefined);
    setReviewDrafts([]);
    setRevising([]);
    knownSuggestions.current = undefined;
    setSuggestions([]);
    setReviewSummary(undefined);
    setPaperMode('markup');
    setQueueNotice(null);
    setExportSource(undefined);
    setSourcePrompt(undefined);
    setExportLocation(undefined);
    setExportReceipt(undefined);
    setExportReview(null);
    setDrawer(null);
    setMenu(false);
    setSearchOpen(false);
    setDiagnostics(null);
    setOutlineEditing(undefined);
    setStartOverlay(false);
    setCreating(false);
    setNewTitle('');
    setRemoveDialogOpen(false);
    setLocked(false);
    snapRef.current = null;
    setSnapshot(null);
    pathRef.current = undefined;
    if (nextFiles !== undefined) setFiles(nextFiles);
  }
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const requestedPath = pathRef.current,
        epoch = stateEpoch.current;
      try {
        const result = await call<State>('state', {
          known: snapRef.current?.token,
          knownSuggestions: knownSuggestions.current,
          knownDrafts: knownDrafts.current,
          knownProgress: knownProgress.current,
        });
        if (!alive) return;
        if (
          !switching.current &&
          epoch === stateEpoch.current &&
          requestedPath === pathRef.current
        ) {
          if (result.snapshot === null && (result.removedPath || snapRef.current)) {
            const fallbackTitle =
              result.removedTitle ||
              snapRef.current?.root.title ||
              (result.removedPath ?? '').replace(/(?:\.(?:导图|mindmap|mindwrite|json))+$/iu, '');
            const wasRemovedElsewhere = !!result.removedPath;
            resetToUnbound(result.files);
            if (wasRemovedElsewhere) {
              writingBridge?.dismiss(sessionId);
              writingBridge?.updateSession(sessionId, result);
              showFeedback({ type: 'removed-elsewhere', title: fallbackTitle });
            }
            pollHealthRef.current = healthy;
            setPollHealth(healthy);
            setLoaded(true);
            if (alive) timer = setTimeout(poll, retryDelay(pollHealthRef.current));
            return;
          }
          if (
            result.snapshot &&
            documentKey(result.snapshot) === documentKey(snapRef.current) &&
            result.snapshot.revision < snapRef.current!.revision
          )
            setNotice(t('restoredVersion'), 'warning');
          if (result.suggestions || result.locked || wasLocked.current) navigation.keepReading();
          if (result.snapshot) accept(result.snapshot, result.alert?.kind === 'restored', true);
          setFiles((old) =>
            old.length === result.files.length &&
            old.every(
              (file, i) =>
                file.path === result.files[i].path &&
                file.title === result.files[i].title &&
                file.pending === result.files[i].pending &&
                file.sourceFile === result.files[i].sourceFile,
            )
              ? old
              : result.files,
          );
          if (result.progress && result.locked) {
            knownProgress.current = result.progress.stamp;
            setProgress(result.progress);
          }
          setLocked(result.locked);
          if (result.reviewDrafts) {
            setReviewDrafts(result.reviewDrafts);
            knownDrafts.current = result.draftToken;
          }
          const revisingKeys = result.revising?.map((r) => reviewKey(r.batchId, r.id)) ?? [];
          setRevising((old) =>
            old.length === revisingKeys.length && old.every((k, i) => k === revisingKeys[i])
              ? old
              : revisingKeys,
          );
          const active = result.scope ?? { ids: [], mode: '', paragraphs: undefined };
          setActiveScope((old) =>
            old.mode === active.mode &&
            old.creatingParentId === active.creatingParentId &&
            old.ids.length === active.ids.length &&
            old.ids.every((id, i) => id === active.ids[i]) &&
            JSON.stringify(old.paragraphs ?? []) === JSON.stringify(active.paragraphs ?? [])
              ? old
              : active,
          );
          setIntegrityAlert(result.alert ?? null);
          const queue = result.suggestions ? result : stagedReview.current;
          if (queue?.suggestions) {
            const added = queue.suggestions.findLast(
              (batch) => !priorBatches.current.has(batch.id),
            );
            const field = added?.entries[0]?.field;
            if (result.locked && (field === 'structure' || field === 'title')) {
              // The host may have published a durable batch before the model
              // finishes its turn. Reveal it together with enabled review actions.
              stagedReview.current = queue;
              knownSuggestions.current = queue.suggestionToken;
            } else {
              stagedReview.current = undefined;
              if (added && knownSuggestions.current && !result.locked) announceSuggestions(field);
              acceptSuggestions(queue);
            }
          }
          reviewSnapshot.current = snapRef.current?.token;
          pollHealthRef.current = healthy;
          setPollHealth(healthy);
          setLoaded(true);
        }
      } catch (e) {
        if (alive && !switching.current && epoch === stateEpoch.current) {
          pollHealthRef.current = pollFailed(
            pollHealthRef.current,
            e instanceof Error ? e.message : String(e),
          );
          setPollHealth(pollHealthRef.current);
        }
      }
      if (alive) timer = setTimeout(poll, retryDelay(pollHealthRef.current));
    }
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [call]);
  const flushOnClose = useRef<() => Promise<void>>();
  flushOnClose.current = flush;
  useEffect(() => {
    const address = tab.navigation.address;
    const match = /^dsh-resource:\/\/file\/session\/[^/]+\/(.+)$/.exec(address.split(/[?#]/)[0]);
    const params = tab.navigation.params;
    const path = match
      ? match[1].split('/').map(decodeURIComponent).join('/')
      : params && 'path' in params
        ? params.path
        : undefined;
    const targetId = params && 'documentId' in params ? params.documentId : undefined;
    if (!path) return;
    if (!switching.current && isOpenDocument({ path, documentId: targetId })) {
      lastSidebarRead.current++;
      return;
    }
    void perform(() => selectDocument(path, !match, targetId));
  }, [tab.navigation.address, tab.navigation.revision]);
  useEffect(() => {
    mounted.current = true;
    const handler = (e: BeforeUnloadEvent) => {
      if (draft.current) {
        void flushOnClose.current?.().catch(() => {});
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => {
      mounted.current = false;
      window.removeEventListener('beforeunload', handler);
      clearTimeout(saveTimer.current);
      void flushOnClose.current?.().catch(() => {});
    };
  }, []);
  async function perform(work: () => Promise<void>) {
    setBusy(true);
    busyActions.current++;
    try {
      await work();
    } catch (e) {
      const failure = e as { message?: string; code?: string; details?: object };
      if (failure.code === 'NOT_FOUND' && snapRef.current) {
        const oldPath = snapRef.current.path;
        const oldTitle = snapRef.current.root.title;
        const latest = await call<State>('state', { path: undefined }).catch(() => undefined);
        const nextFiles = latest?.files ?? files.filter((f) => f.path !== oldPath);
        resetToUnbound(nextFiles);
        writingBridge?.dismiss(sessionId);
        writingBridge?.updateSession(sessionId, {
          files: nextFiles,
          snapshot: null,
          locked: false,
          removedPath: oldPath,
          removedTitle: oldTitle,
        });
        showFeedback({ type: 'removed-elsewhere', title: oldTitle });
        return;
      }
      const safe =
        failure.code ||
        (/[\u4e00-\u9fff]/.test(failure.message ?? '') &&
          !/(?:[A-Z]:\\|\/[^\s/]+\/|E[A-Z]{3,}|Error:)/.test(failure.message ?? ''));
      setError(
        safe ? (failure.message ?? t('retryHint')) : t('retryHint'),
        failure.details && Object.keys(failure.details).length
          ? JSON.stringify(failure.details, null, 2)
          : safe
            ? ''
            : String(e),
      );
    } finally {
      if (--busyActions.current === 0) setBusy(false);
    }
  }
  function value(n: MindNode, field: 'title' | 'body' | 'note') {
    return draft.current?.changes[n.id]?.[field] ?? n[field] ?? '';
  }
  function edit(n: MindNode, field: 'title' | 'body' | 'note', text: string) {
    if (recoveryRef.current) {
      setError(t('chooseRecovery'));
      return;
    }
    if (!snapRef.current) return;
    setPasteFeedback(undefined);
    draft.current = editDraft(snapRef.current, draft.current, n, field, text);
    persistDraft();
    refreshDraft((x) => x + 1);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      if (!composingNodes.current.size && !conflictSnapshot.current) void perform(flush);
    }, 550);
  }
  function flush() {
    return operations.current.run(flushNow);
  }
  async function flushNow(): Promise<void> {
    clearTimeout(saveTimer.current);
    if (recoveryRef.current) throw new Error(t('chooseRecovery'));
    if (composingNodes.current.size) throw new Error(t('compositionWait'));
    if (conflictSnapshot.current) throw new Error(t('chooseConflicts'));
    if (saving.current) {
      await saving.current;
      if (draft.current) return flushNow();
      return;
    }
    const pending = draft.current;
    if (!pending) return;
    let sent = structuredClone(pending);
    const task = (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        let result: Snapshot;
        try {
          result = await call<Snapshot>('change', {
            path: sent.path,
            revision: sent.revision,
            token: sent.token,
            operations: Object.entries(sent.changes).map(([id, changes]) => ({
              type: 'update',
              id,
              ...changes,
            })),
          });
        } catch (error) {
          if (!mounted.current || (error as { code?: string }).code !== 'CONFLICT' || attempt === 2)
            throw error;
          const latest = (await call<State>('state', { path: sent.path })).snapshot;
          if (!latest) throw error;
          prepareMerge(latest);
          if (conflictSnapshot.current) throw new Error(t('chooseConflicts'));
          if (!draft.current) return;
          sent = structuredClone(draft.current);
          continue;
        }
        draft.current = acknowledgeDraft(draft.current, sent, result);
        try {
          repository().acknowledge(sent, result);
          setLocalError((old) => (old === t('draftStorageError') ? '' : old));
        } catch {
          setLocalError(t('draftStorageError'));
        }
        if (documentKey(snapRef.current) === documentKey(result)) accept(result);
        refreshDraft((x) => x + 1);
        return;
      }
    })();
    saving.current = task;
    try {
      await task;
    } finally {
      saving.current = undefined;
    }
  }
  async function change(operations: Operation[]) {
    return enqueueChange(operations);
  }
  function enqueueChange(batch: Operation[]) {
    const owner = documentKey(snapshot);
    return operations.current.run(async () => {
      if (owner !== documentKey(snapRef.current) || switching.current) return;
      await flushNow();
      const s = snapRef.current!;
      accept(
        await call<Snapshot>('change', { revision: s.revision, token: s.token, operations: batch }),
      );
    });
  }
  type SelectionClick = Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'> & {
    nativeEvent?: MouseEvent;
    detail?: number;
  };
  function selectItem(item: SelectionItem, e: SelectionClick, order: SelectionItem[]) {
    stopDeselect();
    const direct = preferChapterHint(e.nativeEvent);
    if (!direct && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.detail && e.detail > 1) return;
    const current = navigation.currentSelection.current.items;
    const clicked = pickScope(item.nodeId, item.paragraph);
    const owner = current.find(
      (i) => addressKey(i) !== addressKey(clicked) && scopeModel.covers(i, clicked),
    );
    if ((direct || e.ctrlKey || e.metaKey) && !e.shiftKey && owner) {
      setNotice(t('scopeIncluded').replace('{name}', () => targetName(owner.nodeId)));
      return current;
    }
    const next = clickSelection(
      current,
      clicked,
      anchor.current,
      e.shiftKey && !direct ? order.map((i) => pickScope(i.nodeId, i.paragraph)) : [],
      !!(direct || e.ctrlKey || e.metaKey),
      e.shiftKey && !direct,
    );
    if (!e.shiftKey || direct) anchor.current = item;
    if (!next.length && !direct && !e.ctrlKey && !e.metaKey && e.detail === 1) {
      // The second click of a native double click must reach the same, still selected, editor.
      deselectTimer.current = setTimeout(() => {
        if (currentDocument()) chooseItems([], 'click');
      }, 500);
    } else chooseItems(next, e.shiftKey ? 'range' : 'click');
    if (navigation.hasContent && next.length) onboarding.offer('selection', direct);
    return next;
  }
  function outlineParagraphOrder() {
    const elements =
      navigation.outline.current?.querySelectorAll<HTMLElement>('p[data-body-ordinal]');
    if (elements)
      return Array.from(elements, (el) => ({
        nodeId: el.dataset.nodeId!,
        paragraph: Number(el.dataset.bodyOrdinal),
      }));
    return visible.flatMap(({ node }) =>
      naturalParagraphs(value(node, 'body')).map((p) => ({
        nodeId: node.id,
        paragraph: p.ordinal,
      })),
    );
  }
  function select(id: string, e: SelectionClick) {
    if (id === adding.current?.node.id) return;
    focusRequest.current++;
    if (snapRef.current) treeFocus.current = { documentId: documentKey(snapRef.current), id };
    navigation.markReading(id);
    if (outlineEditing !== id || e.ctrlKey || e.metaKey || e.shiftKey) setOutlineEditing(undefined);
    const chapter = snapshot && ancestors(snapshot.root, id)[1];
    if (chapter) navigation.setChapter(chapter.id);
    const next = selectItem(
      { nodeId: id },
      e.detail &&
        !(e.nativeEvent as PointerEvent | undefined)?.pointerType &&
        treePointer.current?.id === id
        ? { ...e, nativeEvent: { pointerType: treePointer.current.type } as PointerEvent }
        : e,
      e.shiftKey ? visible.map((r) => ({ nodeId: r.node.id })) : [],
    );
    if (view === 'map' && e.detail === 0 && next?.length === 1)
      navigation.ensure(next[0].nodeId, true);
  }
  const preserveFocusSelection = useRef(false);
  function focusWithoutSelecting(element?: HTMLElement | null) {
    preserveFocusSelection.current = true;
    try {
      element?.focus({ preventScroll: true });
    } finally {
      preserveFocusSelection.current = false;
    }
  }
  function focusProps(id: string, selectOnFocus = true) {
    return {
      onPointerDown: (event: React.PointerEvent) => {
        if (event.button === 1) {
          // Let the browser/host handle the auxiliary button. Its native focus must not select a new AI target.
          preserveFocusSelection.current = true;
          setTimeout(() => {
            preserveFocusSelection.current = false;
          }, 0);
          return;
        }
        if (event.button !== 0) return;
        // A click owns pointer selection. Focusing its title first would also select on drags.
        preserveFocusSelection.current = true;
      },
      onMouseDown: (event: React.MouseEvent) => {
        // Touch sends compatibility mousedown/focus after pointerup.
        if (event.button === 0) {
          preserveFocusSelection.current = true;
          setTimeout(() => {
            preserveFocusSelection.current = false;
          }, 0);
        }
      },
      onPointerCancel: () => {
        preserveFocusSelection.current = false;
      },
      onPointerUp: () => {
        preserveFocusSelection.current = false;
      },
      onFocus: () => {
        if (selectOnFocus && !preserveFocusSelection.current)
          chooseItems([pickScope(id)], 'keyboard');
        preserveFocusSelection.current = false;
      },
      onClick: (event: React.MouseEvent) => event.stopPropagation(),
    };
  }
  function clearSelection() {
    anchor.current = undefined;
    chooseItems([], 'clear');
  }
  function replaceSelection(ids: string[], preferChapter = false) {
    chooseItems(
      ids.map((id) => pickScope(id)),
      'box',
    );
    if (ids.length && navigation.hasContent) onboarding.offer('selection', preferChapter);
  }
  function rememberSelection() {
    const previousAnchor = anchor.current;
    return () => {
      const current = snapRef.current;
      if (!current || documentKey(current) !== fileKey) return;
      const valid = new Set(flatten(current.root).map(({ node }) => node.id));
      anchor.current =
        previousAnchor && valid.has(previousAnchor.nodeId) ? previousAnchor : undefined;
      chooseItems(navigation.items.filter((item) => valid.has(item.nodeId)));
    };
  }
  function selectLevel() {
    const depth = rows.find((row) => row.node.id === selection.at(-1))?.depth ?? 1;
    const ids = rows.filter((row) => row.depth === depth).map((row) => row.node.id);
    if (ids.length && navigation.hasContent) onboarding.offer('selection');
    setSelection(ids);
  }
  function selectChapter() {
    let row = rows.find((row) => row.node.id === selection.at(-1));
    while (row && row.depth > 1) row = rows.find((parent) => parent.node.id === row!.parent?.id);
    if (!row) return;
    if (navigation.hasContent) onboarding.offer('selection');
    chooseItems([pickScope(row.node.id)]);
  }
  async function add(child: boolean, target = selected, source?: 'plus' | 'menu') {
    const s = snapRef.current;
    if (!s || !target || locked || recoveryRef.current || adding.current || switching.current)
      return;
    const row = flatten(s.root).find((r) => r.node.id === target.id);
    const parent = child ? row?.node : row?.parent;
    if (!parent || parent.kind === 'preamble') return;
    const next: NewHeading = {
      owner: documentKey(s),
      parentId: parent.id,
      afterId: child ? undefined : target.id,
      preserveSelection:
        source === 'menu' && (targets.ids.length !== 1 || targets.ids[0] !== target.id),
      node: { id: crypto.randomUUID(), title: '', body: '', children: [], collapsed: false },
    };
    adding.current = next;
    headingText.current = '';
    setNewHeading(next);
    setEditing(undefined);
    setInlineEdit(undefined);
    openDrawer(null);
    if (view === 'map' && navigation.hideLabels) navigation.readable(target.id);
    navigation.unfold(next.node.id, projectHeading(s.root, next));
    if (source === 'plus') onboarding.offer('plus');
  }
  async function finishHeading(text: string, reason: 'enter' | 'blur' | 'escape') {
    const item = newHeading;
    if (!item || adding.current !== item || submittingHeading.current === item) return;
    const title = text.trim();
    if (!title || reason === 'escape') {
      if (reason === 'enter') return;
      adding.current = undefined;
      setNewHeading(undefined);
      if (reason === 'escape') locateSelection(item.afterId ?? item.parentId);
      return;
    }
    if (locked || recoveryRef.current) return;
    submittingHeading.current = item;
    const focus = focusRequest.current;
    try {
      await operations.current.run(async () => {
        await flushNow();
        const s = snapRef.current;
        if (!s || documentKey(s) !== item.owner || adding.current !== item) return;
        const parent = flatten(s.root).find((r) => r.node.id === item.parentId)?.node;
        const index = parent ? headingIndex(parent, item.afterId) : -1;
        if (index < 0) throw new Error(t('conflictChangedAgain'));
        const result = await call<Snapshot>('change', {
          path: s.path,
          revision: s.revision,
          token: s.token,
          operations: [{ type: 'add', parentId: item.parentId, index, nodes: [{ title }] }],
        });
        if (adding.current !== item || documentKey(snapRef.current) !== item.owner) return;
        const id = ancestors(result.root, item.parentId).at(-1)!.children[index].id;
        adding.current = undefined;
        setNewHeading(undefined);
        accept(result);
        if (reason === 'enter' && focus === focusRequest.current && !switching.current) {
          if (!item.preserveSelection)
            chooseItems([{ nodeId: id, scopeKind: 'node', version: result.token }]);
          navigation.reveal(id, result.root);
          locateSelection(id);
        }
      });
    } finally {
      submittingHeading.current = undefined;
    }
  }
  async function remove(ids = targets.ids) {
    if (!snapshot || !ids.length || ids.includes(snapshot.root.id) || locked || recoveryRef.current)
      return;
    stopDeselect();
    dismissFeedback();
    const seenReviews =
      snapshot.token === reviewSnapshot.current ? knownSuggestions.current : undefined;
    const seenDrafts = knownDrafts.current;
    const focus = focusRequest.current;
    const before = {
      items: navigation.items,
      anchor: anchor.current,
    };
    await operations.current.run(async () => {
      if (!currentDocument()) return;
      await flushNow();
      const s = snapRef.current;
      if (!s || !currentDocument()) return;
      const result = await documentRequest<DeletionReceipt & { snapshot: Snapshot }>(
        'delete-sections',
        {
          ids,
          token: s.token,
          revision: s.revision,
          knownSuggestions: snapshot.token === s.token ? seenReviews : undefined,
          knownDrafts: seenDrafts,
        },
      );
      if (!result || (!currentDocument(s.token) && !currentDocument(result.snapshot.token))) return;
      const { snapshot: after, ...receipt } = result;
      knownSuggestions.current = undefined;
      navigation.rememberDeletion({ group: receipt.group, ...before });
      accept(after);
      setDrawer((old) => (old === 'actions' ? null : old));
      if (focus === focusRequest.current) {
        keepHistorySelection(after, before);
        locateSelection(receipt.parentId);
      }
      showFeedback({ type: 'deleted', ...receipt, token: after.token });
    });
  }
  function keepHistorySelection(
    s: Snapshot,
    saved: {
      items: SelectionItem[];
      anchor?: SelectionItem;
    },
  ) {
    const live = new Set(flatten(s.root).map((r) => r.node.id));
    const items = saved.items.filter((i) => live.has(i.nodeId));
    stopDeselect();
    anchor.current = saved.anchor && live.has(saved.anchor.nodeId) ? saved.anchor : undefined;
    chooseItems(items, 'history');
  }
  async function history(
    redo = false,
    aiOnly = false,
    expectedToken?: string,
    reopenStructure = false,
  ) {
    return operations.current.run(async () => {
      if (!currentDocument()) return;
      await flushNow();
      if (!currentDocument(expectedToken)) return;
      const s = snapRef.current;
      if (!s || !(redo ? s.canRedo : s.canUndo)) return;
      const result = await documentRequest<Snapshot>('undo', {
        revision: s.revision,
        token: s.token,
        redo,
        aiOnly,
        ...(reopenStructure && { reopenStructure }),
      });
      if (!result || (!currentDocument(s.token) && !currentDocument(result.token))) return;
      const step = redo ? s.redoDeletion : result.redoDeletion;
      if (step) knownSuggestions.current = undefined;
      // A byte-exact structure undo restores an earlier revision as well as its tree.
      accept(result, false, false, s.token);
      if (result.historyReviews) {
        acceptSuggestions(result.historyReviews);
        if (reopenStructure && result.historyReviews.suggestions?.length) {
          setReviewSummary(undefined);
          dismissFeedback();
          openDrawer('ai-review');
        } else if (!result.historyReviews.suggestions?.length) openDrawer(null);
      }
      if (result.redoneDeletion)
        showFeedback({ type: 'deleted', ...result.redoneDeletion, token: result.token });
      if (step) {
        const saved = navigation.selectionBeforeDeletion(step.group);
        if (saved) {
          const before = new Set(flatten(s.root).map(({ node }) => node.id));
          keepHistorySelection(result, {
            ...saved,
            items: saved.items.map((item) =>
              before.has(item.nodeId)
                ? item
                : { ...item, version: result.token, renewal: undefined, readOnly: true },
            ),
          });
        }
        const chain = ancestors(redo ? s.root : result.root, step.target);
        const near = redo ? chain.at(-2) : (chain.find((n) => n.collapsed) ?? chain.at(-1));
        if (near) locateSelection(near.id, false, result.root);
      }
    });
  }
  async function ai(
    mode: string,
    {
      nodeScope,
      action,
      task,
      depth,
    }: {
      nodeScope?: AiTargets;
      action?: WritingAction;
      task?: string;
      depth?: Expansion;
    } = {},
  ) {
    if (!currentDocument() || (!nodeScope && chatOnlySelection)) return;
    const scope = nodeScope ?? targets;
    const ids = actionTargetIds(scope, mode);
    if (scope.conflict || !ids.length || scope.cards.some((i) => i.reviewBatch)) return;
    const author = instructionFor(scope);
    const usesDraft = task === undefined && !(nodeScope && action);
    const text = task ?? (action ? writingInstruction(action, usesDraft ? author : '') : author);
    const submittedDraft = action && usesDraft ? text : author;
    if (action && usesDraft) setInstruction(text, scope);
    const sent = await requestAi(
      mode,
      ids,
      text,
      depth,
      () => currentDocument() && latestTargets.current.key === targets.key,
      scope.cards,
    );
    if (sent && usesDraft && submittedDraft)
      setInstructionDraft((old) =>
        old.key === scope.key && old.text === submittedDraft ? { key: old.key, text: '' } : old,
      );
  }
  async function requestAi(
    mode: string,
    ids: string[],
    task: string,
    depth = expansion,
    valid: (saved: Snapshot) => boolean = () => true,
    cards: SelectionItem[] = nodeItems(ids),
  ) {
    const generation = documentEpoch.current;
    await flush();
    const s = snapRef.current;
    if (!s || switching.current || !isCurrentGeneration(generation)) return;
    const liveIds = new Set(flatten(s.root).map(({ node }) => node.id));
    if (!valid(s) || !ids.length || ids.some((id) => !liveIds.has(id))) {
      setNotice(t('scopeChanged'), 'warning');
      return;
    }
    stateEpoch.current++;
    const signed = [];
    for (const item of cards) {
      const existing = selectionCard.current?.(item);
      if (existing?.stale) throw Error(t('quoteStale'));
      const card =
        existing ??
        (await issueQuote(
          item.nodeId,
          item.readOnly ? 'reference' : 'quote',
          item.paragraph,
          undefined,
          undefined,
          false,
          !!item.readOnly,
          item,
        ));
      if (!currentDocument(s.token) || !valid(s)) {
        setNotice(t('scopeChanged'), 'warning');
        return;
      }
      signed.push(card.code);
    }
    await call('ai-scope', {
      path: s.path,
      documentId: s.id,
      revision: s.revision,
      token: s.token,
      cards: signed,
      mode,
      instruction: task,
      expansion: depth,
    });
    stateEpoch.current++;
    if (switching.current || !isCurrentGeneration(generation)) return;
    onAiSubmitted.current?.();
    setLocked(true);
    setActiveScope({
      mode,
      ids,
      creatingParentId: creationParent(
        mode,
        task,
        cards.filter((i) => !i.readOnly && !i.paragraph).map((i) => i.nodeId),
      ),
      paragraphs:
        mode === 'polish'
          ? cards.flatMap((i) =>
              !i.readOnly && i.paragraph ? [{ nodeId: i.nodeId, ordinal: i.paragraph }] : [],
            )
          : undefined,
    });
    openDrawer(null);
    return true;
  }
  function locateSelection(id = selection.at(-1), includeTarget = false, root?: MindNode) {
    if (!id) return;
    const request = ++focusRequest.current;
    navigation.locate(
      id,
      () => {
        if (focusRequest.current !== request) return;
        const node = [
          ...(editorElement.current?.querySelectorAll<HTMLElement>(
            '.mw-node[data-node-id], .mw-block[data-node-id], .mw-structure-row[data-review-node-id], .mw-preview article [data-node-id]',
          ) ?? []),
        ].find((element) => (element.dataset.nodeId ?? element.dataset.reviewNodeId) === id);
        focusWithoutSelecting(
          node?.querySelector<HTMLElement>('.mw-node-title') ?? node ?? editorElement.current,
        );
      },
      includeTarget,
      root,
    );
  }
  function focusNode(id: string, includeTarget = false) {
    setSelection([id]);
    locateSelection(id, includeTarget);
  }
  function structureChange(build: (root: MindNode) => Operation[]) {
    const documentId = documentKey(snapRef.current);
    return operations.current.run(async () => {
      await flushNow();
      const s = snapRef.current!;
      if (documentKey(s) !== documentId || switching.current) return;
      const batch = build(s.root);
      if (batch.length)
        accept(
          await call<Snapshot>('change', {
            path: s.path,
            revision: s.revision,
            token: s.token,
            operations: batch,
          }),
        );
    });
  }
  function moveSelected(offset: -1 | 1, ids = targets.ids) {
    return structureChange((root) => {
      const block = siblingBlock(flatten(root), ids);
      if (!block) return [];
      const { parent, first, last } = block;
      const neighbor = parent.children[offset < 0 ? first - 1 : last + 1];
      // Moving the neighbor across the span shifts every selected sibling by one.
      return neighbor
        ? [{ type: 'move', id: neighbor.id, parentId: parent.id, index: offset < 0 ? last : first }]
        : [];
    });
  }
  const sortKey = useRef<(event: KeyboardEvent) => void>();
  sortKey.current = (event) => {
    if (
      event.defaultPrevented ||
      composing(event) ||
      composingNodes.current.size ||
      locked ||
      drawer ||
      creating ||
      startOverlay ||
      removeDialogOpen ||
      diagnostics ||
      searchOpen ||
      view === 'preview'
    )
      return;
    const command = nodeCommand(event, true, false);
    if (command !== 'move-down' && command !== 'move-up') return;
    const target = event.target;
    const editor = editorElement.current;
    if (!(target instanceof HTMLElement) || !editor || !editor.getClientRects().length) return;
    const node =
      editor.contains(target) &&
      !isProjectedTarget(target, structurePreview) &&
      !target.closest('input,textarea,select,button,a,[contenteditable=true]')
        ? target.closest<HTMLElement>('[data-node-id]')
        : null;
    // Chromium can leave focus on body when moving the focused DOM subtree.
    // Continue only the last explicit tree interaction in this editor/document.
    const owned = treeFocus.current;
    const id =
      node?.dataset.nodeId ??
      ((target === document.body || target === editor) &&
      owned?.documentId === documentKey(snapRef.current)
        ? owned?.id
        : undefined);
    if (!id) return;
    event.preventDefault();
    event.stopPropagation();
    if (selection.includes(id)) void perform(() => moveSelected(command === 'move-down' ? 1 : -1));
  };
  useEffect(() => {
    const track = (event: Event) => {
      handleSuspendedBoundary.current?.(event);
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      ++focusRequest.current;
      const node =
        editorElement.current?.contains(target) &&
        !isProjectedTarget(target, liveProjection.current) &&
        !target.closest('input,textarea,select,button,a,[contenteditable=true]')
          ? target.closest<HTMLElement>('[data-node-id]')
          : null;
      treeFocus.current =
        node?.dataset.nodeId && snapRef.current
          ? { documentId: documentKey(snapRef.current), id: node.dataset.nodeId }
          : undefined;
    };
    const reset = () => {
      treeFocus.current = undefined;
    };
    const onKey = (event: KeyboardEvent) => sortKey.current?.(event);
    document.addEventListener('pointerdown', track, true);
    document.addEventListener('focusin', track, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', reset);
    return () => {
      document.removeEventListener('pointerdown', track, true);
      document.removeEventListener('focusin', track, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', reset);
    };
  }, []);
  function moveDestinations(targets: string[]) {
    const ids = new Set(targets);
    const selectedRows = rows.filter((r) => ids.has(r.node.id));
    if (selectedRows.some((r) => r.node.kind === 'preamble'))
      return rows.filter((r) => !r.parent && !ids.has(r.node.id));
    const excluded = new Set(
      selectedRows.flatMap((r) => flatten(r.node).map((child) => child.node.id)),
    );
    return rows.filter((r) => r.node.kind !== 'preamble' && !excluded.has(r.node.id));
  }
  function moveTo(parentId: string, moving = targets.ids) {
    const ids = new Set(moving);
    return structureChange((root) => {
      if (ids.has(root.id) || ancestors(root, parentId).some((n) => ids.has(n.id))) return [];
      return selectedRoots(flatten(root), ids).map(({ node }) => ({
        type: 'move',
        id: node.id,
        parentId,
      }));
    });
  }
  function keydown(e: React.KeyboardEvent) {
    if (composing(e.nativeEvent) || composingNodes.current.size) return;
    if (removeDialogOpen) return;
    const target = e.target as HTMLElement;
    if (startOverlay || creating) {
      if (e.key === '?' && !target.closest('input,textarea,select,[contenteditable=true]')) {
        e.preventDefault();
        e.stopPropagation();
        if (drawer === 'help') closeHelp();
        else openHelp(target);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (menu) {
          setMenu(false);
          return;
        }
        if (drawer) {
          openDrawer(null);
          return;
        }
        if (creating) {
          setCreating(false);
          return;
        }
        if (startOverlay) {
          setStartOverlay(false);
          return;
        }
      }
      return;
    }
    const historyKey =
      (e.ctrlKey || e.metaKey) &&
      /^[zy]$/i.test(e.key) &&
      (target === editorElement.current ||
        !!target.closest(
          '.mw-feedback, .mw-writing-dock:is([data-phase="idle"], [data-phase="selected"]), .mw-preview article p[data-node-id]',
        )) &&
      !target.closest('input,textarea,select,[contenteditable=true]');
    if (!historyKey && target.closest('.mw-flow,.mw-node-menu')) return;
    // The map owns unmodified Space from keydown through keyup, including on a blank surface.
    if (e.key === ' ' && board.current?.contains(target)) return;
    if (e.key === '?' && !target.closest('input,textarea,select,[contenteditable=true]')) {
      e.preventDefault();
      e.stopPropagation();
      if (drawer === 'help') closeHelp();
      else openHelp(target);
      return;
    }
    const interactive =
      isProjectedTarget(target, structurePreview) ||
      !!target.closest('input,textarea,select,button,a,[contenteditable=true]');
    const focused =
      view !== 'preview' && !interactive && !!target.closest('[data-node-id],[data-tree-surface]');
    if (
      view === 'map' &&
      (e.ctrlKey || e.metaKey) &&
      e.key === '0' &&
      !target.closest('input,textarea,select,[contenteditable=true]')
    ) {
      e.preventDefault();
      e.stopPropagation();
      navigation.center();
      return;
    }
    const command = nodeCommand(
      e.nativeEvent,
      focused || historyKey || e.key === 'Escape',
      interactive && !historyKey,
    );
    if (!command) return;
    e.preventDefault();
    e.stopPropagation();
    if (command === 'search') {
      setSearchOpen(true);
      setMenu(false);
      return;
    }
    if (command === 'escape') {
      const restoring = (drawer === 'settings' || menu) && !!suspendedEdit.current;
      setMenu(false);
      openDrawer(null);
      if (drawer === 'ai-review') return;
      setDiagnostics(null);
      setSearchOpen(false);
      if (restoring) {
        restoreTitleEdit();
        return;
      }
      setEditing(undefined);
      clearSelection();
      return;
    }
    if (command === 'select-level') {
      selectLevel();
      return;
    }
    if (command === 'undo' || command === 'redo') {
      if (!locked) void perform(() => history(command === 'redo'));
      return;
    }
    if (command === 'child' && !locked && snapshot && target.closest('.mw-empty h2')) {
      void perform(() => add(true, snapshot.root));
      return;
    }
    const focusedId = target.closest<HTMLElement>('[data-node-id]')?.dataset?.nodeId;
    const node = selected ?? rows.find((row) => row.node.id === focusedId)?.node;
    if (
      !node ||
      (!selected && !['previous', 'next', 'parent', 'first-child', 'edit'].includes(command))
    )
      return;
    if (view === 'map' && navigation.hideLabels) {
      navigation.readable(node.id);
      if (!selected) chooseItems([pickScope(node.id)], 'keyboard');
      return;
    }
    const index = visible.findIndex((row) => row.node.id === node.id);
    const row = rows.find((row) => row.node.id === node.id);
    if (command === 'previous' || command === 'next') {
      const next = visible[index + (command === 'next' ? 1 : -1)];
      if (next) {
        onboarding.offer('selection');
        focusNode(next.node.id);
      }
      return;
    }
    if (command === 'parent') {
      if (row?.parent) {
        onboarding.offer('selection');
        focusNode(row.parent.id);
      }
      return;
    }
    if (command === 'first-child') {
      if (node.children[0]) {
        onboarding.offer('selection');
        focusNode(node.children[0].id);
      }
      return;
    }
    if (locked) return;
    if ((command === 'child' || command === 'sibling') && !e.repeat)
      void perform(() => add(command === 'child'));
    if (command === 'edit') {
      if (!selection.includes(node.id)) setSelection([node.id]);
      setEditing(node.id);
    }
    if (command === 'delete' && !e.repeat) void perform(remove);
    if (command === 'move-up' || command === 'move-down')
      void perform(() => moveSelected(command === 'move-up' ? -1 : 1));
  }
  function dropNode(move: Extract<Operation, { type: 'move' }>, token: string) {
    return operations.current.run(async () => {
      if (locked || !currentDocument(token)) return;
      await flushNow();
      if (!currentDocument(token)) {
        setNotice(t('scopeChanged'), 'warning');
        return;
      }
      const s = snapRef.current!;
      const result = await documentRequest<Snapshot>('change', {
        revision: s.revision,
        token,
        operations: [move],
      });
      if (!result || (!currentDocument(token) && !currentDocument(result.token))) return;
      accept(result);
      showFeedback({
        type: 'moved',
        title: numbers.get(move.id)?.title ?? '',
        token: result.token,
      });
    });
  }
  useEffect(() => {
    if (!recentAdoption.length) return;
    const timer = setTimeout(() => {
      navigation.keepReading();
      setRecentAdoption([]);
    }, 3000);
    return () => clearTimeout(timer);
  }, [recentAdoption]);
  function nodeStatus(id: string, part?: number | 'heading') {
    const state = statuses.result.get(id),
      ordinals =
        state === 'processing'
          ? statuses.processing.get(id)
          : state === 'pending'
            ? statuses.pending.get(id)
            : undefined;
    if (
      part !== undefined &&
      ordinals instanceof Set &&
      (part === 'heading' || !ordinals.has(part))
    )
      return undefined;
    return state;
  }
  function stateProps(id: string, part?: 'heading') {
    const state = nodeStatus(id, part);
    return {
      'data-selected': selection.includes(id),
      'data-scope-covered':
        targets.byNode.get(id)?.some((i) => isBranch(i) && i.nodeId !== id) || undefined,
      'data-state': state,
      'data-highlight': state === 'applied',
      'data-processing': state === 'processing',
      'data-conflict': state === 'conflict',
    };
  }
  const nodeInteraction = (n: MindNode) => ({
    'data-node-id': n.id,
    title: locked ? t('dragLocked') : undefined,
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      if (!e.shiftKey && window.getSelection?.()?.isCollapsed === false) return;
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey)
        focusWithoutSelecting(e.currentTarget?.querySelector<HTMLElement>('.mw-node-title'));
      select(n.id, e);
    },
  });
  const nodeProps = (n: MindNode) => ({
    ...nodeInteraction(n),
    'data-collapsed': n.collapsed,
    ...stateProps(n.id, view === 'outline' ? 'heading' : undefined),
  });
  async function reviewExport(format: ExportFormat) {
    setMenu(false);
    await flush();
    if (!currentDocument()) return;
    const check = await documentRequest<ExportCheck>('export-check', { scheme, articleTitle });
    if (!check) return;
    const filename = cleanFilename(exportFilename || snapRef.current!.root.title);
    setExportFilename(filename);
    if (
      !check.pendingCount &&
      !check.incomplete.length &&
      !check.health.length &&
      !check.unresolved.length
    ) {
      await completeExport(format, check, filename);
      return;
    }
    setExportReview({ ...check, format });
    openDrawer('export');
  }
  async function completeExport(
    format: ExportFormat,
    check: ExportCheck,
    filename = exportFilename,
    choice?: ExportSourceChoice,
  ) {
    type Result = DownloadedFile | { text: string } | ExportSourcePrompt;
    let result: Result | undefined;
    const preserve = hasOriginalWord && preserveOriginal && (format === 'docx' || format === 'pdf');
    try {
      const sourceContent = preserve && exportSource ? await fileBase64(exportSource) : undefined;
      result = await documentRequest<Result>('export', {
        scheme,
        format,
        fontSize,
        layout: pageStyle,
        articleTitle,
        acknowledged: check.token,
        suggestionToken: check.suggestionToken,
        filename,
        preserveOriginal: preserve,
        trackChanges: preserve && format === 'docx' && trackChanges,
        sourceContent,
        ...(choice &&
          sourcePrompt &&
          'sourceDigest' in sourcePrompt && {
            sourceChoice: choice,
            sourceDigest: sourcePrompt.sourceDigest,
          }),
      });
    } catch (e) {
      if ((e as { code?: string }).code !== 'EXPORT_RECHECK') throw e;
      setSourcePrompt(undefined);
      return reviewExport(format);
    }
    if (!result) return;
    if ('sourceChanged' in result || 'sourceRequired' in result) {
      setSourcePrompt(result);
      setExportReview({ ...check, format });
      if ('sourceRequired' in result) setExportSource(undefined);
      openDrawer('export-formats');
      return;
    }
    setSourcePrompt(undefined);
    setExportReview(null);
    if ('text' in result) {
      await navigator.clipboard.writeText(result.text);
      if (!currentDocument()) return;
      setNotice(t('copied'), 'copy');
      openDrawer(null);
      return;
    }
    downloadFile(result);
    if (result.fallbacks || result.missingFonts?.length) {
      const { filename, fallbacks, missingFonts } = result;
      setExportReceipt({ filename, fallbacks, missingFonts });
      openDrawer('export-formats');
    } else {
      setNotice(`${t('exportHint')}：${result.filename}`, 'import');
      openDrawer(null);
    }
  }
  function locateExportFallback(item: ExportFallback) {
    openDrawer(null);
    setView('preview');
    chooseItems([pickScope(item.nodeId, item.paragraph || undefined)]);
    navigation.reveal(item.nodeId);
    setExportLocation(item);
  }
  async function decideAi(
    batchId: string,
    entries: ReviewReceipt[],
    adopt: boolean,
    edit?: SuggestionEdit,
    entireBatch = false,
  ) {
    const targets = entries.map(({ id, digest }) => ({ batchId, id, digest }));
    return decideSuggestions(adopt, 'suggestion', targets, {
      batchId,
      reviewed: entries.map(({ id, digest }) => ({ id, digest })),
      adopt,
      edit,
      entireBatch,
    });
  }
  async function decideBulk(targets: BulkTarget[], adopt: boolean) {
    if (revising.length) setNotice(t('bulkWaiting'), 'warning');
    return decideSuggestions(
      adopt,
      'suggestion-bulk',
      targets.filter((target) => !target.skip),
      { targets, adopt },
    );
  }
  async function decideSuggestions(
    adopt: boolean,
    endpoint: string,
    targets: Pick<BulkTarget, 'batchId' | 'id' | 'digest'>[],
    payload: object,
  ) {
    await operations.current.run(async () => {
      if (!currentDocument()) return;
      await flushNow();
      if (!currentDocument()) return;
      const s = snapRef.current!;
      const result = await call<{
        snapshot: Snapshot;
        suggestions: ReviewedBatch[];
        suggestionToken?: string;
        queueNotice?: string | null;
        queueWarning?: boolean;
        decision?: BulkResult;
      }>(endpoint, { path: s.path, revision: s.revision, token: s.token, ...payload });
      if (!currentDocument()) return;
      stateEpoch.current++;
      if (adopt && structurePreview && result.snapshot.token !== s.token)
        navigation.retainReviewedBranches(result.snapshot.root);
      accept(result.snapshot);
      acceptSuggestions(result);
      const count = result.decision?.handled ?? 1;
      if (count) {
        const changed = adopt && result.snapshot.token !== s.token && result.snapshot.adoptionId;
        const groups = [];
        if (changed) {
          // A chapter decision can include several groups and skip others.
          // Only count the requested receipts that actually left the queue.
          const remaining = new Set(
            result.suggestions.flatMap((batch) =>
              batch.entries.map((entry) => reviewKey(batch.id, entry.id)),
            ),
          );
          for (const target of targets) {
            const key = reviewKey(target.batchId, target.id);
            const item = review.byKey.get(key);
            if (remaining.has(key) || item?.entry.digest !== target.digest) continue;
            const preview =
              key === structurePreview?.key
                ? structurePreview
                : projectStructure(
                    s.root,
                    item,
                    { ...profile, scheme: profile.legacy ? 'official' : scheme },
                    profile.legacy && arabic,
                    numbers,
                  );
            if (preview) groups.push(preview);
          }
        }
        const counts = groups.map(structureCounts);
        const splitParents = groups.flatMap((group) =>
          [...group.marks.values()].filter((mark) => mark.kind === 'split').map((mark) => mark.id),
        );
        setReviewSummary((previous) => {
          const old =
            previous?.owner === fileKey && previous.token === s.token ? previous : undefined;
          return {
            owner: fileKey,
            structure: counts.length
              ? {
                  counts: combinedStructureCounts([old?.structure?.counts ?? {}, ...counts]),
                  splitParentIds: [
                    ...new Set([...(old?.structure?.splitParentIds ?? []), ...splitParents]),
                  ],
                }
              : old?.structure,
            adopted: (old?.adopted ?? 0) + (adopt ? count : 0),
            discarded: (old?.discarded ?? 0) + (adopt ? 0 : count),
            edited:
              (old?.edited ?? 0) +
              ('edit' in payload && payload.edit !== undefined && adopt ? 1 : 0),
            token: result.snapshot.token,
            historyIds: [...(old?.historyIds ?? []), ...(changed ? [changed] : [])],
          };
        });
      }
      if (!result.suggestions.length) {
        const app = editorElement.current;
        const active = app?.ownerDocument?.activeElement;
        if (active?.closest('.mw-writing-dock') && app?.contains(active))
          focusWithoutSelecting(app);
        openDrawer(null);
        setNotice('');
      } else if (result.decision) {
        const { handled, skipped } = result.decision;
        const total = skipped.conflict + skipped.hand + skipped.revising;
        const count = (key: CopyKey, n: number) => t(key).replace('{n}', String(n));
        const message = [
          count(adopt ? 'bulkAccepted' : 'bulkDiscarded', handled),
          total > 0 && count('bulkSkipped', total),
          skipped.conflict && count('skipConflict', skipped.conflict),
          skipped.hand && count('skipHand', skipped.hand),
          skipped.revising && count('skipRevising', skipped.revising),
        ]
          .filter(Boolean)
          .join(' · ');
        const canUndo =
          adopt &&
          handled > 0 &&
          result.snapshot.token !== s.token &&
          !!result.snapshot.undoAdoptionId;
        showFeedback({
          type: 'bulk-review',
          message,
          tone: total ? 'warn' : 'success',
          canUndo,
        });
      }
    });
  }
  async function setDocumentProfile(
    documentType: DocumentType,
    numberingScheme: Numbering,
    layout: PageStyle,
  ) {
    return operations.current.run(async () => {
      if (!currentDocument()) return;
      await flushNow();
      const s = snapRef.current;
      if (!s || !currentDocument()) return;
      if (s.documentType !== documentType || s.numberingScheme !== numberingScheme) {
        const result = await documentRequest<Snapshot>('profile', {
          revision: s.revision,
          token: s.token,
          documentType,
          numberingScheme,
        });
        if (!result || !currentDocument() || documentKey(result) !== documentKey(s)) return;
        accept(result);
      }
      if (layout !== (preferencesRef.current.layout ?? profileFor(snapRef.current!).layout))
        updatePreferences({ layout });
      openDrawer(null);
    });
  }
  async function updateOriginalNumbering(endpoint: 'original-convert' | 'original-renumber') {
    await operations.current.run(async () => {
      if (!currentDocument()) return;
      await flushNow();
      const s = snapRef.current;
      if (!s?.originalNumbering || !currentDocument()) return;
      const result = await documentRequest<Snapshot>(endpoint, {
        revision: s.revision,
        token: s.token,
      });
      if (!result || !currentDocument() || documentKey(result) !== documentKey(s)) return;
      accept(result);
      openDrawer(null);
      if (endpoint === 'original-renumber' && result.token !== s.token)
        showFeedback({ type: 'renumbered', token: result.token });
    });
  }
  async function setExpansionDefault(value: Expansion) {
    if (!currentDocument()) return;
    await flush();
    const s = snapRef.current;
    if (!s) return;
    const result = await documentRequest<Snapshot>('expansion-default', {
      revision: s.revision,
      token: s.token,
      expansion: value,
    });
    if (!result || !currentDocument() || documentKey(result) !== documentKey(s)) return;
    accept(result);
    if (snapRef.current?.token === result.token) setExpansion(result.expansionDefault ?? value);
  }
  function previewPaste() {
    setPastePreview(parsePaste(pasteText));
  }
  async function insertPaste() {
    if (!pastePreview || !snapshot || locked || starting.current) return;
    starting.current = true;
    try {
      await change([
        { type: 'add', parentId: selected?.id ?? snapshot.root.id, nodes: pastePreview.nodes },
      ]);
      if (currentDocument()) openDrawer(null);
    } finally {
      starting.current = false;
    }
  }
  function pastePlace(id: string, after?: number, reading?: ReadingAnchor): PastePlace | undefined {
    const node = rows.find((r) => r.node.id === id)?.node;
    if (node)
      return {
        id,
        after,
        reading,
        name: numbers.get(id)?.title || node.title,
        preamble: node.kind === 'preamble',
      };
  }
  function writePaste(
    at: PastePlace,
    command: PasteCommand,
    options: {
      token?: string;
      replace?: string;
      consent?: string;
      draftText?: string;
    } = {},
  ) {
    return operations.current.run(async () => {
      if (!currentDocument()) return;
      if (locked) {
        setNotice(t('pasteLocked'), 'lock');
        return;
      }
      await flushNow();
      const s = snapRef.current;
      if (!s || !currentDocument()) return;
      if (options.token && options.token !== s.token) {
        setNotice(t('pasteChanged'));
        return;
      }
      const result = await documentRequest<PasteResult>('paste', {
        revision: s.revision,
        token: s.token,
        id: at.id,
        after: at.after,
        command,
        replace: options.replace,
        consent: options.consent,
      });
      if (!result) return;
      setNotice('');
      if ('pending' in result) {
        if (!currentDocument(s.token)) return;
        const { suggestions, key, consent, count } = result.pending;
        stateEpoch.current++;
        setSuggestions(suggestions);
        knownSuggestions.current = undefined;
        setPasteFeedback({
          stage: 'review',
          at,
          token: s.token,
          key,
          consent,
          count,
          command,
          replace: options.replace,
        });
        return;
      }
      accept(result.snapshot);
      if (!currentDocument(result.snapshot.token) || draft.current) return;
      const token = result.snapshot.token;
      if (command.mode === 'retract' && options.draftText !== undefined) {
        setPasteFeedback({ stage: 'section', at, token, text: options.draftText });
      } else if (result.receipt) {
        setPasteFeedback({ stage: 'done', at, token, receipt: result.receipt });
        showFeedback({ type: 'paste' });
        navigation.markReading(at.id, at.reading);
        if (result.receipt.kind === 'sections') {
          const parent = flatten(result.snapshot.root).find((r) => r.node.id === at.id)?.node;
          const child = parent?.children.at(-1);
          if (child) navigation.unfold(child.id, result.snapshot.root);
        }
      }
    });
  }
  function switchPaste() {
    if (pasteFeedback?.stage !== 'done') return;
    const { at, token, receipt } = pasteFeedback;
    const options = { token, replace: receipt.group };
    return receipt.kind === 'body'
      ? writePaste(at, { mode: 'retract' }, { ...options, draftText: receipt.text })
      : writePaste(at, { mode: 'body', text: receipt.text }, options);
  }
  function reviewPaste(proceed: boolean) {
    if (pasteFeedback?.stage !== 'review') return;
    const { key, at, command, replace, token, consent } = pasteFeedback;
    if (proceed) return writePaste(at, command, { replace, token, consent });
    setPasteFeedback(undefined);
    navigation.reveal(at.id);
    review.select(key);
    openDrawer('ai-review');
  }
  function savePasteSection(title: string, text: string) {
    if (pasteFeedback?.stage === 'section')
      return writePaste(pasteFeedback.at, { mode: 'section', title, text });
  }
  function dismissPaste() {
    if (pasteFeedback?.stage === 'section') setNotice(t('pasteAgain'));
    setPasteFeedback(undefined);
  }
  async function menuPaste(id: string, element: HTMLElement, readable: boolean) {
    const at = pastePlace(id);
    if (!at || !snapshot || !currentDocument()) return;
    if (locked) {
      setNotice(t('pasteLocked'), 'lock');
      return;
    }
    if (readable) {
      let text: string | undefined;
      try {
        text = await navigator.clipboard.readText();
      } catch {
        setClipboardBlocked(true);
      }
      if (!currentDocument(snapshot.token)) return;
      if (text !== undefined) {
        await writePaste(
          at,
          { mode: 'body', text: cleanPasteText(text) },
          { token: snapshot.token },
        );
        return;
      }
    }
    focusWithoutSelecting(element.querySelector<HTMLElement>('.mw-node-title') ?? element);
    setNotice('');
    setPasteFeedback({ stage: 'keyboard', at, token: snapshot.token, view });
    showFeedback({ type: 'paste' });
  }
  function paste(event: React.ClipboardEvent) {
    if (startOverlay || creating || removeDialogOpen || !snapshot) return;
    const target = event.target as HTMLElement;
    if (
      isProjectedTarget(target, structurePreview) ||
      target.closest(
        'input,textarea,select,.mw-inline-editor,[role="textbox"],[contenteditable]:not([contenteditable="false"])',
      )
    )
      return;
    const text = event.clipboardData.getData('text/plain');
    if (!text.trim()) return;
    let at: PastePlace | undefined;
    const keyboard =
      pasteFeedback?.stage === 'keyboard' &&
      pasteFeedback.view === view &&
      target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId === pasteFeedback.at.id;
    if (keyboard) at = pasteFeedback.at;
    else if (view === 'preview') {
      const paragraph = target.closest<HTMLElement>('.mw-preview article p[data-paste-after]');
      if (!paragraph?.dataset.nodeId || paragraph !== document.activeElement) return;
      at = pastePlace(
        paragraph.dataset.nodeId,
        Number(paragraph.dataset.pasteAfter),
        paragraphAnchor(navigation.preview.current!, paragraph),
      );
    } else if (selected) at = pastePlace(selected.id);
    event.preventDefault();
    event.stopPropagation();
    if (!at) {
      setNotice(t('pasteSelect'));
      return;
    }
    if (locked) {
      setNotice(t('pasteLocked'), 'lock');
      return;
    }
    const destination = at;
    if (text.length > pasteTextLimit) {
      setNotice(t('pasteTooLong'));
      return;
    }
    const copiedTitle = keyboard ? undefined : copiedNodeTitle(event.clipboardData, text);
    void perform(() =>
      keyboard
        ? writePaste(
            pasteFeedback.at,
            { mode: 'body', text: cleanPasteText(text) },
            { token: pasteFeedback.token },
          )
        : writePaste(
            destination,
            { mode: 'auto', text, copiedTitle },
            { token: view === 'preview' ? snapshot?.token : undefined },
          ),
    );
  }
  async function fixHealth() {
    await flush();
    const s = snapRef.current!;
    accept(await call<Snapshot>('health-fix', { revision: s.revision, token: s.token, scheme }));
  }
  async function reviewRevisions() {
    await flush();
    setRevisionData(await call('revisions'));
    openDrawer('revisions');
  }
  async function exportRevisions(filename?: string) {
    await flush();
    if (!currentDocument()) return;
    const s = snapRef.current!;
    const result = await documentRequest<DownloadedFile>('export-revisions', {
      revision: s.revision,
      token: s.token,
      onlyChanges,
      filename,
    });
    if (!result) return;
    downloadFile(result);
    setNotice(`${t('exportHint')}：${result.filename}`, 'import');
    if (drawer === 'export-formats') openDrawer(null);
  }
  async function importFile(file: File, importMode: ImportMode) {
    if (starting.current || locked) return;
    starting.current = true;
    try {
      await flush();
      const content = await fileBase64(file);
      if (!currentDocument()) return;
      if (
        !(await switchDocument(() =>
          call<Snapshot>('import', {
            filename: file.name,
            sourcePath: file.webkitRelativePath || file.name,
            content,
            contentEncoding: 'base64',
            importMode,
          }),
        ))
      )
        return;
      if (importMode === 'smart') setDiagnostics('import');
      setNotice('');
    } finally {
      starting.current = false;
    }
  }

  async function switchDocument(read: () => Promise<Snapshot | null | undefined>) {
    navigation.savePosition();
    const generation = ++documentEpoch.current;
    const transition: DocumentSwitch = {};
    switching.current = transition;
    stateEpoch.current++;
    knownSuggestions.current = undefined;
    setSuggestions([]);
    setReviewSummary(undefined);
    dismissFeedback();
    setDrawer(null);
    let next: Snapshot | null | undefined;
    try {
      next = await operations.current.run(async () => {
        if (!isCurrentGeneration(generation)) return;
        await flushNow();
        if (isCurrentGeneration(generation)) return read();
      });
    } catch (error) {
      if (isCurrentGeneration(generation) && !transition.pendingSidebar) throw error;
    } finally {
      if (switching.current === transition) switching.current = undefined;
    }
    if (!isCurrentGeneration(generation)) return;
    if (next) {
      accept(next, false, true);
      writingBridge?.updateSession(sessionId, {
        files: files.some((f) => f.path === next.path)
          ? files
          : [{ path: next.path, title: next.root.title }, ...files],
        snapshot: next,
        locked: false,
      });
      writingBridge?.showDock(sessionId);
    }
    // The follow-up switch needs the same operation queue to flush the newly opened file.
    if (transition.pendingSidebar && !isOpenDocument(transition.pendingSidebar)) {
      const acceptedGeneration = documentEpoch.current;
      await readSidebarDocument();
      if (!isCurrentGeneration(acceptedGeneration)) return;
    }
    return next;
  }
  function imported(receipt: Snapshot) {
    importReceipt.current = receipt;
    const current = snapRef.current;
    if (current && documentKey(current) === documentKey(receipt)) accept(current);
  }
  const fileEditor = { flush, newDocument: () => void startFromEmpty('new'), imported };
  const editorFiles = useRef(fileEditor);
  editorFiles.current = fileEditor;
  useLayoutEffect(
    () =>
      fileSwitch?.bind(sessionId, tab.id, {
        flush: () => editorFiles.current.flush(),
        newDocument: () => editorFiles.current.newDocument(),
        imported: (s) => editorFiles.current.imported(s),
      }),
    [fileSwitch, sessionId, tab.id],
  );
  async function readSidebarDocument() {
    // A notification can be an echo of an earlier selection. Read the host's current file.
    const sequence = ++lastSidebarRead.current;
    const generation = documentEpoch.current;
    const current = () => isCurrentGeneration(generation) && sequence === lastSidebarRead.current;
    const state = await documentRequest<State>('state', { path: undefined }, current);
    const next = state?.snapshot;
    if (next && current() && documentKey(next) !== documentKey(snapRef.current))
      await switchDocument(async () => next);
  }
  async function selectDocument(path: string, watch = false, documentId?: string) {
    if (!watch) {
      await switchDocument(() => call<Snapshot>('select', { path }));
      return;
    }
    if (!isCurrentGeneration(renderEpoch)) return;
    if (switching.current) switching.current.pendingSidebar = { path, documentId };
    else await readSidebarDocument();
  }
  async function retryDraft() {
    const result = await call<State>('state');
    if (result.snapshot && draft.current) {
      prepareMerge(result.snapshot);
      if (!conflictSnapshot.current) {
        await flush();
        setError('');
      }
    }
  }
  function prepareMerge(latest: Snapshot) {
    if (!draft.current) return;
    const merged = mergeDraft(draft.current, latest);
    draft.current = merged.draft;
    setConflicts(merged.conflicts);
    conflictSnapshot.current = merged.conflicts.length ? latest : undefined;
    accept(latest);
    persistDraft();
    refreshDraft((x) => x + 1);
    if (merged.conflicts.length) openDrawer('conflicts');
  }
  async function resolveConflicts(choices: Record<string, 'mine' | 'latest'>) {
    const previous = conflictSnapshot.current;
    if (!previous || !draft.current) return;
    const latest = (await call<State>('state')).snapshot;
    if (!latest) return;
    if (latest.token !== previous.token) {
      prepareMerge(latest);
      if (conflictSnapshot.current) setError(t('conflictChangedAgain'));
      else {
        await flush();
        openDrawer(null);
      }
      return;
    }
    for (const conflict of conflicts) {
      const choice = choices[`${conflict.id}:${conflict.field}`];
      if (!choice || (choice === 'mine' && conflict.latest === undefined))
        throw new Error(t('chooseConflicts'));
      if (choice === 'latest') delete draft.current.changes[conflict.id][conflict.field];
      else draft.current.base[conflict.id][conflict.field] = conflict.latest!;
    }
    conflictSnapshot.current = undefined;
    setConflicts([]);
    prepareMerge(latest);
    await flush();
    setError('');
    openDrawer(null);
  }
  async function restoreDraft() {
    if (!recovery) return;
    draft.current = recovery;
    setRecovery(null);
    refreshDraft((x) => x + 1);
    await retryDraft();
  }
  function discardDraft() {
    draft.current = null;
    setRecovery(null);
    setConflicts([]);
    conflictSnapshot.current = undefined;
    persistDraft();
    setError('');
    refreshDraft((x) => x + 1);
  }
  function dismissPollError() {
    pollHealthRef.current = { ...pollHealthRef.current, dismissed: true };
    setPollHealth(pollHealthRef.current);
  }
  function composition(id: string, active: boolean) {
    if (active) {
      composingNodes.current.add(id);
      clearTimeout(saveTimer.current);
    } else {
      composingNodes.current.delete(id);
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        if (!conflictSnapshot.current) void perform(flush);
      }, 550);
    }
  }
  async function startFromEmpty(action: typeof startAction) {
    if (locked || busy || starting.current || recoveryRef.current) return;
    setMenu(false);
    if (action === 'new') {
      if (!snapRef.current) {
        setStartOverlay(false);
        setCreating(false);
        setNewTitle('');
        return;
      }
      commitSuspendedTitleEdit();
      await flush();
      if (!snapRef.current || locked) return;
      openDrawer(null);
      setDiagnostics(null);
      setSearchOpen(false);
      setRemoveDialogOpen(false);
      setCreating(false);
      setNewTitle('');
      setStartAction('new');
      setStartOverlay(true);
      return;
    }
    if (creating) return;
    if (!snapshot || startOverlay) {
      setNewTitle('');
      setStartAction(action);
      setCreating(true);
      return;
    }
    starting.current = true;
    try {
      await beginDocument(action, snapshot);
    } finally {
      starting.current = false;
    }
  }
  function exitStartOverlay() {
    setCreating(false);
    setNewTitle('');
    setStartOverlay(false);
  }
  async function closeDocument() {
    if (!snapRef.current || locked || switching.current) return;
    setMenu(false);
    commitSuspendedTitleEdit();
    const closing = snapRef.current;
    const generation = ++documentEpoch.current;
    const transition: DocumentSwitch = {};
    switching.current = transition;
    stateEpoch.current++;
    try {
      const result = await operations.current.run(async () => {
        if (!isCurrentGeneration(generation)) return;
        await flushNow();
        if (!isCurrentGeneration(generation)) return;
        return call<State>('close');
      });
      if (!result || !isCurrentGeneration(generation)) return;
      const nextFiles = result.files ?? [];
      resetToUnbound(nextFiles);
      writingBridge?.dismiss(sessionId);
      writingBridge?.updateSession(sessionId, {
        files: nextFiles,
        snapshot: null,
        locked: false,
      });
      showFeedback({ type: 'closed', path: closing.path, title: closing.root.title });
    } finally {
      if (switching.current === transition) switching.current = undefined;
    }
  }
  function openRemoveDialog(origin?: HTMLElement | null) {
    if (!snapRef.current || locked) return;
    commitSuspendedTitleEdit();
    removeOrigin.current = origin ?? (document.activeElement as HTMLElement);
    setMenu(false);
    openDrawer(null);
    setRemoveDialogOpen(true);
  }
  function closeRemoveDialog() {
    setRemoveDialogOpen(false);
    requestAnimationFrame(() => {
      focusWithoutSelecting(
        removeOrigin.current?.isConnected ? removeOrigin.current : editorElement.current,
      );
    });
  }
  async function removeDocument() {
    const target = snapRef.current;
    if (!target || locked || switching.current) return;
    commitSuspendedTitleEdit();
    const generation = ++documentEpoch.current;
    const transition: DocumentSwitch = {};
    switching.current = transition;
    stateEpoch.current++;
    try {
      const result = await operations.current.run(async () => {
        if (!isCurrentGeneration(generation)) return;
        await flushNow();
        const latest = snapRef.current;
        if (!latest || !isCurrentGeneration(generation)) return;
        return call<State & { trashPath: string }>('remove', {
          path: latest.path,
          revision: latest.revision,
          token: latest.token,
        });
      });
      if (!result || !isCurrentGeneration(generation)) return;
      const nextFiles = result.files ?? [];
      resetToUnbound(nextFiles);
      writingBridge?.dismiss(sessionId);
      writingBridge?.updateSession(sessionId, {
        files: nextFiles,
        snapshot: null,
        locked: false,
      });
      showFeedback({ type: 'removed', trashPath: result.trashPath });
    } finally {
      if (switching.current === transition) switching.current = undefined;
    }
  }
  function offerDroppedManuscript(accepted: File[], totalNonDirectory: number) {
    if (!accepted.length || locked) return;
    setCreating(false);
    setNewTitle('');
    setPendingImportFile(accepted[0]);
    if (totalNonDirectory > 1) setNotice(t('dropSingleFileHint'), 'warning');
  }
  async function beginDocument(action: typeof startAction, s: Snapshot) {
    if (action === 'manual') await add(true, s.root);
    if (action === 'structure')
      await requestAi(
        'expand',
        [s.root.id],
        t('outlinePrompt').replace('{title}', () => s.root.title),
        'one',
      );
    if (action === 'paste') {
      openDrawer('paste');
    }
  }
  async function createDocument() {
    if (!creating || starting.current || locked || !newTitle.trim()) return;
    starting.current = true;
    try {
      const s = await switchDocument(() => call<Snapshot>('create', { title: newTitle.trim() }));
      if (!s) return;
      setCreating(false);
      setNewTitle('');
      await beginDocument(startAction, s);
    } finally {
      starting.current = false;
    }
  }
  async function saveReviewDraft(pin: RevisionPin, value?: SuggestionEdit, baseDigest?: string) {
    const s = snapshot!;
    if (!currentDocument()) throw Error(t('quoteStale'));
    const result = await call<ReviewDraft>('review-draft', {
      path: s.path,
      revision: s.revision,
      token: s.token,
      ...pin,
      value,
      baseDigest,
    });
    if (currentDocument()) {
      stateEpoch.current++;
      knownDrafts.current = undefined;
      setReviewDrafts((old) => [
        ...old.filter((r) => r.batchId !== pin.batchId || r.id !== pin.id),
        result,
      ]);
    }
    return result;
  }
  function paragraphOriginal(nodeId: string, ordinal: number, s = snapshot) {
    const node = s && flatten(s.root).find(({ node }) => node.id === nodeId)?.node;
    return node ? naturalParagraphs(node.body)[ordinal - 1]?.text : undefined;
  }
  async function quoteState(codes: string[]) {
    const result: import('../../quotes.ts').ResolvedQuote[] = [];
    // The existing quote-state RPC accepts up to 3,000 codes in one request.
    for (let i = 0; i < codes.length && currentDocument(); i += 3000) {
      result.push(
        ...(await call<import('../../quotes.ts').ResolvedQuote[]>('quote-state', {
          path: snapshot?.path,
          codes: codes.slice(i, i + 3000),
        })),
      );
    }
    return result;
  }
  async function issueQuote(
    nodeId: string,
    kind: 'quote' | 'reference' | 'review-quote' = 'quote',
    paragraph?: number,
    pin?: RevisionPin,
    original = paragraph === undefined ? undefined : paragraphOriginal(nodeId, paragraph),
    fresh = false,
    readOnly = false,
    item?: SelectionItem,
  ) {
    const valid = () =>
      currentDocument() &&
      (paragraph === undefined ||
        (original !== undefined &&
          paragraphOriginal(nodeId, paragraph, snapRef.current) === original));
    if (!valid()) throw new Error(t('quoteStale'));
    await flush();
    const s = snapRef.current;
    if (!s || !valid() || (item?.version && item.version !== s.token))
      throw new Error(t('quoteStale'));
    const quote = await call<BlockQuote>(kind, {
      ...pin,
      ...(fresh && { fresh }),
      ...(kind === 'review-quote' && readOnly && { readOnly }),
      path: s.path,
      nodeId,
      paragraph,
      ...(kind !== 'review-quote' && {
        scopeKind: item?.scopeKind ?? (paragraph ? 'paragraph' : 'node'),
        anchors: item?.anchors,
      }),
      scheme: profileFor(s, preferencesRef.current.scheme).scheme,
      token: s.token,
      revision: s.revision,
    });
    if (
      !currentDocument(s.token) ||
      quote.nodeId !== nodeId ||
      quote.paragraph !== paragraph ||
      isReferenceQuote(quote) !== (kind === 'reference' || (kind === 'review-quote' && readOnly)) ||
      (item && isBranch(item) && quote.scopeKind !== item.scopeKind) ||
      (kind !== 'review-quote' &&
        quote.scopeKind &&
        quote.scopeKind !== (item?.scopeKind ?? (paragraph ? 'paragraph' : 'node')))
    )
      throw new Error(t('quoteStale'));
    return quote;
  }
  async function saveAs() {
    setMenu(false);
    await flush();
    const s = snapRef.current!;
    const { text } = await call<{ text: string }>('manuscript', {
      revision: s.revision,
      token: s.token,
    });
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = s.path.split(/[/\\]/).pop()!;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function fullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void editorElement.current?.requestFullscreen?.();
  }
  async function cancelAi() {
    stoppedGeneration.current = true;
    const result = await call<{ locked: boolean }>('cancel');
    setLocked(result.locked);
  }
  async function retryStaging() {
    const result = await call<{ locked: boolean }>('retry-staging');
    setLocked(result.locked);
  }
  return {
    deletion: feedback?.type === 'deleted' ? feedback : undefined,
    feedback,
    dismissFeedback,
    tabInfo,
    newHeading,
    headingText,
    finishHeading,
    onboarding,
    openHelp,
    closeHelp,
    call,
    sessionId,
    t,
    errorDetails,
    exportFilename,
    setExportFilename,
    exportCard,
    chooseExportCard,
    openExportFormats,
    preserveOriginal,
    setPreserveOriginal,
    trackChanges,
    setTrackChanges,
    hasOriginalWord,
    exportReceipt,
    backToExportOptions: () => setExportReceipt(undefined),
    exportSource,
    setExportSource,
    sourcePrompt,
    locateExportFallback,
    exportLocation,
    setExportLocation,
    suggestions,
    expansion,
    setExpansion,
    setExpansionDefault,
    setDocumentProfile,
    updateOriginalNumbering,
    profile,
    pageStyle,
    startFromEmpty,
    startOverlay,
    exitStartOverlay,
    closeDocument,
    removeDialogOpen,
    openRemoveDialog,
    closeRemoveDialog,
    removeDocument,
    pendingImportFile,
    setPendingImportFile,
    offerDroppedManuscript,
    startAction,
    moveTo,
    moveDestinations,
    aiReviewCount,
    creatingParentId,
    structurePreview,
    review,
    activatePaperSuggestion,
    reviewRequest,
    enterReview,
    reviewSummary: reviewSummary?.owner === fileKey ? reviewSummary : undefined,
    setReviewSummary,
    canUndoReview:
      !locked &&
      !!snapshot?.undoAdoptionId &&
      reviewSummary?.owner === fileKey &&
      snapshot.undoAdoptionId === reviewSummary.historyIds.at(-1) &&
      snapshot.token === reviewSummary?.token,
    async undoReview() {
      let current = snapRef.current;
      if (
        !reviewSummary ||
        !currentDocument(reviewSummary.token) ||
        reviewSummary.owner !== documentKey(current)
      )
        return;
      for (const id of [...(reviewSummary?.historyIds ?? [])].reverse()) {
        if (!current || current.undoAdoptionId !== id) break;
        await history(false, true, current.token, id.startsWith('structure:'));
        current = snapRef.current;
      }
      if (currentDocument()) setReviewSummary(undefined);
    },
    setReviewRequest,
    reviewDrafts,
    saveReviewDraft,
    revising,
    paperMode,
    setPaperMode,
    decideAi,
    decideBulk,
    fixHealth,
    pasteText,
    setPasteText,
    pastePreview,
    setPastePreview,
    previewPaste,
    insertPaste,
    pasteFeedback,
    switchPaste,
    reviewPaste,
    savePasteSection,
    dismissPaste,
    clipboardBlocked,
    menuPaste,
    paste,
    revisionData,
    onlyChanges,
    setOnlyChanges,
    reviewRevisions,
    exportRevisions,
    navigation,
    drawer,
    openDrawer,
    menu,
    setMenu,
    outlineEditing,
    setOutlineEditing,
    integrityAlert,
    queueNotice,
    progress,
    previewSection,
    previewGeneration(id: string) {
      if (!locked || !progress?.batch.entries.some((e) => e.id === id)) return;
      setPreviewSection(id);
      setView('preview');
      navigation.reveal(id, undefined, true);
    },
    activeIds,
    activeMode: activeScope.mode,
    activeOrdinals: statuses.processing,
    focusProps,
    focusWithoutSelecting,
    clearSelection,
    replaceSelection,
    rememberSelection,
    selectLevel,
    selectChapter,
    exportReview,
    reviewExport,
    completeExport,
    diagnostics,
    setDiagnostics,
    numbers,
    labels,
    references,
    language,
    setLanguage,
    snapshot,
    files,
    locked,
    generationStarted,
    busy,
    error,
    setError,
    select,
    selectItem,
    outlineParagraphOrder,
    rememberPointer,
    orderedItems,
    hasScopedItems,
    chatOnlySelection,
    chooseItems,
    syncSelection,
    selectionCard,
    pickScope,
    scopeModel,
    onAiSubmitted,
    dropNode,
    notice: feedback?.type === 'status' ? feedback.message : '',
    setNotice,
    selection,
    targets,
    nodeTargets,
    targetLine,
    targetName,
    setSelection,
    view,
    setView,
    instruction,
    instructionFor,
    generateTitles,
    autoTitleIds,
    setInstruction,
    creating,
    setCreating,
    newTitle,
    setNewTitle,
    scheme,
    setScheme,
    fontSize,
    setFontSize,
    articleTitle,
    setArticleTitle,
    editing,
    setEditing,
    zoom,
    rows,
    visible,
    layout,
    cardSource,
    selected,
    editorElement,
    board,
    inputFile,
    hasDraft: !!draft.current,
    value,
    edit,
    flush,
    change,
    perform,
    keydown,
    nodeProps,
    nodeInteraction,
    history,
    ai,
    add,
    remove,
    importFile,
    selectDocument,
    createDocument,
    retryDraft,
    discardDraft,
    issueQuote,
    quoteState,
    paragraphOriginal,
    currentDocument,
    documentGeneration: renderEpoch,
    inlineEdit,
    beginInlineEdit,
    setInlineEdit,
    saveInline,
    saveAs,
    fullscreen,
    center,
    cancelAi,
    retryStaging,
    focusNode,
    locateSelection,
    moveSelected,
    searchOpen,
    setSearchOpen,
    search,
    setSearch,
    recovery,
    restoreDraft,
    conflicts,
    resolveConflicts,
    conflictToken: conflictSnapshot.current?.token,
    pollHealth,
    dismissPollError,
    loaded,
    localError,
    setLocalError,
    composition,
    composingNodes,
    arabic,
    setArabic,
    nodeStatus,
    nodeStatusKey: statuses,
    originalTableText,
    stateProps,
    /* Typeset style. */
    uiStyle,
    setUiStyle,
    captureTitleEdit,
    suspendTitleEditOnBlur,
    restoreTitleEdit,
    commitSuspendedTitleEdit,
  };
}
export type EditorController = ReturnType<typeof useEditor>;
