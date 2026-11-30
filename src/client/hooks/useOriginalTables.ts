import { useEffect, useMemo, useState } from 'react';
import type { MindNode } from '../../model.ts';
import { documentKey, type Request, type Snapshot } from '../types.ts';

export function useOriginalTables(
  snapshot: Snapshot | null,
  nodes: { node: MindNode }[],
  request: Request,
  sessionId: string,
) {
  const tables = snapshot?.originalNumbering && snapshot.importReport?.tables;
  const owner = tables?.length ? documentKey(snapshot) : '';
  const [source, setSource] = useState<{
    owner: string;
    rows: { nodeId: string; text: string }[];
  }>();
  const path = snapshot?.path;
  const id = snapshot?.id;
  useEffect(() => {
    if (!owner) return;
    let alive = true;
    void request<{ id: string; rows: { nodeId: string; text: string }[] }>('original-tables', {
      sessionId,
      path,
    })
      .then((saved) => {
        if (alive && saved?.id === id) setSource({ owner, rows: saved.rows });
      })
      .catch(() => {
        // Earlier imports and missing sidecars still have a section-level import report.
      });
    return () => {
      alive = false;
    };
  }, [owner, path, id, sessionId, request]);
  return useMemo(() => {
    const index = new Map<string, Set<string>>();
    if (owner) {
      for (const t of tables ?? [])
        if (t.method === 'column-values') index.set(t.nodeId, new Set());
      if (source?.owner === owner)
        for (const { nodeId, text } of source.rows) {
          const lines = index.get(nodeId) ?? new Set<string>();
          for (const line of text.split(/\r\n|\n|\r/u)) if (line.trim()) lines.add(line);
          index.set(nodeId, lines);
        }
      for (const { node } of nodes) {
        if (!node.sourceIds) continue;
        const inherited = node.sourceIds.filter((id) => index.has(id));
        if (inherited.length)
          index.set(node.id, new Set(inherited.flatMap((id) => [...index.get(id)!])));
      }
    }
    return (node: MindNode | string, text?: string) => {
      const lines = index.get(typeof node === 'string' ? node : node.id);
      return !!lines && (text === undefined || lines.has(text));
    };
  }, [nodes, owner, source, tables]);
}
