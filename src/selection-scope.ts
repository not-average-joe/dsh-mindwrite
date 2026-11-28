import { MindError, type MindNode, type Scope } from './model.ts';
import { naturalParagraphs, paragraphSelection, type ParagraphGrant } from './paragraphs.ts';
import type { RevisionPin } from './suggestions.ts';

export type ScopeKind = 'document' | 'branch' | 'node' | 'paragraph';
export type ScopeField = 'body' | 'title' | 'note' | 'children';
export interface ScopeItem {
  nodeId: string;
  scopeKind?: ScopeKind;
  paragraph?: number;
  readOnly?: true;
  field?: ScopeField;
  version?: string;
  /** Membership at selection time, including folded descendants. */
  memberIds?: string[];
  /** Explicit structure targets retained by an equivalent merge. */
  anchors?: string[];
  reviewBatch?: string;
  renewal?: { previousCode: string; pin?: RevisionPin };
}

export const scopeThresholds = {
  warn: { words: 3000, sections: 9 },
  confirm: { words: 10000, sections: 30 },
} as const;
export const referenceCharacterLimit = 24000;

interface Stats {
  sections: number;
  words: number;
  folded: number;
}
export function scopeGuard(size: Pick<Stats, 'words' | 'sections'>, document: boolean) {
  const reaches = (limit: (typeof scopeThresholds)[keyof typeof scopeThresholds]) =>
    size.words >= limit.words || size.sections >= limit.sections;
  return document || reaches(scopeThresholds.confirm)
    ? 'confirm'
    : reaches(scopeThresholds.warn)
      ? 'warn'
      : 'normal';
}

export const scopeTerms = (item: ScopeItem) =>
  JSON.stringify([!!item.readOnly, item.field ?? 'body', item.version]);
export const scopeKindOf = (i: ScopeItem) =>
  i.scopeKind ?? (i.paragraph === undefined ? 'node' : 'paragraph');
export const isBranch = (i: Pick<ScopeItem, 'scopeKind'>) =>
  i.scopeKind === 'branch' || i.scopeKind === 'document';
export const scopeChanged = () => new MindError('CONFLICT', '选区或原文已改变，请重新选择。');
export const scopeConflict = '可改范围包含只读项，请先收窄可改范围，再发送。';
export const fieldForMode = (mode: Scope['mode']): ScopeField =>
  mode === 'expand' ? 'children' : mode === 'polish' ? 'body' : mode;
const countWords = (text: string) => Array.from(text.replace(/\s/gu, '')).length;
export interface ScopeMember {
  nodeId: string;
  paragraph?: number;
  original: string;
}
export interface FrozenScope {
  nodeId: string;
  scopeKind: ScopeKind;
  field: ScopeField;
  readOnly: boolean;
  members: ScopeMember[];
  anchors: string[];
  /** Only a panel action explicitly requesting this field can use these originals. */
  structure?: { nodeId: string; title: string; note: string; children: string }[];
}

type Coverage = Map<string, Set<number> | null>;
function addMember(area: Coverage, id: string, ordinal?: number) {
  if (ordinal === undefined) area.set(id, null);
  else if (area.get(id) !== null) {
    const ordinals = area.get(id) ?? new Set<number>();
    ordinals.add(ordinal);
    area.set(id, ordinals);
  }
}
function containsReference(area: Coverage, members: { nodeId: string; paragraph?: number }[]) {
  return (
    members.length > 0 &&
    members.every((m) => {
      const ordinals = area.get(m.nodeId);
      return ordinals === null || (m.paragraph !== undefined && ordinals?.has(m.paragraph));
    })
  );
}

/** Index the saved tree, including invisible rows. Viewport projection never defines authority. */
export function scopeModel(root?: MindNode, version?: string) {
  const rows: MindNode[] = [];
  const index = new Map<string, { start: number; end: number; hidden: boolean }>();
  function visit(node: MindNode, hidden: boolean) {
    const row = { start: rows.length, end: 0, hidden };
    index.set(node.id, row);
    rows.push(node);
    for (const child of node.children) visit(child, hidden || node.collapsed);
    row.end = rows.length;
  }
  if (root) visit(root, false);
  function pick(nodeId: string, paragraph?: number): ScopeItem {
    const row = index.get(nodeId);
    const scopeKind: ScopeKind =
      paragraph !== undefined
        ? 'paragraph'
        : root?.id === nodeId
          ? 'document'
          : row && rows[row.start].children.length
            ? 'branch'
            : 'node';
    return {
      nodeId,
      scopeKind,
      ...(version && { version }),
      ...(row &&
        (scopeKind === 'branch' || scopeKind === 'document') && {
          memberIds: rows.slice(row.start, row.end).map((n) => n.id),
        }),
      ...(paragraph !== undefined && { paragraph }),
    };
  }
  function nodes(i: ScopeItem) {
    if (i.memberIds && isBranch(i))
      return i.memberIds.flatMap((id) => {
        const row = index.get(id);
        return row ? [rows[row.start]] : [];
      });
    const row = index.get(i.nodeId);
    return row ? rows.slice(row.start, isBranch(i) ? row.end : row.start + 1) : [];
  }
  function covers(i: ScopeItem, target: ScopeItem) {
    if (i.reviewBatch || target.reviewBatch) return false;
    if (i.nodeId === target.nodeId)
      return (
        isBranch(i) ||
        (!isBranch(target) && (i.paragraph === undefined || i.paragraph === target.paragraph))
      );
    if (isBranch(i) && i.memberIds) return i.memberIds.includes(target.nodeId);
    const a = index.get(i.nodeId),
      b = index.get(target.nodeId);
    return !!(isBranch(i) && a && b && a.start < b.start && b.start < a.end);
  }
  function normalize(items: ScopeItem[]) {
    if (items.length < 2) return items;
    // Never turn an archived single-node card or a pinned review into a branch.
    const groups = new Map<string, Set<number>>();
    const kept = new Map(items.map((item, i) => [i, item]));
    items.forEach((item, i) => {
      if (
        (version && item.version && item.version !== version) ||
        !item.scopeKind ||
        item.reviewBatch ||
        item.renewal ||
        !index.has(item.nodeId)
      )
        return;
      const key = scopeTerms(item);
      const positions = groups.get(key) ?? new Set<number>();
      positions.add(i);
      groups.set(key, positions);
    });
    for (const positions of groups.values()) {
      const at = new Map<string, number[]>();
      const seenParagraphs = new Set<string>();
      for (const i of positions) {
        const id = items[i].nodeId;
        if (items[i].paragraph !== undefined) {
          const address = JSON.stringify([id, items[i].paragraph]);
          if (seenParagraphs.has(address)) {
            kept.delete(i);
            continue;
          }
          seenParagraphs.add(address);
        }
        const local = at.get(id) ?? [];
        local.push(i);
        at.set(id, local);
      }
      function collect(node: MindNode): { full: boolean; slots: number[] } {
        const local = at.get(node.id) ?? [];
        const whole = local.find((i) => items[i].paragraph === undefined);
        const branch = local.find((i) => isBranch(items[i]));
        const children = node.children.map(collect);
        const slots = [...local, ...children.flatMap((c) => c.slots)];
        if (branch !== undefined) {
          for (const i of slots) if (i !== branch) kept.delete(i);
          return { full: true, slots: [branch] };
        }
        if (whole !== undefined) {
          for (const i of local) if (i !== whole) kept.delete(i);
          if (
            node.children.length &&
            children.every((c) => c.full) &&
            (items[whole].field ?? 'body') === 'body'
          ) {
            const anchors = slots.flatMap(
              (i) =>
                kept.get(i)?.anchors ??
                (kept.has(i) && !items[i].paragraph ? [items[i].nodeId] : []),
            );
            const first = slots.reduce((earliest, i) => Math.min(earliest, i));
            for (const i of slots) kept.delete(i);
            kept.set(first, {
              ...items[whole],
              ...pick(node.id),
              version: items[whole].version,
              anchors: [...new Set(anchors)],
            });
            return { full: true, slots: [first] };
          }
          return {
            full: !node.children.length,
            slots: [whole, ...children.flatMap((c) => c.slots)],
          };
        }
        return { full: false, slots };
      }
      if (root) collect(root);
    }
    const output = [...kept].sort(([a], [b]) => a - b).map(([, i]) => i);
    return output.length === items.length && output.every((v, i) => v === items[i])
      ? items
      : output;
  }

  function freeze(item: ScopeItem, field: ScopeField = item.field ?? 'body'): FrozenScope {
    const kind = scopeKindOf(item);
    const selected = nodes(item);
    if (
      !selected.length ||
      (kind === 'document' && item.nodeId !== root?.id) ||
      (kind === 'branch' && item.nodeId === root?.id) ||
      (kind === 'paragraph') !== (item.paragraph !== undefined)
    )
      throw scopeChanged();
    const anchors = item.paragraph === undefined ? (item.anchors ?? [item.nodeId]) : [];
    const members = new Map(selected.map((n) => [n.id, n]));
    if (
      (item.paragraph === undefined && !anchors.includes(item.nodeId)) ||
      (item.paragraph !== undefined && !!item.anchors?.length) ||
      anchors.some((id) => !members.has(id))
    )
      throw scopeChanged();
    const structure =
      !item.readOnly && field === 'body' && item.scopeKind && anchors.length
        ? anchors.map((nodeId) => {
            const n = members.get(nodeId)!;
            return {
              nodeId,
              title: n.title,
              note: n.note ?? '',
              children: JSON.stringify(n.children.map((c) => c.id)),
            };
          })
        : undefined;
    return {
      nodeId: item.nodeId,
      scopeKind: kind,
      field,
      readOnly: !!item.readOnly,
      anchors,
      ...(structure && { structure }),
      members: selected.map((n) => ({
        nodeId: n.id,
        ...(item.paragraph !== undefined && { paragraph: item.paragraph }),
        original:
          item.paragraph !== undefined
            ? paragraphSelection(n.body, [item.paragraph])
            : field === 'children'
              ? JSON.stringify(n.children.map((c) => c.id))
              : (n[field] ?? ''),
      })),
    };
  }

  function stats(area: Coverage): Stats {
    let words = 0,
      folded = 0;
    for (const [id, ordinals] of area) {
      const row = index.get(id)!;
      const body = rows[row.start].body;
      words += countWords(
        ordinals
          ? naturalParagraphs(body)
              .filter((p) => ordinals.has(p.ordinal))
              .map((p) => p.text)
              .join('')
          : body,
      );
      if (row.hidden) folded++;
    }
    return { sections: area.size, words, folded };
  }
  const measurements = new WeakMap<ScopeItem, Stats>();
  function measure(item: ScopeItem): Stats {
    const cached = measurements.get(item);
    if (cached) return cached;
    const area: Coverage = new Map();
    for (const node of nodes(item)) addMember(area, node.id, item.paragraph);
    const size = stats(area);
    measurements.set(item, size);
    return size;
  }

  function resolve(items: ScopeItem[]) {
    const cards = normalize(items);
    const byNode = new Map<string, ScopeItem[]>();
    const editable = new Map<string, Set<number> | null>(),
      references = new Map<string, Set<number> | null>();
    const anchors = new Set<string>();
    let referenceCharacters = 0;
    for (const item of cards) {
      const members = nodes(item);
      if (item.readOnly && !item.reviewBatch)
        referenceCharacters += Math.max(0, members.length - 1);
      for (const node of members) {
        const owners = byNode.get(node.id) ?? [];
        owners.push(item);
        byNode.set(node.id, owners);
        if (item.reviewBatch) continue;
        if (item.readOnly)
          referenceCharacters += item.paragraph
            ? (naturalParagraphs(node.body)[item.paragraph - 1]?.text.length ?? 0)
            : node.body.length;
        const area = item.readOnly ? references : editable;
        addMember(area, node.id, item.paragraph);
      }
      if (!item.readOnly && !item.reviewBatch && !item.paragraph)
        for (const id of item.anchors ?? [item.nodeId]) anchors.add(id);
    }
    const writable = stats(editable),
      readOnly = stats(references);
    const conflict = cards.some(
      (r) =>
        r.readOnly &&
        !r.reviewBatch &&
        containsReference(
          editable,
          nodes(r).map((n) => ({ nodeId: n.id, paragraph: r.paragraph })),
        ),
    );
    return {
      cards,
      byNode,
      writable,
      readOnly,
      referenceTruncated: referenceCharacters > referenceCharacterLimit,
      conflict,
      ids: cards.some((i) => i.paragraph || i.reviewBatch)
        ? []
        : rows.filter((n) => anchors.has(n.id)).map((n) => n.id),
      bodyIds: rows.filter((n) => editable.has(n.id)).map((n) => n.id),
      guard: scopeGuard(
        writable,
        cards.some((i) => !i.readOnly && i.scopeKind === 'document'),
      ),
    };
  }
  function verify(saved: FrozenScope) {
    const current = freeze(
      {
        nodeId: saved.nodeId,
        scopeKind: saved.scopeKind,
        paragraph: saved.members[0]?.paragraph,
        anchors: saved.anchors,
        readOnly: saved.readOnly || undefined,
      },
      saved.field,
    );
    if (
      JSON.stringify(current.members) !== JSON.stringify(saved.members) ||
      JSON.stringify(current.structure) !== JSON.stringify(saved.structure)
    )
      throw scopeChanged();
  }
  function sectionCount(id: string) {
    const row = index.get(id);
    return row ? row.end - row.start : 0;
  }
  return { pick, nodes, covers, normalize, resolve, measure, sectionCount, freeze, verify };
}

export function checkScopeConflicts(cards: FrozenScope[]) {
  const writable: Coverage = new Map();
  for (const card of cards)
    if (!card.readOnly)
      for (const member of card.members) addMember(writable, member.nodeId, member.paragraph);
  if (cards.some((card) => card.readOnly && containsReference(writable, card.members)))
    throw new MindError('SCOPE_VIOLATION', scopeConflict);
}

/** Restrict a saved body card to one explicitly requested structure field. */
export function forPanelAction(card: FrozenScope, mode: Scope['mode']): FrozenScope {
  const field = fieldForMode(mode);
  if (card.readOnly || card.field === field) return card;
  if (field === 'body' || !card.structure?.length) throw scopeChanged();
  return {
    ...card,
    field,
    members: card.structure.map((n) => ({ nodeId: n.nodeId, original: n[field] })),
  };
}

/** Both sending surfaces derive field and paragraph permissions from signed members only. */
export function authorizeScopes(cards: FrozenScope[], mode: Scope['mode']) {
  checkScopeConflicts(cards);
  const writable = cards.filter((c) => !c.readOnly);
  const ids = new Set<string>(),
    whole = new Set<string>(),
    parts = new Map<string, ParagraphGrant>();
  for (const c of writable) {
    if (c.field !== fieldForMode(mode)) throw scopeChanged();
    for (const m of c.members) {
      ids.add(m.nodeId);
      if (m.paragraph === undefined) whole.add(m.nodeId);
      else
        parts.set(JSON.stringify([m.nodeId, m.paragraph]), {
          nodeId: m.nodeId,
          ordinal: m.paragraph,
          original: m.original,
        });
    }
  }
  return {
    ids: [...ids],
    paragraphs: [...parts.values()]
      .filter((p) => !whole.has(p.nodeId))
      .sort((a, b) => a.ordinal - b.ordinal),
  };
}
