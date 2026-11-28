import React, {
  useContext,
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
} from 'react';
import { useReviewDrafts } from '../hooks/useReviewDrafts.ts';
import { composing } from '../keyboard.ts';
import { reviewDiff, sourceChecks, type DiffSpan } from '../../review-diff.ts';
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
    if (!current || disabled || current.reason) return;
    c.enterReview(current.key);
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
    if (!current || !addReview || disabled) return;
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
  const input = useRef<HTMLTextAreaElement>(null);
  const ime = useRef(false),
    ended = useRef(-Infinity);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    const resize = () => {
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 'px';
    };
    resize();

    if (el.parentElement) {
      let width = el.parentElement.clientWidth;
      const widthObserver = new ResizeObserver(() => {
        if (el.parentElement?.clientWidth !== width) {
          width = el.parentElement!.clientWidth;
          resize();
        }
      });
      widthObserver.observe(el.parentElement);
      return () => widthObserver.disconnect();
    }
  }, [value]);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.scrollIntoView({ block: 'nearest' });
  }, [flow.current?.key]);
  return (
    <div
      className="mw-inplace"
      data-review-key={flow.current!.key}
      data-node-id={entry.id}
      onCompositionStart={() => {
        ime.current = true;
      }}
      onCompositionEnd={() => {
        ime.current = false;
        ended.current = Date.now();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (
          ime.current ||
          composing(e.nativeEvent) ||
          Date.now() - ended.current < 60 ||
          e.repeat ||
          flow.disabled
        )
          return;
        if (e.key === 'Escape') {
          e.preventDefault();
          void c.perform(flow.cancel);
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void c.perform(flow.adoptEdit);
        }
      }}
    >
      {typeof value === 'string' ? (
        <textarea
          aria-label={c.t('editSuggestion')}
          rows={1}
          ref={input}
          value={value}
          disabled={flow.disabled}
          onChange={(e) => void flow.change(e.target.value)}
        />
      ) : (
        <TreeEdit
          editor={c}
          nodes={value}
          onChange={(v) => void flow.change(v)}
          disabled={flow.disabled}
        />
      )}
      {flow.draft && flow.draft.digest !== entry.digest && <small>{c.t('handDraftChanged')}</small>}
      <div className="mw-inplace-tools">
        <small>{c.t('editHere')}</small>
        <button
          aria-label={c.t('abandonEdited')}
          disabled={flow.disabled}
          onClick={() => void c.perform(flow.cancel)}
        >
          {c.t('cancel')} <kbd>Esc</kbd>
        </button>
        <button
          aria-label={c.t('acceptEdited')}
          className="mw-primary"
          disabled={flow.disabled}
          onClick={() => void c.perform(flow.adoptEdit)}
        >
          {c.t('useEdit')} <kbd>Ctrl+↵</kbd>
        </button>
      </div>
    </div>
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
  async function bulk(members: ReviewItem[], adopt: boolean, name: string) {
    if (
      disabled ||
      (!adopt && !window.confirm(c.t('confirmDiscardCount').replace('{scope}', name)))
    )
      return;
    const targets: BulkTarget[] = members.map(({ key, batch, entry, reason }) => ({
      batchId: batch.id,
      id: entry.id,
      digest: entry.digest,
      skip: c.revising.includes(key)
        ? 'revising'
        : hand.drafts.get(key)?.value !== undefined
          ? 'hand'
          : reason
            ? 'conflict'
            : undefined,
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
    if (entry.field === 'children' || reason) return [];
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
  return (
    <>
      <div className="mw-flow-head">
        <strong className="mw-review-counter">
          {c
            .t('reviewAt')
            .replace('{n}', String(index + 1))
            .replace('{m}', String(items.length))}
        </strong>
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
                !row.node[entry.field]?.trim() &&
                ' · ' + c.t('emptyCurrent')}
            </small>
          )}
          <div className="mw-flow-decisions">
            <button
              className="mw-primary"
              disabled={disabled || !!reason || edit !== undefined}
              onClick={() => void c.perform(() => c.decideAi(batch.id, [entry], true))}
            >
              {c.t('acceptNode')}
            </button>
            <button disabled={disabled || !!reason} onClick={flow.begin}>
              {c.t(edit === undefined ? 'editAdopt' : 'useDraft')}
            </button>
            <button
              className="mw-ghost"
              disabled={disabled}
              onClick={() => {
                if (window.confirm(location + '\n' + c.t('discardWarning')))
                  void c.perform(() => c.decideAi(batch.id, [entry], false));
              }}
            >
              {c.t('rejectNode')}
            </button>
            {group.length > 1 && (
              <div
                className="mw-flow-chapter"
                title={c.t('sectionBatch').replace('{n}', String(group.length))}
              >
                <small title={chapter && c.labels.get(chapter)}>
                  {chapter && c.labels.get(chapter)} ({group.length})
                </small>
                <button
                  disabled={disabled || !chapter}
                  onClick={() => void c.perform(() => bulk(group, true, location))}
                >
                  {c.t('applyChapter')}
                </button>
                <button
                  disabled={disabled || !chapter}
                  onClick={() => void c.perform(() => bulk(group, false, location))}
                >
                  {c.t('discardChapter')}
                </button>
              </div>
            )}
            <details className="mw-flow-extra">
              <summary aria-label={c.t('moreReview')}>
                <Icon name="more" />
              </summary>
              <div>
                <button disabled={disabled || !!reason} onClick={flow.requestQuote}>
                  {c.t('reviewQuote')}
                </button>
                <button
                  disabled={disabled}
                  onClick={() =>
                    void c.perform(() =>
                      bulk(
                        items.filter((i) => i.batch.id === batch.id),
                        true,
                        c.t('reviewBatch'),
                      ),
                    )
                  }
                >
                  {c.t('acceptAll')}
                </button>
                <button
                  disabled={disabled}
                  onClick={() =>
                    void c.perform(() =>
                      bulk(
                        items.filter((i) => i.batch.id === batch.id),
                        false,
                        c.t('reviewBatch'),
                      ),
                    )
                  }
                >
                  {c.t('batchDiscard')}
                </button>
                {batch.progress && (
                  <small>{reviewProgressText(c.t('reviewProgress'), batch.progress)}</small>
                )}
              </div>
            </details>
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
