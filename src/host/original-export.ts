import { buildOriginalWordMap, writeOriginalWord, type OriginalWordMap } from '../original-word.ts';
import { DOCX_LIMITS } from '../docx-safety.ts';
import { flatten, MindError, type MindDocument } from '../model.ts';
import { importDocxDetailed } from '../office.ts';
import type { ImportResult } from '../import.ts';
import { token } from '../store.ts';
import type { Context } from '@deepseek-ai/cordis';
import type { Files } from './files.ts';

export async function freezeWord(
  files: Files,
  session: string,
  bytes: Buffer,
  imported: ImportResult,
) {
  const map = Buffer.from(JSON.stringify(await buildOriginalWordMap(bytes, imported)));
  await files.originalAsset(session, token(bytes), 'docx', bytes);
  const digest = token(map);
  await files.originalAsset(session, digest, 'json', map);
  return digest;
}

/** Project only table text into the editor. The immutable map stays in the workspace. */
export async function originalTableRows(files: Files, session: string, document: MindDocument) {
  const digest = document.originalMapDigest;
  if (!document.originalNumbering || !digest || !document.importReport?.tableCount) return [];
  const bytes = await files.originalAsset(session, digest, 'json');
  if (!bytes) return [];
  const map: OriginalWordMap = JSON.parse(bytes.toString('utf8'));
  return map.rows.flatMap((row) =>
    row.text && row.block !== undefined && map.blocks[row.block]?.tag === 'tbl'
      ? [{ nodeId: row.nodeId, text: row.text }]
      : [],
  );
}

// Earlier imports recorded the byte digest and the original node tree, before sidecars existed.
// Reparse only identical bytes and restore the archived identities before building a map.
async function recoverImport(bytes: Buffer, document: MindDocument) {
  const original = document.sourceRoot;
  if (!original) throw new MindError('ORIGINAL_MAP', '文稿缺少导入时的节点树，请重新导入 Word。');
  const title = document
    .sourceFile!.path.split(/[\\/]/u)
    .at(-1)!
    .replace(/\.docx$/iu, '');
  const parsed = await importDocxDetailed(bytes, title, 'original');
  const saved = flatten(original);
  const fresh = flatten(parsed.root);
  const ids = new Map<string, string>();
  if (saved.length !== fresh.length)
    throw new MindError('ORIGINAL_MAP', '无法与导入时的节点一一对齐，请重新导入 Word。');
  fresh.forEach(({ node, depth }, index) => {
    const prior = saved[index];
    if (depth !== prior.depth || node.title !== prior.node.title || node.body !== prior.node.body)
      throw new MindError('ORIGINAL_MAP', '原稿与导入时的节点内容不一致，请重新导入 Word。');
    ids.set(node.id, prior.node.id);
  });
  parsed.root = original;
  for (const row of parsed.paragraphs) row.nodeId = ids.get(row.nodeId)!;
  return parsed;
}

interface Choice {
  sourceContent?: string;
  sourceDigest?: string;
  sourceChoice?: 'baseline' | 'realign';
  trackChanges?: boolean;
}
export async function originalExport(
  ctx: Context,
  files: Files,
  session: string,
  document: MindDocument,
  choice: Choice,
  signal: AbortSignal,
) {
  const source = document.sourceFile!;
  const uploaded = choice.sourceContent ? Buffer.from(choice.sourceContent, 'base64') : undefined;
  if (uploaded && uploaded.length > DOCX_LIMITS.compressed)
    throw new MindError('IMPORT_LIMIT', '原稿超过 Word 文件大小限制。');
  async function currentSource(): Promise<{ bytes?: Buffer; digest: string }> {
    if (source.location === 'upload')
      return { bytes: uploaded, digest: uploaded ? token(uploaded) : 'missing' };
    try {
      const target = await files.resolveTarget(session, source.path);
      const meta = await ctx.fs.stat(target, signal);
      if (!meta) return { digest: 'missing' };
      if (meta.type !== 'file' || (meta.size ?? 0) > DOCX_LIMITS.compressed)
        return { digest: 'unavailable' };
      const bytes = Buffer.from(await ctx.fs.readBytes(target, signal, DOCX_LIMITS.compressed));
      return { bytes, digest: token(bytes) };
    } catch {
      signal.throwIfAborted();
      return { digest: 'unavailable' };
    }
  }
  const { bytes: current, digest: observedDigest } = await currentSource();
  let baseline: Buffer | undefined = await files.originalAsset(session, source.sha256, 'docx');
  if (!baseline) {
    baseline = [uploaded, current].find((bytes) => bytes && token(bytes) === source.sha256);
    if (!baseline) return { sourceRequired: true as const };
    await files.originalAsset(session, source.sha256, 'docx', baseline);
  }
  const changed = (current || source.location === 'workspace') && observedDigest !== source.sha256;
  const challenge = (digest: string) => ({
    sourceChanged: true as const,
    sourceDigest: digest,
    sourceMissing: digest === 'missing',
    ...(digest === 'unavailable' && { sourceUnavailable: true }),
  });
  if (
    (choice.sourceDigest !== undefined && choice.sourceDigest !== observedDigest) ||
    (changed &&
      (!choice.sourceChoice ||
        choice.sourceDigest !== observedDigest ||
        (!current && choice.sourceChoice === 'realign')))
  )
    return challenge(observedDigest);

  const savedMap =
    document.originalMapDigest &&
    (await files.originalAsset(session, document.originalMapDigest, 'json'));
  let map: OriginalWordMap;
  if (savedMap) map = JSON.parse(savedMap.toString('utf8'));
  else {
    const imported = await recoverImport(baseline, document);
    map = await buildOriginalWordMap(baseline, imported);
    if (document.originalMapDigest) {
      const bytes = Buffer.from(JSON.stringify(map));
      if (token(bytes) !== document.originalMapDigest)
        throw new MindError(
          'ORIGINAL_MAP',
          '无法还原导入时的映射，请从备份恢复 .mindwrite 文件夹。',
        );
      await files.originalAsset(session, document.originalMapDigest, 'json', bytes);
    }
  }
  const realign = Boolean(changed && choice.sourceChoice === 'realign');
  const output = await writeOriginalWord(realign ? current! : baseline, map, document, {
    tracked: choice.trackChanges,
    realign,
  });
  return {
    ...output,
    async recheck() {
      if (source.location !== 'workspace') return;
      const { digest } = await currentSource();
      if (digest !== observedDigest) return challenge(digest);
    },
  };
}
