import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { maxWritingInstruction } from '../../model.ts';
import { appendCardInstruction } from '../quote-draft.ts';
import type { EditorProps } from '../types.ts';
import { writingInstruction, type WritingAction } from '../instruction.ts';
import type { ActionRow } from '../components/WritingActions.tsx';
import type { EditorController } from './useEditor.ts';
import type { useBlockQuotes } from './useBlockQuotes.ts';

const noSubscription = () => () => {};
const noBlock = () => '';

type Quotes = ReturnType<typeof useBlockQuotes>;

// rc.3 exposes a void submit(). Its acknowledgement is the return to editing:
// accepted messages consume the draft, refusal leaves it intact for manual send.
function submitDraft(host: EditorProps, signal: AbortSignal) {
  return new Promise<boolean | undefined>((resolve) => {
    let off: (() => void) | undefined;
    let finished = false;
    // A lost acknowledgement leaves delivery unknown. Release only our wait;
    // the host owns its freeze and the author can inspect the conversation.
    const stopWaiting = () => settle(undefined);
    const timer = setTimeout(stopWaiting, 15000);
    function settle(accepted?: boolean) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      off?.();
      signal.removeEventListener('abort', stopWaiting);
      resolve(accepted);
    }
    async function start() {
      const result: unknown = host.inputActions!.submit();
      if (result !== undefined) {
        const receipt: unknown = await result;
        if (typeof receipt === 'boolean') return settle(receipt);
        if (receipt && typeof receipt === 'object' && 'ok' in receipt)
          return settle(receipt.ok === true);
      }
      if (finished) return;
      const check = (state?: ReturnType<NonNullable<EditorProps['readInput']>>) => {
        if (!state) settle();
        else if (state.phase === 'plain' || state.phase === 'claimed') settle(state.draft === '');
      };
      check(host.readInput?.(host.sessionId) ?? host.readComposer?.(host.sessionId)?.state);
      if (finished) return;
      if (!host.observeComposer) return settle();
      off = host.observeComposer(host.sessionId, (draft) => check(draft?.state));
      if (finished) off(); // A subscription may immediately deliver its first value.
    }
    signal.addEventListener('abort', stopWaiting, { once: true });
    void start().catch(() => settle(false));
  });
}

export function useWritingPresets(
  c: EditorController,
  host: EditorProps,
  quotes: Quotes,
  covered: boolean,
  scopeReason: string,
) {
  const [running, setRunning] = useState(false);
  const [pending, setPending] = useState('');
  const [receipt, setReceipt] = useState<{ text: string; sentAction?: WritingAction }>();
  const flight = useRef<AbortController>();
  const feedbackTimer = useRef<ReturnType<typeof setTimeout>>();
  useLayoutEffect(() => {
    setRunning(false);
    return host.observeRunning?.(host.sessionId, setRunning);
  }, [host.observeRunning, host.sessionId]);
  useLayoutEffect(() => {
    setPending('');
    setReceipt(undefined);
    return () => {
      flight.current?.abort();
      flight.current = undefined;
      clearTimeout(feedbackTimer.current);
    };
  }, [host.sessionId, c.documentGeneration, covered, c.tabInfo.tab.visible]);

  const removedReason = c.t('presetSessionRemoved');
  const block = useMemo(
    () => host.bindComposerBlock?.(host.sessionId, removedReason),
    [host.bindComposerBlock, host.sessionId, removedReason],
  );
  const hostReason = useSyncExternalStore(
    block?.subscribe ?? noSubscription,
    block?.getSnapshot ?? noBlock,
  );
  const claimed = quotes.phase === 'claimed';
  const locked = quotes.phase && quotes.phase !== 'plain' && !claimed;
  const reason =
    hostReason ||
    (running || c.locked
      ? c.t('presetGenerating')
      : locked
        ? c.t('presetSending')
        : claimed && !covered
          ? c.t('presetCommand')
          : scopeReason);
  const current = useRef({ c, host, quotes, covered, reason, block });
  current.current = { c, host, quotes, covered, reason, block };
  return useMemo<ActionRow>(
    () => ({
      style: c.uiStyle,
      language: c.language,
      t: c.t,
      reason: pending || reason,
      feedback: receipt?.text,
      sentAction: receipt?.sentAction,
      async send(action) {
        const initial = current.current;
        if (flight.current || initial.reason || !initial.c.currentDocument()) return;
        const controller = new AbortController();
        flight.current = controller;
        const composition = initial.quotes.composition?.current;
        try {
          if (composition) {
            setPending(initial.c.t('presetComposing'));
            // The browser dispatches the final input after compositionend. Read the
            // latest draft on the next task, including the last committed character.
            const committed = await new Promise<boolean>((resolve) => {
              composition.resumePreset = (ok) => setTimeout(() => resolve(ok), 0);
            });
            if (!committed) return;
          }
          const { c, host, covered, reason } = current.current;
          if (
            controller.signal.aborted ||
            reason ||
            current.current.block?.getSnapshot() ||
            !c.currentDocument(initial.c.snapshot?.token) ||
            c.targets.key !== initial.c.targets.key ||
            c.tabInfo.tab.visible === false
          )
            return;
          setPending(c.t('presetSending'));
          setReceipt(undefined);
          if (covered) {
            const excess =
              writingInstruction(action, c.instructionFor(c.targets)).length -
              maxWritingInstruction;
            if (excess > 0) {
              setReceipt({ text: c.t('presetTooLong').replace('{n}', String(excess)) });
              return;
            }
            await c.perform(async () => {
              try {
                await c.ai('polish', { action });
              } catch (error) {
                if (!controller.signal.aborted) setReceipt({ text: c.t('presetGenerationFailed') });
                throw error;
              }
            });
            return;
          }
          const draft = host.readComposer?.(host.sessionId);
          if (draft && draft.state.phase !== 'plain') return;
          const appended =
            appendCardInstruction(host.inputActions, draft, action.instruction) ??
            host.appendInstruction?.(host.sessionId, action.instruction);
          if (!appended) {
            c.setNotice(c.t('draftAppendFailed'));
            return;
          }
          let message = c.t('presetUnavailable');
          let accepted: boolean | undefined;
          if (host.inputActions?.submit) {
            accepted = await submitDraft(host, controller.signal);
            message = accepted
              ? c
                  .t('presetSent')
                  .replace('{name}', c.language.startsWith('zh') ? action.zh : action.en)
              : c.t(
                  accepted !== false
                    ? 'presetUnconfirmed'
                    : draft?.state.attachmentIds?.length
                      ? 'presetAttachmentRefused'
                      : 'presetRefused',
                );
          }
          if (!controller.signal.aborted) {
            setReceipt({ text: message, sentAction: accepted ? action : undefined });
            clearTimeout(feedbackTimer.current);
            feedbackTimer.current = setTimeout(() => setReceipt(undefined), 4000);
          }
        } finally {
          if (flight.current === controller) {
            flight.current = undefined;
            setPending('');
          }
        }
      },
    }),
    [c.language, c.uiStyle, pending, reason, receipt],
  );
}
