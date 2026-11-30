import React from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client';
import { QUOTE_NOTICE } from '../quotes.ts';

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'mindwrite-integrity': { message: string };
    'mindwrite-suggestions': { count: number; turn: number; summary?: string };
  }
}

// rc.3 folds ordinary context notices into "context injected" in compact Chat.
// A dedicated input-level row keeps the security warning visible after a turn
// ends, and reconstructs it from the durable event when the session is reopened.
export const integrityNotice: ConversationNodeDefinition<{ message: string }> = {
  kind: 'mindwrite-integrity',
  target: 'chat',
  match: (event) => {
    if (
      String(event.type) === QUOTE_NOTICE &&
      typeof (event.data as { message?: unknown })?.message === 'string'
    )
      return { id: String(event.seq), role: 'start' };
    return event.type === 'user/message' &&
      (event.data.source as { kind: string }).kind === 'mindwrite-integrity' &&
      event.surfaceOp === 'append'
      ? { id: String(event.data.id), role: 'start' }
      : null;
  },
  start: (_context, match) => {
    const event = match.event;
    if (String(event.type) === QUOTE_NOTICE)
      return { message: (event.data as { message: string }).message };
    if (event.type !== 'user/message') throw new Error('Expected integrity notice');
    return {
      message: event.data.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n'),
    };
  },
  update: (context) => context.state,
  buildViewNode: (context) =>
    context.state && context.start
      ? {
          key: context.key,
          id: context.id,
          kind: 'mindwrite-integrity',
          target: 'chat',
          anchorSeq: context.start.event.seq + 0.01,
          location: context.start.location,
          visibility: 'visible',
          groupTree: 'input',
          data: context.state,
        }
      : null,
};

function IntegrityNotice({ node }: ChatNodeViewProps<'mindwrite-integrity'>) {
  return (
    <div className="mw-chat-integrity" role="alert" data-mindwrite-integrity>
      {node.data.message}
    </div>
  );
}

type Summary = { count: number; turn: number; summary?: string };

const summaryNotice: ConversationNodeDefinition<Summary> = {
  kind: 'mindwrite-suggestions',
  target: 'chat',
  match: (event) => {
    if (event.type !== 'user/message' || event.surfaceOp !== 'append') return null;
    const source = event.data.source as { kind: string; count?: number; turn?: number };
    return source.kind === 'mindwrite-suggestions' &&
      Number.isSafeInteger(source.count) &&
      Number.isSafeInteger(source.turn) &&
      source.count! >= 0 &&
      source.turn! > 0
      ? { id: String(event.data.id), role: 'start' }
      : null;
  },
  start: (_context, match) => {
    if (match.event.type !== 'user/message') throw Error('Expected a suggestion receipt');
    const { count, turn, summary } = match.event.data.source as unknown as Summary;
    return { count, turn, summary };
  },
  update: (context) => context.state,
  buildViewNode: (context) =>
    context.state && context.start
      ? {
          key: context.key,
          id: context.id,
          kind: 'mindwrite-suggestions',
          target: 'chat',
          anchorSeq: context.start.event.seq + 0.01,
          location: context.start.location,
          visibility: 'visible',
          groupTree: 'input',
          data: context.state,
        }
      : null,
};

// rc.3 uses the same data-chat-flow on a column and on a nested process group.
const columnSelector = '[data-chat-flow]:not([data-step-process-content])';
const completedSeat = 'data-mw-completed-seat';
const seatSelector = `[data-chat-flow-kind="turn-trigger"],[data-chat-flow-kind="turn-process"],[data-step-process],[data-chat-flow-kind="context"],[${completedSeat}]`;
const columns = new WeakMap<Element, ReturnType<typeof watchColumn>>();

function updateSeat(seat: Element) {
  const column = seat.closest(columnSelector);
  const keys = column && columns.get(column)?.keys;
  const kind = seat.getAttribute('data-chat-flow-kind');
  const key =
    kind === 'context'
      ? seat.getAttribute('data-chat-node-key')
      : kind === 'turn-trigger' || kind === 'turn-process' || seat.hasAttribute('data-step-process')
        ? seat.getAttribute('data-chat-turn')
        : null;
  seat.toggleAttribute(completedSeat, !!(key && keys?.has(key)));
}

function watchColumn(column: Element) {
  const keys = new Map<string, number>();
  let scheduled = false;
  function refresh() {
    if (scheduled) return;
    scheduled = true;
    // Replaying a page can mount many historical receipts in one React commit.
    queueMicrotask(() => {
      scheduled = false;
      column.querySelectorAll(seatSelector).forEach(updateSeat);
    });
  }
  function visit(node: Node, selector: string) {
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (el.matches(selector)) updateSeat(el);
    el.querySelectorAll(selector).forEach(updateSeat);
  }
  function changed(records: MutationRecord[]) {
    for (const record of records) {
      if (record.type === 'attributes') updateSeat(record.target as Element);
      else {
        for (const node of record.removedNodes) visit(node, `[${completedSeat}]`);
        for (const node of record.addedNodes) visit(node, seatSelector);
      }
    }
  }
  const observer = new MutationObserver(changed);
  observer.observe(column, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'data-chat-turn',
      'data-chat-flow-kind',
      'data-chat-node-key',
      'data-step-process',
    ],
  });
  return {
    keys,
    refresh,
    stop() {
      changed(observer.takeRecords());
      observer.disconnect();
    },
  };
}

export function observeSuggestionReceipt(column: Element, turn: number, id: string) {
  let tracker = columns.get(column);
  if (!tracker) {
    tracker = watchColumn(column);
    columns.set(column, tracker);
  }
  // Chat's input-message definition uses conversationContextKey(kind, id).
  // The complete host key distinguishes messages whose IDs share a suffix.
  const keys = [String(turn), `13:input-message${id}`];
  for (const key of keys) tracker.keys.set(key, (tracker.keys.get(key) ?? 0) + 1);
  tracker.refresh();
  return () => {
    for (const key of keys) {
      const remaining = tracker.keys.get(key)! - 1;
      if (remaining) tracker.keys.set(key, remaining);
      else tracker.keys.delete(key);
    }
    if (!tracker.keys.size) {
      columns.delete(column);
      tracker.stop();
    }
    tracker.refresh();
  };
}

function SuggestionSummary({ node }: ChatNodeViewProps<'mindwrite-suggestions'>) {
  const { turn, count, summary } = node.data;
  const receipt = React.useRef<HTMLSpanElement>(null);
  React.useLayoutEffect(() => {
    const column = receipt.current?.closest(columnSelector);
    if (column) return observeSuggestionReceipt(column, turn, node.id);
  }, [turn, node.id]);
  return (
    <span ref={receipt} role="status" data-mindwrite-summary={turn}>
      {summary ?? `已对 ${count} 条给出改写建议`}
    </span>
  );
}

export function registerIntegrityNotice(ctx: Context) {
  ctx.effect(() => ctx.uiConversation.events.register(summaryNotice));
  ctx.effect(() =>
    ctx.slots.inject('conversation.chat.node', () =>
      ctx.slots.register(
        { name: 'conversation.chat.node', key: 'mindwrite-suggestions' },
        SuggestionSummary,
      ),
    ),
  );
  ctx.effect(() => ctx.uiConversation.events.register(integrityNotice));
  ctx.effect(() =>
    ctx.slots.inject('conversation.chat.node', () =>
      ctx.slots.register(
        { name: 'conversation.chat.node', key: 'mindwrite-integrity' },
        IntegrityNotice,
      ),
    ),
  );
}
