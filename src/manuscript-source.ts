/** Formats offered by explicit DSH file actions. Legacy manuscript aliases remain in the editor. */
export function manuscriptSource(path: string) {
  if (/\.导图\.json$/iu.test(path)) return 'document';
  if (/\.docx$/i.test(path)) return 'word';
  if (/\.md$/i.test(path)) return 'markdown';
}
