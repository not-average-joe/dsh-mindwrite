import { cleanFilename } from '../filenames.ts';
import type { Snapshot } from './types.ts';

export type ManuscriptFormat = 'docx' | 'pdf' | 'md' | 'text';
export type ExportCard = ManuscriptFormat | 'revisions';
export type ExportFallback = {
  nodeId: string;
  paragraph?: number;
  reason: string;
  kind?: 'structure' | 'text';
};
export type ExportSourceChoice = 'realign' | 'baseline';
export type ExportSourcePrompt =
  | { sourceRequired: true }
  | {
      sourceChanged: true;
      sourceDigest: string;
      sourceMissing?: boolean;
      sourceUnavailable?: boolean;
    };
export interface DownloadedFile {
  filename: string;
  mime: string;
  base64: string;
  fallbacks?: ExportFallback[];
  missingFonts?: string[];
}

export function originalWordName(s: Snapshot | null) {
  const name = s?.sourceFile?.path.split(/[/\\]/u).at(-1);
  return s?.originalNumbering && name && /\.docx$/iu.test(name)
    ? name.replace(/\.docx$/iu, '')
    : undefined;
}
export function defaultExportFilename(s: Snapshot | null, format: ExportCard, language: string) {
  const original = originalWordName(s);
  const title = s?.root.title ?? '';
  if (format === 'revisions')
    return cleanFilename(title + (language.startsWith('zh') ? '-修订对照表' : '-comparison'));
  if (original && (format === 'docx' || format === 'pdf'))
    return cleanFilename(original + (language.startsWith('zh') ? '-修改' : '-edited'));
  return cleanFilename(title);
}

export function fileBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function downloadFile(result: DownloadedFile) {
  const bytes = Uint8Array.from(atob(result.base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = result.filename.split(/[/\\]/u).at(-1)!;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
