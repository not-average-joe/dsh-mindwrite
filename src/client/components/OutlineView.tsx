import { CreatingChildren } from './CreatingChildren.tsx';
import { MoveDestination } from './MoveDestination.tsx';
import { structureReadingLines } from '../structure-reading.ts';
import { paperRun } from '../paper-run.ts';
import type { PaperSpan } from '../paper-projection.ts';
import type { StructureMark, StructureProjection } from '../structure-projection.ts';
import { useNodeDrag } from '../hooks/useNodeDrag.ts';
import { scopeMark, scopeNodeCaption } from '../scope-presentation.ts';
import { NodeScopeCaption } from './NodeScopeCaption.tsx';
import { isBranch } from '../../selection-scope.ts';
import { styleTokens } from '../../style-tokens.ts';
import React, { useState, useLayoutEffect } from 'react';
import { naturalParagraphs } from '../../paragraphs.ts';
import { type MindNode } from '../../model.ts';
import {
  AddNodeButton,
  NodeTitle,
  FoldButton,
  BodyNoteFields,
  StateBadges,
  FoldBadges,
} from './NodeEditor.tsx';
import type { WithEditor } from './toolbar.tsx';
import { FoldLevels } from './FoldLevels.tsx';
import { Icon } from './Icon.tsx';
import { useListMotion } from '../hooks/useListMotion.ts';
import { documentKey } from '../types.ts';
function firstSentence(body: string, title: string) {
  const lines = body.trim().split(/\r?\n/);
  const start = lines.length > 1 && lines[0].trim() === title.trim() ? 1 : 0;
  return lines
    .slice(start)
    .join(' ')
    .trim()
    .match(/^[^。！？.!?]*[。！？.!?]?/)?.[0];
}
function OutlineRow({ editor: c, node, depth }: WithEditor & { node: MindNode; depth: number }) {
  const body = c.value(node, 'body');
  const paragraphs = naturalParagraphs(body);
  const compact = c.profile.type === 'regulation';
  const [bodyOpen, setBodyOpen] = useState<boolean>();
  const selected = c.navigation.items.length === 1 && c.selection[0] === node.id;
  const bodyJump = c.navigation.bodyJump;
  useLayoutEffect(() => {
    if (compact && bodyJump?.id === node.id) setBodyOpen(true);
  }, [bodyJump, compact, node.id]);
  const paragraphSelected = !!c.targets.byNode.get(node.id)?.some((i) => !!i.paragraph);
  const owners = c.targets.byNode.get(node.id);
  const mark = scopeMark(owners, node.id);
  const caption =
    mark || node.collapsed
      ? scopeNodeCaption(c, node).filter((part) => !part.kind.endsWith('paragraph'))
      : [];
  const expanded = !node.collapsed && (bodyOpen ?? (!compact || selected || paragraphSelected));
  const showParagraphs = !!paragraphs.length && expanded && c.outlineEditing !== node.id;
  const rowState = c.nodeStatus(node.id, 'heading');
  const bodyToggle = !!paragraphs.length && c.outlineEditing !== node.id && (
    <button
      className={node.children.length ? 'mw-body-toggle' : 'mw-fold'}
      aria-label={c.t(expanded ? 'collapseBody' : 'expandBody')}
      title={c.t(expanded ? 'collapseBody' : 'expandBody')}
      aria-expanded={expanded}
      onClick={(e) => {
        e.stopPropagation();
        if (e.altKey) {
          if (c.locked || c.busy || c.recovery || c.newHeading) return;
          void c.perform(() =>
            c.navigation.fold({ id: node.id, scope: 'subtree', collapsed: expanded }),
          );
        } else if (node.collapsed) c.navigation.unfold(node.id, undefined, true);
        setBodyOpen(!expanded);
      }}
    >
      {node.children.length ? c.t('body') : <Icon name="right" />}
    </button>
  );
  const details = (showParagraphs ||
    c.outlineEditing === node.id ||
    c.nodeStatus(node.id) === 'conflict') && (
    <>
      {showParagraphs && (
        <div className="mw-paragraphs">
          {paragraphs.map((p) => {
            const label = c.t('paragraphNumber').replace('{n}', String(p.ordinal));
            const partState = !rowState && c.nodeStatus(node.id, p.ordinal);
            const pending = partState === 'pending';
            const processing = partState === 'processing';
            const partMark = scopeMark(owners, node.id, p.ordinal);
            const reference =
              partMark === 'reference' &&
              owners?.some((i) => i.readOnly && i.paragraph === p.ordinal);
            const pick = (e: React.MouseEvent | React.KeyboardEvent) => {
              setBodyOpen(true);
              const modifiers =
                'button' in e
                  ? e
                  : { ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, metaKey: e.metaKey };
              c.selectItem(
                { nodeId: node.id, paragraph: p.ordinal },
                modifiers,
                e.shiftKey ? c.outlineParagraphOrder() : [],
              );
            };
            return (
              <p
                key={p.ordinal}
                tabIndex={0}
                aria-label={[
                  label,
                  partMark === 'reference' && c.t('scopeRead'),
                  pending && c.t('reviewState'),
                  p.text,
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-state={pending || processing ? partState : undefined}
                data-node-id={node.id}
                data-body-ordinal={p.ordinal}
                data-reading-body="true"
                data-scope-mark={partMark}
                onMouseDown={(e) => {
                  if (e.shiftKey && e.button === 0) e.preventDefault();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!e.shiftKey && window.getSelection?.()?.isCollapsed === false) return;
                  e.currentTarget?.focus?.({ preventScroll: true });
                  pick(e);
                }}
                onKeyDown={(e) => {
                  if ((e.key !== ' ' && e.key !== 'Enter') || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (!e.repeat) pick(e);
                }}
              >
                <span className="mw-paragraph-ordinal" aria-hidden="true">
                  {label}
                </span>
                <span>{p.text}</span>
                {c.originalTableText(node, p.text) && (
                  <small className="mw-original-table-hint">{c.t('originalTable')}</small>
                )}
                {partMark === 'anchor' && (
                  <span className="mw-paragraph-check" aria-hidden="true">
                    <Icon name="check" />
                  </span>
                )}
                {reference && <small className="mw-paragraph-access">{c.t('scopeRead')}</small>}
                {(pending || processing) && <StateBadges editor={c} node={node} part={p.ordinal} />}
              </p>
            );
          })}
        </div>
      )}
      {c.nodeStatus(node.id) === 'conflict' && (
        <p className="mw-conflict-hint">{c.t('conflictRowHint')}</p>
      )}
      {c.outlineEditing === node.id && <BodyNoteFields editor={c} node={node} />}
    </>
  );
  const row = (
    <article
      className="mw-block"
      {...c.nodeProps(node)}
      data-scope-mark={mark}
      onDoubleClick={(e) => {
        if (
          c.locked ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          (e.target as HTMLElement).closest('button,textarea,input')
        )
          return;
        c.setSelection([node.id]);
        c.setEditing(node.id);
      }}
      role="treeitem"
      aria-selected={c.selection.includes(node.id)}
      aria-level={depth + 1}
      data-reading-body={(!!paragraphs.length && !showParagraphs) || undefined}
      data-depth={Math.min(depth, 3)}
    >
      <div
        className="mw-outline-row"
        style={
          {
            '--mw-indent':
              Math.max(
                0,
                Math.min(depth - styleTokens.outline.indentStart, styleTokens.outline.maxIndent),
              ) *
                styleTokens.space.medium +
              'px',
          } as React.CSSProperties
        }
      >
        {node.children.length > 0 ? (
          <FoldButton editor={c} node={node} hasBody={!!paragraphs.length} />
        ) : (
          bodyToggle || <span className="mw-fold-space" aria-hidden="true" />
        )}
        <NodeTitle editor={c} node={node} />
        {!showParagraphs && !!body.trim() && (
          <span className="mw-outline-summary" title={body}>
            {firstSentence(body, c.value(node, 'title'))}
          </span>
        )}
        <StateBadges editor={c} node={node} part="heading" />
        <FoldBadges editor={c} node={node} />
        {caption.length > 0 && (
          <small className="mw-paragraph-count" title={caption.map((p) => p.text).join(' · ')}>
            <NodeScopeCaption parts={caption} />
          </small>
        )}
        {!!node.children.length && bodyToggle}
        {c.outlineEditing === node.id && (
          <button
            aria-label={c.t('collapseEditor')}
            onClick={(e) => {
              e.stopPropagation();
              c.setOutlineEditing(undefined);
            }}
          >
            <Icon name="close" />
          </button>
        )}
        {selected && !c.newHeading && (
          <AddNodeButton
            editor={c}
            node={node}
            child={depth === 0 || (depth === 1 && node.kind !== 'preamble')}
          />
        )}
        {(mark === 'anchor' || (!mark && c.selection.includes(node.id))) && (
          <span className="mw-selection-check" aria-hidden="true">
            <Icon name="check" />
          </span>
        )}
      </div>
      {depth !== 1 && details}
    </article>
  );
  // The chapter header stays pinned while its own paragraphs and its children scroll.
  if (depth === 1 && details)
    return (
      <>
        {row}
        <div
          className="mw-chapter-body"
          data-scope-rail={
            owners?.some((i) => isBranch(i) && !i.readOnly && !i.reviewBatch) || undefined
          }
          data-scope-mark={mark === 'anchor' ? 'covered' : mark}
          {...c.nodeInteraction(node)}
        >
          {details}
        </div>
      </>
    );
  return row;
}
function ReviewRow({
  editor: c,
  node,
  depth,
  mark,
  preview,
}: WithEditor & {
  node: MindNode;
  depth: number;
  mark: StructureMark;
  preview: StructureProjection;
}) {
  const { title, number, previous, body, summary, badge } = React.useMemo(
    () => structureReadingLines(node, mark, preview, c.numbers, c.language),
    [node, mark, preview, c.numbers, c.language],
  );
  const ink = (runs: PaperSpan[]) =>
    runs.map((span, i) => {
      const { tag, attrs } = paperRun(span);
      return tag ? React.createElement(tag, { key: i, ...attrs }, span.text) : span.text;
    });
  return (
    <article
      className="mw-structure-row"
      data-structure-kind={mark.kind}
      data-review-node-id={node.id}
      data-depth={depth}
      tabIndex={-1}
      role="treeitem"
      aria-level={depth + 1}
    >
      <div className="mw-structure-row-title">
        {number && <small className="mw-node-number">{number}</small>}
        <strong>{ink(title)}</strong>
        {mark.kind === 'origin' && <MoveDestination editor={c} origin={node.id} />}
        {previous && <small>{previous}</small>}
        {badge && <small className="mw-structure-badge">{badge}</small>}
      </div>
      {mark.kind !== 'origin' && body.some((span) => span.text) && <p>{ink(body)}</p>}
      {!!summary.length && <p>{ink(summary)}</p>}
    </article>
  );
}
function OutlineBranch({
  editor: c,
  node,
  depth,
  grouped = false,
}: WithEditor & { node: MindNode; depth: number; grouped?: boolean }) {
  const preview = c.structurePreview;
  const mark = preview?.marks.get(node.id);
  const closed = !!node.collapsed;
  const showRow =
    depth ||
    mark ||
    c.value(node, 'body').trim() ||
    closed ||
    c.selection.includes(node.id) ||
    c.editing === node.id ||
    c.outlineEditing === node.id;
  const groupNode = (n: MindNode) => {
    const kind = preview?.marks.get(n.id)?.kind;
    return !!kind && kind !== 'renumber';
  };
  const children: React.ReactNode[] = [];
  if (!closed) {
    for (let i = 0; i < node.children.length;) {
      const child = node.children[i++];
      if (!grouped && groupNode(child)) {
        const run = [child];
        while (i < node.children.length && groupNode(node.children[i]))
          run.push(node.children[i++]);
        children.push(
          <div key={child.id} className="mw-structure-outline-group">
            {run.map((member) => (
              <OutlineBranch key={member.id} editor={c} node={member} depth={depth + 1} grouped />
            ))}
          </div>,
        );
      } else
        children.push(
          <OutlineBranch
            key={child.id}
            editor={c}
            node={child}
            depth={depth + 1}
            grouped={grouped && groupNode(child)}
          />,
        );
    }
  }
  const branch = (
    <>
      {!!showRow &&
        (mark && preview ? (
          <ReviewRow editor={c} node={node} depth={depth} mark={mark} preview={preview} />
        ) : (
          <OutlineRow editor={c} node={node} depth={depth} />
        ))}
      {!!node.children.length && (
        <div
          className="mw-fold-group"
          role="group"
          aria-hidden={closed}
          data-children-of={node.id}
          data-scope-rail={
            c.targets.byNode
              .get(node.id)
              ?.some((i) => i.nodeId === node.id && isBranch(i) && !i.readOnly && !i.reviewBatch) ||
            undefined
          }
          ref={(el) => {
            if (el) el.inert = closed;
          }}
        >
          <div className="mw-fold-clip">{children}</div>
        </div>
      )}
      {node.id === c.creatingParentId && <CreatingChildren language={c.language} />}
    </>
  );
  return depth === 1 ? <div className="mw-chapter-section">{branch}</div> : branch;
}
export function OutlineView({ editor: c }: WithEditor) {
  useNodeDrag(c, c.navigation.outline);
  useListMotion(c.navigation.outline, '.mw-block[data-node-id], .mw-chapter-section');
  const root = c.visible[0]?.node;
  return (
    <>
      <div
        className="mw-outline"
        ref={c.navigation.outline}
        onScroll={c.navigation.onScroll}
        role="tree"
        aria-multiselectable="true"
      >
        {root && <OutlineBranch key={documentKey(c.snapshot)} editor={c} node={root} depth={0} />}
      </div>
      <div className="mw-new-chapter-band">
        <FoldLevels editor={c} />
        <button
          type="button"
          className="mw-new-chapter"
          disabled={c.locked || c.busy || !!c.recovery}
          onClick={() => void c.perform(() => c.add(true, c.snapshot?.root, 'plus'))}
        >
          <Icon name="plus" /> {c.t('newChapter')}
        </button>
      </div>
    </>
  );
}
