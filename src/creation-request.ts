/** Waiting UI only. Write permission and the operation that actually arrives are checked by the host. */
export function creationParent(
  mode: string,
  instruction: string | undefined,
  parentIds: readonly string[],
) {
  if (!parentIds.length) return;
  if (mode === 'expand') return parentIds[0];
  if (mode !== 'polish' || !instruction) return;
  const childRequest =
    /(?:拆[分成开为]|分[拆成解]|细分|扩写|展开|新增|添加|创建|生成|做成|划分|补充|增加|加)[^。！？\n]{0,28}(?:下级|子节点|子项|子目|子章|节点|小节|章节|分节|条目|部分|[一二三四五六七八九十百0-9]+[项节章])|\b(?:add|create|split|divide|expand)\b[^.!?\n]{0,52}\b(?:child(?:ren)?|subsections?|nodes?|subheadings?|sections?)\b/iu;
  const negated =
    /(?:不(?:要|必|用|允许|可(?:以)?|能)?|无需|禁止|别|do not|don['’]t|without)\s*(?:再|新)?(?:拆|分|扩|展|增|添|创|生|做|划|补|加|add|creat|split|divid|expand)/iu;
  const clauses = instruction.split(/[，。！？；,;.!?\n]/u);
  if (clauses.some((clause) => childRequest.test(clause) && !negated.test(clause)))
    return parentIds[0];
}
