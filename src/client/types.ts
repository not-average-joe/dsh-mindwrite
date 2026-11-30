import type { ProfileFields } from '../document-profile.ts';
import type { InputActions, InputState } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ComposerDraft, ProjectedCards } from './quote-draft.ts';
import type { UseSidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type { MindNode, Expansion, DeletionReceipt } from '../model.ts';
import type { ImportNumbering, ImportReport } from '../metadata.ts';
import type { ImportDetection } from '../import-numbering.ts';
import type { ReviewedBatch, ReviewDraft } from '../suggestions.ts';
declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    mindwrite: { path?: string; documentId?: string };
  }
}

export interface Snapshot extends ProfileFields {
  importReport?: ImportReport;
  importSummary?: { levels: number; paragraphs: number; excerpts?: Record<number, string> };
  importNumbering?: ImportNumbering;
  detection?: ImportDetection;
  root: MindNode;
  path: string;
  id: string;
  revision: number;
  token: string;
  canUndo: boolean;
  canRedo: boolean;
  redoDeletion?: { group: string; target: string };
  redoneDeletion?: Pick<DeletionReceipt, 'nodeCount' | 'pendingCount'>;
  deletionReviews?: Pick<State, 'suggestions' | 'suggestionToken' | 'queueNotice' | 'queueWarning'>;
  historyReviews?: Snapshot['deletionReviews'];
  lastAi: boolean;
  adoptionId?: string;
  undoAdoptionId?: string;
  adoptedIds?: string[];
  historyLimited?: boolean;
  expansionDefault?: Expansion;
  hasSource?: boolean;
}
export function documentKey(s: Pick<Snapshot, 'id' | 'path'> | null | undefined) {
  return s ? JSON.stringify([s.path, s.id]) : '';
}
export interface State {
  files: { path: string; title: string; pending?: number; sourceFile?: string }[];
  snapshot?: Snapshot | null;
  locked: boolean;
  removedPath?: string;
  removedTitle?: string;
  suggestions?: ReviewedBatch[];
  reviewDrafts?: ReviewDraft[];
  draftToken?: string;
  revising?: { batchId: string; id: string }[];
  suggestionToken?: string;
  progress?: { stamp: string; batch: ReviewedBatch; unchanged: string[] };
  queueNotice?: string | null;
  queueWarning?: boolean;
  scope?: {
    mode: string;
    creatingParentId?: string;
    ids: string[];
    paragraphs?: { nodeId: string; ordinal: number }[];
  } | null;
  alert?: { id: string; kind: string; message: string } | null;
}
export type Request = <T>(endpoint: string, payload: object) => Promise<T>;
export interface EditorProps {
  sessionId: string;
  useTabInfo: UseSidebarRightTabInfo;
  useInput?: <T>(select: (state: InputState) => T) => T;
  inputActions?: InputActions;
  bindSessionChat?: (sessionId: string) => import('./session-chat.ts').SessionChatHost;
  bindComposerBlock?: (
    sessionId: string,
    removedReason: string,
  ) => import('./session-chat.ts').SnapshotSource<string>;
  readInput?: (sessionId: string) => InputState | undefined;
  readComposer?: (sessionId: string) => ComposerDraft | undefined;
  fileSwitch?: ReturnType<typeof import('./file-actions.tsx').createFileSwitch>;
  writingBridge?: import('./components/WritingActions.tsx').WritingBridge;
  appendInstruction?: (sessionId: string, text: string) => boolean;
  projectedCards?: ProjectedCards;
  observeRunning?: (
    sessionId: string,
    notify: (running: boolean) => void,
  ) => (() => void) | undefined;
  observeComposer?: (sessionId: string, notify: (draft?: ComposerDraft) => void) => () => void;
  request: Request;
  initialLanguage: string;
  languageSource: { subscribe: (fn: () => void) => () => void; get: () => string };
}
export type { LocalDraft as Draft } from './drafts.ts';

export interface AppliedChangeBatch {
  id: string;
  time: string;
  changes: {
    id: string;
    title: string;
    fields: { field: 'title' | 'body' | 'note'; before: string; after: string }[];
  }[];
}
