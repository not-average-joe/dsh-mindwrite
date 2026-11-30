import { profileFor } from '../document-profile.ts';
import { pendingSummary } from '../continuation.ts';
import { readableError } from './errors.ts';
import type { Session } from '@deepseek-ai/dsh-session';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { z } from 'zod';
import {
  MindError,
  maxNodeDepth,
  operationSchema,
  flatten,
  find,
  type MindNode,
} from '../model.ts';
import { replaceParagraphs } from '../paragraphs.ts';
import type { Files } from './files.ts';
import { taskContext } from './scope-lock.ts';
import { SUGGESTION_REPLY_HINT, WRITING_FIELDS, writingGuidanceFor } from './prompt.ts';
import { ProgressiveGeneration } from '../progressive.ts';
import { readingContext } from './reading-context.ts';

export const versionFields = {
  revision: z.number().int().nonnegative(),
  token: z.string().length(64),
};
const readSchema = z.object({ path: z.string().optional() }).strict();
const paragraphUpdate = z
  .object({
    type: z.literal('update'),
    id: z.string(),
    paragraphBodies: z
      .array(
        z
          .string()
          .min(1)
          .max(200000)
          .regex(/^[^\r\n]+$/u),
      )
      .min(1)
      .max(3000),
  })
  .strict();
const writeSchema = readSchema.extend({
  ...versionFields,
  operations: z
    .array(z.union([operationSchema, paragraphUpdate]))
    .max(1000)
    .default([]),
  unchangedIds: z.array(z.string()).max(3000).optional(),
  intent: z.enum(['split', 'merge']).optional(),
});
// The schema can describe nested children for explicit article/unlimited grants.
const nodeRef = { $ref: '#/$defs/node' };
const nodeDefinitions = {
  node: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      body: { type: 'string' },
      note: { type: 'string' },
      children: { type: 'array', items: nodeRef },
    },
    required: ['title'],
    additionalProperties: false,
  },
};

function sessionOf(exec: ToolRunContext) {
  if (!exec.agent) throw new MindError('SESSION', '工具需要当前会话');
  return exec.agent.id;
}
const output: ToolDefinition['output'] = {
  schema: {},
  render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }],
};

/** Preserve the tool's selection tree, including paragraph-level field clipping. */
function readableTree(selected: NonNullable<ReturnType<typeof taskContext>>['selected']) {
  const byPath = new Map<string, MindNode>();
  for (const row of selected) {
    byPath.set(row.path, {
      id: row.id,
      title: row.title,
      body: row.body,
      note: row.note,
      collapsed: false,
      children: [],
    });
  }
  const root = byPath.get('0') ?? {
    id: '',
    title: '',
    body: '',
    collapsed: false,
    children: [] as MindNode[],
  };
  for (const [path, node] of byPath) {
    if (node === root) continue;
    const parent = byPath.get(path.slice(0, path.lastIndexOf('/'))) ?? root;
    parent.children.push(node);
  }
  return root;
}

export function registerTools(
  ctx: Context,
  files: Files,
  access: {
    isReadOnly: (s: Session) => Promise<boolean>;
    isReferenceQuestion: (s: Session) => Promise<boolean>;
  },
) {
  const { store, keyOf } = files;
  const generation = new ProgressiveGeneration();
  const tools: ToolDefinition[] = [
    {
      name: 'mindwrite_read',
      description:
        '读取本轮选区、写入范围和乐观锁。readingContext 只供参考，通常提供正文全文，长稿提供全文提纲与相邻章节。作者点选的参考另列。无卡时仅提供本会话当前文稿的待审摘要。',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
      async execute(args, exec) {
        const a = readSchema.parse(args);
        const sessionId = sessionOf(exec);
        const scope = store.scopes.get(sessionId);
        const path = scope?.documentPath ?? (await files.currentPath(sessionId));
        if (!path || (!scope && a.path && a.path !== path)) return { files: [], current: null };
        const { key } = await keyOf(sessionId, path);
        const s = scope?.revisions
          ? await store.serial(key, async () => {
              const current = await store.read(key);
              await store.prepareScope(scope, current, scope.revisions, true);
              return current;
            })
          : await store.read(key);
        const readOnly = await access.isReadOnly(exec.agent!.session);
        const referenceQuestion = await access.isReferenceQuestion(exec.agent!.session);
        const summaries =
          !scope && !referenceQuestion ? await store.suggestions(key, sessionId, s) : [];
        const locked =
          scope &&
          !readOnly &&
          !scope.cancelled &&
          !scope.breached &&
          key === scope.key &&
          store.lockedSnapshot(scope);
        const active = locked ? scope : undefined;
        const doc = locked ? locked.document : s.document;
        const profile = profileFor(doc);
        const task = taskContext(
          active,
          doc.root,
          doc.sourceRoot,
          writingGuidanceFor(profile.type),
        );
        const selected = task?.selected ?? [];
        const rows = active || summaries.length ? flatten(doc.root) : [];
        const rangeParents = new Set(task?.structureIds);
        for (const { node, depth } of rows) {
          if (node.kind === 'preamble' || depth >= maxNodeDepth) rangeParents.delete(node.id);
        }
        const depth = generation.expansion(sessionId, doc.expansionDefault, active);
        const legacyParents = active
          ? (generation.permit(sessionId, key, doc.root, active, depth)?.parentIds ?? []).filter(
              (id) => !rangeParents.has(id),
            )
          : [];
        const legacyDepth = depth === 'one' ? 1 : depth;
        const pending = summaries.flatMap((batch) => batch.entries);
        const locations = new Map(rows.map((row) => [row.node.id, row.path]));
        return {
          path,
          id: doc.id,
          revision: locked ? locked.revision : s.revision,
          token: active?.revisionToken ?? (locked ? locked.token : s.token),
          ...(doc.documentType !== undefined && { documentType: doc.documentType }),
          ...(doc.numberingScheme !== undefined && { numberingScheme: doc.numberingScheme }),
          ...(active && {
            readingContext: readingContext(
              rows,
              active.ids,
              profile,
              exec.agent!.session.requestContext?.()?.contextWindow,
            ),
          }),
          root: readableTree(selected),
          outline: selected.map(({ id, title, path, body, note }) => ({
            id,
            title,
            path,
            depth: path.split('/').length - 1,
            bodySummary: body.slice(0, 160),
            note,
          })),
          ...(readOnly && {
            access:
              '本轮普通对话只读。若要更新待审稿，请提示作者点一下全文里的待审稿（或抽屉里的“继续改”），再告诉我怎么改。',
          }),
          // A general follow-up can refer to recent review differences. Never supply other
          // manuscript passages, historical source text, import warnings or uncapped headings.
          pendingSuggestionCount: pending.length,
          pendingSuggestions: pending.slice(-8).map((entry) => ({
            ...pendingSummary(entry),
            title: entry.title.slice(0, 100),
            location: locations.get(entry.id) ?? '',
          })),
          activeTask: task,
          expansion: {
            confirmationRequired: false,
            allowedParentIds: [...rangeParents, ...legacyParents],
            maximumNewLevels: rangeParents.size ? 'unlimited' : legacyDepth,
            ...(rangeParents.size && legacyParents.length
              ? { legacy: { parentIds: legacyParents, maximumNewLevels: legacyDepth } }
              : {}),
          },
        };
      },
      output,
    },
    {
      name: 'mindwrite_create',
      description:
        '新建导图由作者从右栏发起。普通对话和选区任务都不能用此工具建稿。' + WRITING_FIELDS,
      parameters: {
        $defs: nodeDefinitions,
        type: 'object',
        properties: {
          title: { type: 'string' },
          filename: { type: 'string' },
          children: { type: 'array', items: nodeRef },
        },
        required: ['title'],
      },
      async execute() {
        throw new MindError('SELECTION', '请从右栏新建文稿或搭建结构。');
      },
      output,
    },
    {
      name: 'mindwrite_write',
      description: [
        '所有改动先进待审。无卡普通对话只读。先 read 取得 revision/token。update(id,title/body/note)、',
        'add(parentId,nodes,index)、move(id,parentId,index)、delete(id)、merge(ids,targetId)。',
        '段落卡可用 update(id,paragraphBodies) 仅交所选段文字，由宿主保留其他段。',
        '通顺的条目在 unchangedIds 报告无需修改，只把真实差异送审。',
        'index 为移除移动项后的零基位置。有 structureIds 时以该范围为准。一次拆分或合并的相关操作须在一次调用里提交，intent 分别为 split、merge；拆分时正文分入下级并清空原正文或留一句概括。其他授权依 activeTask.allowed。',
        WRITING_FIELDS +
          '越界整批拒绝。选区任务按返回状态作答，staged 后只用两到四句话合并说明改动、依据和待补事实。指出依据的位置，不复述修改前后的正文。',
      ].join(''),
      parameters: {
        $defs: nodeDefinitions,
        type: 'object',
        properties: {
          path: { type: 'string' },
          revision: { type: 'integer' },
          token: { type: 'string' },
          unchangedIds: { type: 'array', items: { type: 'string' } },
          intent: { type: 'string', enum: ['split', 'merge'] },
          operations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['update', 'add', 'move', 'delete', 'merge'] },
                id: { type: 'string' },
                ids: { type: 'array', items: { type: 'string' } },
                targetId: { type: 'string' },
                parentId: { type: 'string' },
                title: { type: 'string' },
                body: { type: 'string' },
                paragraphBodies: { type: 'array', items: { type: 'string' } },
                note: { type: 'string' },
                index: { type: 'integer' },
                nodes: { type: 'array', items: nodeRef },
              },
              required: ['type'],
            },
          },
        },
        required: ['revision', 'token'],
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        const a = writeSchema.parse(args);
        const sessionId = sessionOf(exec);
        const scope = store.scopes.get(sessionId);
        const { key } = await keyOf(sessionId, a.path);
        if (scope) {
          try {
            const operations = a.operations.map((op) => {
              if (!('paragraphBodies' in op)) return op;
              const frozen = store.lockedSnapshot(scope);
              const ordinals = scope.paragraphs
                ?.filter((p) => p.nodeId === op.id)
                .map((p) => p.ordinal)
                .sort((a, b) => a - b);
              if (!frozen || !ordinals?.length || ordinals.length !== op.paragraphBodies.length)
                throw new MindError('SCOPE_VIOLATION', '只能提交本轮引用的自然段。');
              const body = replaceParagraphs(
                find(frozen.document.root, op.id).body,
                ordinals,
                op.paragraphBodies.join('\n'),
              );
              return operationSchema.parse({ type: 'update', id: op.id, body });
            });
            const result = await store.submitSuggestions(key, a, sessionId, operations, {
              scope,
              signal: exec.signal,
              unchangedIds: a.unchangedIds,
              intent: a.intent,
            });
            return result.missing.length
              ? {
                  ...result,
                  status: 'incomplete',
                  replyInstruction: result.suggested.length
                    ? '已收到部分改动，尚未暂存。只补交 missing 中的选中项。若就此结束，只说明已提交的范围和缺项。'
                    : '请核对 missing 中的条目，改动放入 operations，通顺的条目放入 unchangedIds。',
                }
              : {
                  ...result,
                  status: result.suggested.length ? 'staged' : 'unchanged',
                  replyInstruction: result.suggested.length
                    ? SUGGESTION_REPLY_HINT
                    : '告诉作者已核对，无需修改。',
                };
          } catch (error) {
            if (store.publicationStatus(sessionId) === 'failed')
              throw new MindError(
                'STAGING',
                `建议暂存失败。修复后可在面板重试暂存，也可以取消本批。\n${readableError(error).message}`,
              );
            throw error;
          }
        }
        throw new MindError('REFERENCE_ONLY', '本轮对话只读，请先点选要改的待审稿。');
      },
      output,
    },
  ];
  tools.forEach((tool) => {
    const execute = tool.execute;
    ctx.effect(() =>
      ctx.tools.register({
        ...tool,
        execute: (args, exec) => {
          if (!exec.agent) throw new MindError('SESSION', '工具需要当前会话');
          return files.withSession(exec.agent.session, async () => {
            try {
              if (tool.name !== 'mindwrite_read' && (await access.isReadOnly(exec.agent!.session)))
                throw new MindError(
                  'REFERENCE_ONLY',
                  '本轮仅作参考，不能写入文稿。点一下全文里的这段待审稿（或抽屉里的“继续改”），再告诉我怎么改。',
                );
              return await execute(args, exec);
            } catch (error) {
              const readable = readableError(error);
              throw new MindError(readable.code, readable.message);
            }
          });
        },
      }),
    );
  });
}
