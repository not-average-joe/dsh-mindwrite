import type { flatten } from '../model.ts';
import type { TitleNumbering } from '../document-profile.ts';
import { numberedTitles } from '../numbering.ts';

/** Current manuscript text for reference. Write grants and explicit reference cards travel separately. */
export function readingContext(
  rows: ReturnType<typeof flatten>,
  selectedIds: readonly string[],
  numbering: TitleNumbering,
  modelWindow = 32768,
) {
  // Allow about one Chinese character per token and keep three quarters of the window
  // for the conversation, tools, selection and response. Cap extra reading even on large routes.
  const budget = Math.min(16000, Math.floor(modelWindow / 4));
  const titles = numberedTitles(rows[0].node, numbering);
  const outline = rows
    .map(({ node, path }) => path + ' ' + (titles.get(node.id)?.heading ?? node.title))
    .join('\n');
  const bodies = rows.filter(({ node }) => node.body);
  const headerLength = JSON.stringify(outline).length;
  const bodySize = ({ node, path }: (typeof rows)[number]) =>
    path.length + 4 + JSON.stringify(node.body).length;
  let size = headerLength;
  for (const row of bodies) {
    if (size > budget) break;
    size += bodySize(row);
  }
  if (size <= budget) {
    return {
      mode: 'full' as const,
      outline,
      passages: Object.fromEntries(bodies.map(({ path, node }) => [path, node.body])),
    };
  }

  const selected = new Set(selectedIds);
  const chapters = new Set<number>();
  const chapterOf = (path: string) => Number(path.split('/')[1] ?? 0);
  for (const { path, node } of rows) {
    if (!selected.has(node.id)) continue;
    const chapter = chapterOf(path);
    for (const n of [chapter - 1, chapter, chapter + 1]) chapters.add(n);
  }
  const neighbors = bodies.filter(({ path }) => chapters.has(chapterOf(path)));
  // Keep every heading. Reserve room for neighboring prose even if headings alone exceed
  // the normal reading allowance. Short sections release their unused space to later ones.
  let remaining = Math.max(
    Math.floor(budget / 4),
    budget - headerLength - neighbors.reduce((n, r) => n + r.path.length + 6, 0),
  );
  const passages: Record<string, string> = {};
  const excerptPaths: string[] = [];
  neighbors.sort((a, b) => a.node.body.length - b.node.body.length);
  for (const [index, { path, node }] of neighbors.entries()) {
    const allowance = Math.floor(remaining / (neighbors.length - index));
    const body = node.body.slice(0, allowance).replace(/[\uD800-\uDBFF]$/u, '');
    if (body) passages[path] = body;
    if (body.length < node.body.length) excerptPaths.push(path);
    remaining -= body.length;
  }
  return { mode: 'outline-and-neighbors' as const, outline, passages, excerptPaths };
}
