import type {
  DraftSnapshot,
  InputActions,
  InputState,
} from '@deepseek-ai/dsh-client-ui-conversation/client';
import { quoteLines, type BlockQuote, type ResolvedQuote } from '../quotes.ts';

export interface ComposerDraft {
  state: InputState;
  document: DraftSnapshot;
}
export type ProjectedCards = Map<
  string,
  { sessionId: string; owner: string; grant: ResolvedQuote; inserted: boolean }
>;

/** DSH publishes expanded clipboard text, but accepts caret positions in chip units. */
export function startInstructionLine(actions: InputActions, state: InputState) {
  const { end, draftRev } = actions.captureInsertion();
  if (state.phase !== 'plain' || state.draftRev !== draftRev) return;
  const place = (at: number, text = '') =>
    actions.insertText(text, { start: at, end: at, draftRev });
  let last = end;
  // Most inserts already leave the caret at the end. When focus restored an earlier
  // position, find the final valid collapsed span. Empty edits only move the selection.
  if (place(last + 1)) {
    last++;
    let upper = state.draft.length;
    while (last < upper) {
      const at = Math.ceil((last + upper) / 2);
      if (place(at)) last = at;
      else upper = at - 1;
    }
  }
  if (state.draft.endsWith('\n ')) {
    place(last - 1);
    return;
  }
  // Chromium paints the caret before a terminal LF in a pre-wrapped text node.
  // Keep a space on the new line and place the caret before it. DSH trims it on send.
  const suffix = state.draft.endsWith('\n') ? ' ' : '\n ';
  if (place(last, suffix)) {
    const at = last + suffix.length - 1;
    actions.insertText('', { start: at, end: at, draftRev: actions.captureInsertion().draftRev });
  }
}

export function draftQuotes(doc: DraftSnapshot) {
  const atoms = [
    ...(doc.quotes ?? []),
    ...doc.references,
    ...(doc.command ? [{ offset: 0, length: doc.command.token.trimEnd().length }] : []),
  ].sort((a, b) => a.offset - b.offset);
  const boundaries = (doc.quotes ?? []).flatMap((q) => [q.offset, q.offset + q.length]);
  const targets = [];
  for (const line of quoteLines(doc.text, boundaries)) {
    const { raw, start, canonical } = line;
    const code = line.code ?? line.reference;
    if (!canonical || !code) continue;
    const end = start + raw.length;
    const atom = atoms.find((a) => a.offset < end && a.offset + a.length > start);
    if (
      !atom ||
      ('text' in atom &&
        atom.text === canonical &&
        atom.offset === start &&
        atom.length === raw.length)
    )
      targets.push({ start, end, text: canonical, code, native: !!atom });
  }
  // A native atom retains its ownership even if nearby author text opens a Markdown fence.
  const seen = new Set(targets.filter((t) => t.native).map((t) => t.start));
  for (const atom of doc.quotes ?? []) {
    if (seen.has(atom.offset)) continue;
    const raw = doc.text.slice(atom.offset, atom.offset + atom.length);
    const [line] = quoteLines(raw);
    const code = line?.code ?? line?.reference;
    if (code && line.canonical === atom.text && raw === line.raw)
      targets.push({
        start: atom.offset,
        end: atom.offset + atom.length,
        text: atom.text,
        code,
        native: true,
      });
  }
  return { atoms, targets };
}

/** DSH TokenSpan counts each quote, reference or command chip as one character. */
function composerOffset(at: number, atoms: readonly { offset: number; length: number }[]) {
  return at - atoms.reduce((sum, a) => sum + (a.offset + a.length <= at ? a.length - 1 : 0), 0);
}

export function collapseToDraftEnd(actions: InputActions, draft: ComposerDraft) {
  const end = composerOffset(draft.document.text.length, draftQuotes(draft.document).atoms);
  return actions.insertText('', { start: end, end, draftRev: draft.state.draftRev });
}

/** Place one native card before its next retained neighbor, or at the end of the draft.
 * Remove only a separator observed being created by this exact insertion. Existing
 * whitespace, including a matching separator typed by the author, stays byte-for-byte intact. */
export function insertSelectionCard(
  read: () => ComposerDraft | undefined,
  actions: InputActions,
  card: BlockQuote,
  before?: string,
) {
  const draft = read();
  if (!draft || draft.state.phase !== 'plain' || draft.document.text !== draft.state.draft)
    return false;
  const next = before && draft.document.quotes?.find((q) => q.text === before);
  const offset = next ? next.offset : draft.document.text.length;
  const atoms = draftQuotes(draft.document).atoms;
  const at = composerOffset(offset, atoms);
  const prefix = draft.document.text.slice(0, offset),
    suffix = draft.document.text.slice(offset);
  // A collapsed empty edit beside a Lexical decorator can acknowledge the requested
  // offset but still insert at its leading edge when the native editor is hidden.
  // Use a point inside a text leaf, with a character on either side, so neither
  // end of a paragraph nor a decorator has to represent the insertion point.
  const anchor = atoms.some((a) => a.offset === offset || a.offset + a.length === offset)
    ? ' '
    : '';
  const padding = anchor + anchor;
  const anchoredText = prefix + padding + suffix;
  const edit = (snapshot: ComposerDraft, start: number, end: number, text = '') =>
    actions.insertText(text, { start, end, draftRev: snapshot.state.draftRev });
  if (!edit(draft, at, at, padding)) return false;
  function removeAnchor(expected: string, length = padding.length) {
    if (!anchor) return true;
    const current = read();
    return (
      !!current &&
      current.state.phase === 'plain' &&
      current.document.text === expected &&
      current.state.draft === expected &&
      edit(current, at, at + length)
    );
  }
  const padded = read();
  if (
    !padded ||
    padded.document.text !== anchoredText ||
    (anchor && !edit(padded, at + 1, at + 1)) ||
    !actions.insertQuote(card.text, card.summary)
  ) {
    removeAnchor(anchoredText);
    return false;
  }
  const after = read();
  if (!after || after.document.text !== after.state.draft || after.state.phase !== 'plain')
    return false;
  // Prove which one occurrence and optional host-created separator were inserted
  // by reconstructing the exact previous text. This preserves even identical author spaces.
  for (const { atom } of selectionAtoms(after.document, [card])) {
    const text = after.document.text;
    const tail = text.slice(atom.offset + atom.length);
    const head = text.slice(0, atom.offset);
    const separator = tail.startsWith(' ') && head + tail.slice(1) === anchoredText ? 1 : 0;
    if (head + tail.slice(separator) !== anchoredText) continue;
    const position = composerOffset(atom.offset, draftQuotes(after.document).atoms);
    if (atom.offset !== offset + anchor.length) {
      if (edit(after, position, position + 1 + separator)) removeAnchor(anchoredText);
      return false;
    }
    const trim = separator + anchor.length;
    if (trim && !edit(after, position + 1, position + 1 + trim)) return false;
    return removeAnchor(
      head + text.slice(atom.offset, atom.offset + atom.length) + tail.slice(trim),
      anchor.length,
    );
  }
  return false;
}

/** Resolve native occurrences by both the signed line and the plugin's display summary.
 * A quote of the same text made from chat has no such summary. Plain typed lines have no atom. */
export function selectionAtoms(doc: DraftSnapshot, grants: ResolvedQuote[]) {
  const signed = new Map(grants.map((q) => [q.text, q]));
  return (doc.quotes ?? []).flatMap((atom) => {
    const grant = signed.get(atom.text);
    const a = atom.summary,
      b = grant?.summary;
    if (
      !b ||
      !a ||
      a.title !== b.title ||
      a.label !== b.label ||
      a.body !== b.body ||
      a.detail !== b.detail
    )
      return [];
    return [{ atom, grant }];
  });
}
export function clearSelectionCards(
  read: () => ComposerDraft | undefined,
  actions: InputActions,
  grants: ResolvedQuote[],
  keep: ResolvedQuote[] = [],
) {
  const initial = read();
  if (!initial || initial.document.text !== initial.state.draft || initial.state.phase !== 'plain')
    return false;
  const matches = selectionAtoms(initial.document, grants);
  const retained = new Set(keep.map((q) => q.code));
  const remove = matches.filter(({ grant }) => !retained.delete(grant.code));
  for (const { atom, grant } of remove.reverse()) {
    const live = read();
    if (
      !live ||
      live.state.phase !== 'plain' ||
      live.document.text !== live.state.draft ||
      !selectionAtoms(live.document, [grant]).some(({ atom: q }) => q.offset === atom.offset)
    )
      return false;
    const start = composerOffset(atom.offset, draftQuotes(live.document).atoms);
    if (!actions.insertText('', { start, end: start + 1, draftRev: live.state.draftRev }))
      return false;
  }
  return true;
}
