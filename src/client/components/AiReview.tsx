import React, { useContext, createContext, useEffect, useRef, useState, useMemo } from 'react';
import { useReviewDrafts } from '../hooks/useReviewDrafts.ts';
import { InPlaceEditor } from './InPlaceEditor.tsx';
import { reviewDiff, sourceChecks, type DiffSpan } from '../../review-diff.ts';
import { structureSummary, structureCounts } from '../structure-copy.ts';
import type { TreePatch, NodeRecord } from '../../history.ts';
import { stripNumber } from '../../numbering.ts';
import { paragraphSelection } from '../../paragraphs.ts';
import {
  proposalValue,
  outlineText,
  reviewProgressText,
  type BulkTarget,
  type RevisionPin,
  type SuggestionEdit,
} from '../../suggestions.ts';
import type { ReviewItem } from '../review-selection.ts';
import type { AppliedChangeBatch } from '../types.ts';
import type { NodeInput } from '../../model.ts';
import { ActionButton, type WithEditor } from './toolbar.tsx';
import { Icon } from './Icon.tsx';
function DiffText({ spans, editor: c }: WithEditor & { spans: DiffSpan[] }) {
  return (
    <pre>
      {spans.map((span, i) => {
        const Tag = span.kind === 'same' ? 'span' : span.kind === 'added' ? 'ins' : 'del';
        return (
          <Tag
            key={i}
            data-critical={span.critical}
            data-change={span.kind}
            data-long-term={(!!span.term && span.text.length > 16) || undefined}
            data-term={span.term && c.t(span.term === 'number' ? 'numberTerm' : span.term)}
          >
            {span.text}
          </Tag>
        );
      })}
    </pre>
  );
}
function TreeEdit({
  editor: c,
  nodes,
  onChange,
  disabled,
  readOnly,
}: WithEditor & {
  readOnly?: boolean;
  nodes: NodeInput[];
  onChange: (next: NodeInput[]) => void;
  disabled: boolean;
}) {
  return (
    <div className="mw-tree-edit">
      {nodes.map((node, i) => {
        const update = (patch: Partial<NodeInput>) =>
          onChange(nodes.map((n, j) => (i === j ? { ...n, ...patch } : n)));
        return (
          <fieldset key={i}>
            {(['title', 'body', 'note'] as const).map((field) => (
              <label key={field}>
                {c.t(field === 'title' ? 'nodeTitle' : field)}
                <textarea
                  disabled={disabled}
                  readOnly={readOnly}
                  value={node[field] ?? ''}
                  onChange={(e) => update({ [field]: e.target.value })}
                />
              </label>
            ))}
            {node.children?.length ? (
              <TreeEdit
                editor={c}
                nodes={node.children}
                readOnly={readOnly}
                disabled={disabled}
                onChange={(children) => update({ children })}
              />
            ) : null}
          </fieldset>
        );
      })}
    </div>
  );
}
function StructureRecords({ editor: c, patch }: WithEditor & { patch: TreePatch }) {
  const names = new Map(c.rows.map(({ node }) => [node.id, node.title]));
  const previousNames = new Map(names);
  for (const { id, before, after } of patch.changes) {
    if (before) previousNames.set(id, before.title);
    if (after) names.set(id, after.title);
  }
  function describe(record: NodeRecord | null, titles: Map<string, string>) {
    if (!record) return '∅';
    return [
      record.title,
      record.body,
      record.note,
      record.children.map((id, i) => `${i + 1}. ${titles.get(id) ?? id}`).join('\n'),
    ]
      .filter(Boolean)
      .join('\n');
  }
  return (
    <ul>
      {patch.changes.map(({ id, before, after }) => (
        <li key={id}>
          <strong>{c.t('beforeAi')}</strong>
          <pre>{describe(before, previousNames)}</pre>
          <strong>{c.t('afterAi')}</strong>
          <pre>{describe(after, names)}</pre>
        </li>
      ))}
    </ul>
  );
}

function StructureDetails({
  editor: c,
  patch,
  summary,
}: WithEditor & { patch: TreePatch; summary: ReturnType<typeof structureSummary> }) {
  const [open, setOpen] = useState(false);
  const label = c.t('structureChanges').replace('{n}', String(patch.changes.length));
  return (
    <details className="mw-structure-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary
        className="mw-structure-summary"
        title={label}
        aria-label={[...summary.map((item) => item.text), label].join(' · ')}
      >
        {(summary.length ? summary : [{ kind: undefined, text: label }]).map(({ kind, text }) => (
          <span key={text} data-structure-kind={kind}>
            {text}
          </span>
        ))}
        <Icon name="down" />
      </summary>
      {open && <StructureRecords editor={c} patch={patch} />}
    </details>
  );
}
function SourceChecks({
  editor: c,
  checks,
  compact,
  handDraft,
}: WithEditor & {
  checks: ReturnType<typeof sourceChecks>;
  compact?: boolean;
  handDraft: boolean;
}) {
  if (!checks.length) return null;
  const label = (v: (typeof checks)[number]) =>
    c
      .t(v.citation ? 'checkSourceCitation' : 'checkSourceValue')
      .replace('{before}', () => v.before || '∅')
      .replace('{after}', () => v.after || '∅');
  const list = (items: typeof checks) => (
    <ul className="mw-key-changes" aria-label={c.t('sourceCheckList')}>
      {items.map((v, i) => (
        <li key={i}>{label(v)}</li>
      ))}
    </ul>
  );
  return (
    <div className="mw-source-checks">
      {handDraft && <small className="mw-legacy-hint">{c.t('checkHandDraft')}</small>}
      {compact && checks.length > 1 ? (
        <details>
          <summary>
            <span>{label(checks[0])}</span>
            <span className="mw-check-count">
              {checks.length}
              <Icon name="down" />
            </span>
          </summary>
          {list(checks.slice(1))}
        </details>
      ) : (
        list(checks)
      )}
    </div>
  );
}
export function AppliedHistory({ editor: c }: WithEditor) {
  const [batches, setBatches] = useState<AppliedChangeBatch[]>();
  useEffect(() => {
    let alive = true;
    void c.perform(async () => {
      const history = await c.call<AppliedChangeBatch[]>('ai-history');
      if (alive) setBatches(history);
    });
    return () => {
      alive = false;
    };
  }, [c.call, c.snapshot?.token]);
  return (
    <aside className="mw-drawer mw-ai-review">
      <div className="mw-drawer-heading">
        <strong>{c.t('aiReviewHistory')}</strong>
        <button aria-label={c.t('close')} onClick={() => c.openDrawer(null)}>
          <Icon name="close" />
        </button>
      </div>
      <div className="mw-drawer-content">
        {!!c.aiReviewCount && (
          <button onClick={() => c.openDrawer('ai-review')}>
            {c.t('reviewState')} · {c.aiReviewCount}
          </button>
        )}
        {batches?.length === 0 && <p>{c.t('noAdoptions')}</p>}
        {batches?.map((b) => (
          <section key={b.id}>
            <small>{new Date(b.time).toLocaleString()}</small>
            {b.changes.map((n) => (
              <details key={n.id}>
                <summary>
                  <Icon name="right" />
                  {n.title}
                </summary>
                {n.fields.map((f) => (
                  <div key={f.field}>
                    <strong>{c.t(f.field === 'title' ? 'nodeTitle' : f.field)}</strong>
                    <DiffText editor={c} spans={reviewDiff(f.before, f.after).merged} />
                  </div>
                ))}
              </details>
            ))}
          </section>
        ))}
      </div>
    </aside>
  );
}
function useReviewFlow(c: WithEditor['editor'], addReview?: (pin: RevisionPin) => Promise<void>) {
  const hand = useReviewDrafts(c);
  const current = c.review.current;
  const [editingKey, setEditing] = useState('');
  const [choosing, setChoosing] = useState('');
  const draft = current && hand.drafts.get(current.key);
  const edit = draft?.value;
  const editing =
    !!current && editingKey === current.key && c.drawer === 'ai-review' && c.view === 'preview';
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const disabled =
    submitting || c.locked || c.busy || !!(current && c.revising.includes(current.key));
  function begin() {
    if (!current || disabled || current.reason || current.entry.field === 'structure') return;
    c.enterReview(current.key);
    if (current.entry.field === 'title' && c.view !== 'preview') c.setView('preview');
    setEditing(current.key);
  }
  function change(value?: SuggestionEdit) {
    if (current && !disabled) return hand.change(current.batch.id, current.entry, value);
  }
  async function adoptEdit() {
    if (!current || disabled || current.reason || !editing) return;
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      await hand.saved(current.batch.id, current.entry.id);
      await c.decideAi(current.batch.id, [current.entry], true, proposalValue(current.entry, edit));
      setEditing('');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }
  async function quote(discard = false) {
    if (!current || !addReview || disabled || current.entry.field === 'structure') return;
    const { batch, entry } = current;
    const saved = discard
      ? await hand.change(batch.id, entry, undefined)
      : await hand.saved(batch.id, entry.id);
    await addReview({
      batchId: batch.id,
      id: entry.id,
      digest: entry.digest,
      draftStamp: saved?.stamp,
    });
    setChoosing('');
  }
  function requestQuote() {
    if (edit !== undefined && current) setChoosing(current.key);
    else void c.perform(() => quote());
  }
  useEffect(() => {
    const request = c.reviewRequest;
    if (!request) return;
    c.setReviewRequest(undefined);
    if (current?.key === request.key && current.entry.digest === request.digest) requestQuote();
  }, [c.reviewRequest]);
  useEffect(() => {
    setEditing('');
    setChoosing('');
  }, [current?.key, c.drawer !== 'ai-review']);
  return {
    hand,
    current,
    draft,
    edit,
    editing,
    disabled,
    begin,
    change,
    adoptEdit,
    quote,
    requestQuote,
    choosing: !!current && choosing === current.key,
    closeChoice: () => setChoosing(''),
    cancel: async () => {
      if (edit !== undefined) await change(undefined);
      setEditing('');
    },
  };
}
const Flow = createContext<ReturnType<typeof useReviewFlow> | null>(null);
export const usePaperReview = () => useContext(Flow);
export function ReviewProvider({
  editor,
  addReview,
  children,
}: WithEditor & {
  addReview: (pin: RevisionPin) => Promise<void>;
  children: React.ReactNode;
}) {
  return <Flow.Provider value={useReviewFlow(editor, addReview)}>{children}</Flow.Provider>;
}

export function InlineProposal({ editor: c }: WithEditor) {
  const flow = usePaperReview()!;
  const { entry } = flow.current!;
  const value = proposalValue(entry, flow.edit);
  return (
    <InPlaceEditor
      editor={c}
      submitKey="Ctrl+Enter"
      reviewKey={flow.current!.key}
      nodeId={entry.id}
      label={c.t('editSuggestion')}
      value={typeof value === 'string' ? value : undefined}
      onChange={(text) => void flow.change(text)}
      disabled={flow.disabled}
      onCancel={() => void c.perform(flow.cancel)}
      onSubmit={() => void c.perform(flow.adoptEdit)}
    >
      {typeof value !== 'string' && (
        <TreeEdit
          editor={c}
          nodes={value}
          onChange={(v) => void flow.change(v)}
          disabled={flow.disabled}
        />
      )}
      {flow.draft && flow.draft.digest !== entry.digest && <small>{c.t('handDraftChanged')}</small>}
    </InPlaceEditor>
  );
}

export function AiReview({ editor: c }: WithEditor) {
  const flow = usePaperReview()!;
  const { current, hand, disabled, editing, edit } = flow;
  const { items } = c.review;
  const chapters = useMemo(() => {
    const result = new Map<string, string>();
    let chapter = '';
    for (const { node, depth } of c.rows) {
      if (depth <= 1) chapter = node.id;
      result.set(node.id, chapter);
    }
    return result;
  }, [c.rows]);
  const { batch, entry, key, reason } = current!;
  const chapter = chapters.get(entry.id);
  const group = items.filter((i) =>
    chapter ? chapters.get(i.entry.id) === chapter : i.key === key,
  );
  const nodeLocation = [
    chapter && chapter !== entry.id && c.labels.get(chapter),
    c.labels.get(entry.id) ?? entry.title,
  ]
    .filter(Boolean)
    .join(' · ');
  const part =
    entry.field === 'body' && entry.paragraphs
      ? entry.paragraphs.map((n) => c.t('paragraphNumber').replace('{n}', String(n))).join('、')
      : entry.field === 'note'
        ? c.t('note')
        : undefined;
  const location = [nodeLocation, part].filter(Boolean).join(' · ');
  const index = items.indexOf(current!);
  const extraMenu = useRef<HTMLDetailsElement>(null);
  const skipReason = (item: ReviewItem): BulkTarget['skip'] =>
    c.revising.includes(item.key)
      ? 'revising'
      : hand.drafts.get(item.key)?.value !== undefined
        ? 'hand'
        : item.reason
          ? 'conflict'
          : undefined;
  const adoptableAll = items.filter((item) => !skipReason(item)).length;
  const adoptableGroup = group.filter((item) => !skipReason(item)).length;
  function closeExtra() {
    extraMenu.current?.removeAttribute('open');
  }
  async function bulk(members: ReviewItem[], adopt: boolean, name: string) {
    if (
      disabled ||
      (!adopt && !window.confirm(c.t('confirmDiscardCount').replace('{scope}', name)))
    )
      return;
    const targets: BulkTarget[] = members.map((item) => ({
      batchId: item.batch.id,
      id: item.entry.id,
      digest: item.entry.digest,
      skip: skipReason(item),
    }));
    return c.decideBulk(targets, adopt);
  }
  const go = (offset: number) =>
    c.enterReview(items[(index + offset + items.length) % items.length].key);
  const row = c.rows.find((r) => r.node.id === entry.id);
  const title = row?.node.title.trim() ?? '',
    body = row?.node.body.trim() ?? '';
  const legacyTitle =
    entry.field === 'body' &&
    !entry.paragraphs &&
    row?.depth === 2 &&
    row.node.titleSource !== 'auto' &&
    (/[。.]$/u.test(title) || /[，,；;]/u.test(title)) &&
    (!body ||
      (/^[^。！？.!?\n]+[。！？.!?]?$/u.test(body) && !body.startsWith(stripNumber(title))));
  const checks = useMemo(() => {
    if (entry.field === 'children' || entry.field === 'structure' || reason) return [];
    const before =
      entry.field === 'body' && entry.paragraphs
        ? paragraphSelection(entry.before, entry.paragraphs)
        : entry.before;
    return sourceChecks(
      reviewDiff(
        before,
        String(proposalValue(entry, edit)),
        entry.field === 'title' ? 'title' : 'body',
      ).merged,
    );
  }, [entry, edit, reason]);
  const summary = c.structurePreview
    ? structureSummary(structureCounts(c.structurePreview), c.language)
    : [];
  const isGroup = entry.field === 'structure' || (entry.field === 'title' && !!c.structurePreview);
  return (
    <>
      <div className="mw-flow-head">
        <strong className="mw-review-counter">
          {c
            .t('reviewAt')
            .replace('{n}', String(index + 1))
            .replace('{m}', String(items.length))}
        </strong>
        {entry.field === 'structure' ? (
          <StructureDetails editor={c} patch={entry.patch} summary={summary} />
        ) : (
          !!summary.length && (
            <div className="mw-structure-summary">
              {summary.map(({ kind, text }) => (
                <span key={text} data-structure-kind={kind}>
                  {text}
                </span>
              ))}
            </div>
          )
        )}
        <details className="mw-flow-location">
          <summary title={location}>
            <span>{nodeLocation}</span>
            {part && <small> · {part}</small>}
          </summary>
          <span>{location}</span>
        </details>
        {!editing && items.length > 1 && (
          <div className="mw-flow-arrows">
            <button aria-label={c.t('previousProposal')} onClick={() => go(-1)}>
              <Icon name="left" />
              <span>{c.t('previousProposal')}</span>
            </button>
            <button aria-label={c.t('nextProposal')} onClick={() => go(1)}>
              <span>{c.t('nextProposal')}</span>
              <Icon name="right" />
            </button>
          </div>
        )}
        <button className="mw-exit-review" onClick={() => c.openDrawer(null)}>
          <Icon name="close" />
          {c.t('exitReview')}
        </button>
      </div>
      {!editing && (
        <>
          {legacyTitle && <small>{c.t('legacyImportHint')}</small>}
          {reason && (
            <small role="status">
              {c.t(reason)}
              {reason === 'changedField' &&
                row &&
                entry.field !== 'children' &&
                entry.field !== 'structure' &&
                !row.node[entry.field]?.trim() &&
                ' · ' + c.t('emptyCurrent')}
            </small>
          )}
          <div className="mw-flow-decisions">
            <button
              data-return-to-surface
              className="mw-primary"
              disabled={disabled || !!reason || edit !== undefined}
              onClick={() => void c.perform(() => c.decideAi(batch.id, [entry], true))}
            >
              {c.t(isGroup ? 'applyStructureGroup' : 'acceptNode')}
            </button>
            {entry.field !== 'structure' && (
              <button disabled={disabled || !!reason} onClick={flow.begin}>
                {c.t(edit === undefined ? 'editAdopt' : 'useDraft')}
              </button>
            )}
            {items.length > 1 && (
              <button
                type="button"
                data-return-to-surface
                className="mw-accept-all"
                disabled={disabled || adoptableAll === 0}
                title={adoptableAll === 0 ? c.t('allSkippedHint') : undefined}
                onClick={() => void c.perform(() => bulk(items, true, c.t('allPendingScope')))}
              >
                {c.t('acceptAllCount').replace('{n}', String(items.length))}
              </button>
            )}
            <button
              data-return-to-surface
              className="mw-ghost"
              disabled={disabled}
              onClick={() => {
                if (window.confirm(location + '\n' + c.t('discardWarning')))
                  void c.perform(() => c.decideAi(batch.id, [entry], false));
              }}
            >
              {c.t(isGroup ? 'discardStructureGroup' : 'rejectNode')}
            </button>
            {(entry.field !== 'structure' ||
              group.length > 1 ||
              items.length > 1 ||
              batch.progress) && (
              <details className="mw-flow-extra" ref={extraMenu}>
                <summary aria-label={c.t('moreReview')}>
                  <Icon name="more" />
                </summary>
                <div>
                  {entry.field !== 'structure' && (
                    <button
                      disabled={disabled || !!reason}
                      onClick={() => {
                        closeExtra();
                        flow.requestQuote();
                      }}
                    >
                      {c.t('reviewQuote')}
                    </button>
                  )}
                  {group.length > 1 && (
                    <>
                      <small
                        className="mw-flow-extra-caption"
                        title={chapter && c.labels.get(chapter)}
                      >
                        {chapter && c.labels.get(chapter)} ({group.length})
                      </small>
                      <button
                        data-return-to-surface
                        disabled={disabled || !chapter || adoptableGroup === 0}
                        title={adoptableGroup === 0 ? c.t('allSkippedHint') : undefined}
                        onClick={() => {
                          closeExtra();
                          void c.perform(() => bulk(group, true, location));
                        }}
                      >
                        {c.t('applyChapter')}
                      </button>
                      <button
                        data-return-to-surface
                        disabled={disabled || !chapter || adoptableGroup === 0}
                        title={adoptableGroup === 0 ? c.t('allSkippedHint') : undefined}
                        onClick={() => {
                          closeExtra();
                          void c.perform(() => bulk(group, false, location));
                        }}
                      >
                        {c.t('discardChapter')}
                      </button>
                    </>
                  )}
                  {items.length > 1 && (
                    <button
                      data-return-to-surface
                      disabled={disabled || adoptableAll === 0}
                      title={adoptableAll === 0 ? c.t('allSkippedHint') : undefined}
                      onClick={() => {
                        closeExtra();
                        void c.perform(() => bulk(items, false, c.t('allPendingScope')));
                      }}
                    >
                      {c.t('discardAll')}
                    </button>
                  )}
                  {batch.progress && (
                    <small>{reviewProgressText(c.t('reviewProgress'), batch.progress)}</small>
                  )}
                </div>
              </details>
            )}
          </div>
          {flow.choosing && (
            <div className="mw-review-choice">
              {c.t('handDraftChoice')}
              <button onClick={() => void c.perform(() => flow.quote())}>
                {c.t('useHandDraft')}
              </button>
              <button onClick={() => void c.perform(() => flow.quote(true))}>
                {c.t('discardHandDraft')}
              </button>
              <button onClick={flow.closeChoice}>{c.t('cancel')}</button>
            </div>
          )}
          <SourceChecks editor={c} checks={checks} compact handDraft={edit !== undefined} />
        </>
      )}
    </>
  );
}
