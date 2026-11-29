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

// An ordinary space has no identity in a DSH draft. Keep receipts only for spaces
// witnessed at insertion, and rebase their UTF-16 positions across observed edits.
type SpaceReceipts = { document: DraftSnapshot; marks: Map<number, string> };
const cardSpaces = new WeakMap<InputActions, SpaceReceipts>();

function changedSpan(old: string, current: string, caret: number) {
  // Where adjacent spaces are identical, the live caret distinguishes deleting
  // the plugin's space from deleting the author's next space.
  let start = caret - Math.max(0, current.length - old.length);
  let oldEnd = caret - (current.length - old.length);
  if (
    start >= 0 &&
    oldEnd >= start &&
    old.slice(0, start) === current.slice(0, start) &&
    old.slice(oldEnd) === current.slice(caret)
  )
    return { start, oldEnd };
  start = 0;
  while (start < old.length && old[start] === current[start]) start++;
  oldEnd = old.length;
  let newEnd = current.length;
  while (oldEnd > start && newEnd > start && old[oldEnd - 1] === current[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return { start, oldEnd };
}

export function observeCardSpaces(actions: InputActions, draft: ComposerDraft) {
  const previous = cardSpaces.get(actions);
  const text = draft.document.text;
  if (!previous || draft.state.draft !== text || previous.document.text === text) return false;
  const old = previous.document.text;
  const caret = actions.captureInsertion();
  const atoms = draftQuotes(draft.document).atoms;
  let cursor = caret.end;
  for (const a of atoms) {
    if (a.offset >= cursor) break;
    cursor += a.length - 1;
  }
  const { start, oldEnd } = changedSpan(
    old,
    text,
    caret.draftRev === draft.state.draftRev ? cursor : -1,
  );
  const marks = new Map<number, string>();
  let orphan: number | undefined;
  for (const [offset, signed] of previous.marks) {
    const next =
      offset < start ? offset : offset >= oldEnd ? offset + text.length - old.length : -1;
    if (text[next] !== ' ') continue;
    if (draft.document.quotes?.some((q) => q.text === signed && q.offset < next)) {
      marks.set(next, signed);
    } else if (
      previous.document.quotes?.some(
        (q) =>
          q.text === signed &&
          q.offset + q.length <= offset &&
          old.slice(0, q.offset) + old.slice(q.offset + q.length) === text,
      )
    ) {
      // The host normally removes the separator together with the chip. A selection
      // deletion can remove just the chip. Only clean up that exact observed edit.
      orphan = next;
    }
  }
  if (marks.size) cardSpaces.set(actions, { document: draft.document, marks });
  else cardSpaces.delete(actions);
  if (orphan === undefined || draft.state.phase !== 'plain') return false;
  const at = composerOffset(orphan, atoms);
  return actions.insertText('', { start: at, end: at + 1, draftRev: draft.state.draftRev });
}

function readCardDraft(read: () => ComposerDraft | undefined, actions: InputActions) {
  let draft = read();
  if (draft && observeCardSpaces(actions, draft)) draft = read();
  return draft?.state.phase === 'plain' && draft.document.text === draft.state.draft
    ? draft
    : undefined;
}

// Writing actions append directly after a trailing Mindwrite card. Other drafts
// keep the host's normal paragraph-append behavior.
export function appendCardInstruction(
  actions: InputActions | undefined,
  draft: ComposerDraft | undefined,
  prompt: string,
) {
  if (!actions?.insertText || !draft) return;
  const { atoms, targets } = draftQuotes(draft.document);
  const last = targets.findLast((t) => t.native);
  const tail = draft.document.text.slice(last?.end ?? 0);
  const separator =
    last && /^\s*$/.test(tail) ? (tail ? '' : ' ') : draft.document.text ? '\n' : '';
  if (draft.state.phase !== 'plain' || draft.state.draft !== draft.document.text) return false;
  const end = composerOffset(draft.document.text.length, atoms);
  return actions.insertText(separator + prompt, {
    start: end,
    end,
    draftRev: draft.state.draftRev,
  });
}

/** Place one native card before its next retained neighbor, or at the end of the draft.
 * Retain one spacer when the following text does not already start with whitespace. */
export function insertSelectionCard(
  read: () => ComposerDraft | undefined,
  actions: InputActions,
  card: BlockQuote,
  before?: string,
) {
  const draft = readCardDraft(read, actions);
  if (!draft) return false;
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
    const wanted = /^\s/.test(suffix) ? '' : ' ';
    const trim = separator + anchor.length;
    if (tail.slice(0, trim) !== wanted && !edit(after, position + 1, position + 1 + trim, wanted))
      return false;
    const raw = text.slice(atom.offset, atom.offset + atom.length);
    if (!removeAnchor(head + raw + wanted + suffix, anchor.length)) return false;
    const final = read();
    if (!final || final.document.text !== prefix + raw + wanted + suffix) return false;
    if (wanted) {
      observeCardSpaces(actions, final);
      const receipt = cardSpaces.get(actions) ?? {
        document: final.document,
        marks: new Map<number, string>(),
      };
      receipt.marks.set(offset + raw.length, atom.text);
      cardSpaces.set(actions, receipt);
    }
    return true;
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
  const initial = readCardDraft(read, actions);
  if (!initial) return false;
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
    observeCardSpaces(actions, live);
    const atoms = draftQuotes(live.document).atoms;
    const start = composerOffset(atom.offset, atoms);
    const after = atom.offset + atom.length;
    const nextAtom = atoms.find((a) => a.offset >= after);
    const spacer = [...(cardSpaces.get(actions)?.marks ?? [])].find(
      ([offset, signed]) =>
        signed === atom.text && offset >= after && (!nextAtom || offset < nextAtom.offset),
    );
    // If text was typed between chip and separator, preserve it in the same revision-guarded edit.
    const kept = spacer ? live.document.text.slice(after, spacer[0]) : '';
    const end = start + 1 + (spacer ? kept.length + 1 : 0);
    if (!actions.insertText(kept, { start, end, draftRev: live.state.draftRev })) return false;
  }
  return true;
}
