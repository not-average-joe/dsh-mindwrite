const FILE_DRAG_TOKEN_TYPE = 'application/x-dsh-file-drag';

const ALLOWED_PREVIEW_MIMES = new Set([
  '',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/markdown',
  'text/x-markdown',
  'text/plain',
  'application/octet-stream',
]);

export function isSupportedManuscriptName(name: string): boolean {
  return /\.(?:docx|md)$/iu.test(name.trim());
}

type MaybeEntryItem = DataTransferItem & {
  webkitGetAsEntry?: () => { isDirectory?: boolean } | null;
};

function directorySet(dataTransfer: DataTransfer, files: readonly File[]): ReadonlySet<File> {
  const directories = new Set<File>();
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  let fileIndex = 0;
  for (const raw of items) {
    const item = raw as MaybeEntryItem;
    if (item.kind !== 'file') continue;
    const file = files[fileIndex++];
    if (typeof item.webkitGetAsEntry !== 'function') continue;
    if (item.webkitGetAsEntry()?.isDirectory !== true) continue;
    if (file !== undefined) directories.add(file);
  }
  return directories;
}

export function canPreviewManuscriptDrag(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  const types = Array.from(dataTransfer.types ?? []);
  if (!types.includes('Files') || types.includes(FILE_DRAG_TOKEN_TYPE)) return false;
  const files = dataTransfer.files ? Array.from(dataTransfer.files) : [];
  if (files.length > 0) {
    const directories = directorySet(dataTransfer, files);
    return files.some((file) => !directories.has(file) && isSupportedManuscriptName(file.name));
  }
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  if (items.length > 0) {
    const fileItems = items.filter((item) => item.kind === 'file') as MaybeEntryItem[];
    if (!fileItems.length) return false;
    const nonDirectories = fileItems.filter(
      (item) => item.webkitGetAsEntry?.()?.isDirectory !== true,
    );
    if (!nonDirectories.length) return false;
    return nonDirectories.some((item) =>
      ALLOWED_PREVIEW_MIMES.has((item.type ?? '').toLowerCase().trim()),
    );
  }
  return true;
}

export function extractDroppedManuscripts(dataTransfer: DataTransfer | null | undefined): {
  accepted: File[];
  totalNonDirectory: number;
} {
  if (!dataTransfer) return { accepted: [], totalNonDirectory: 0 };
  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes(FILE_DRAG_TOKEN_TYPE)) return { accepted: [], totalNonDirectory: 0 };
  const files = dataTransfer.files ? Array.from(dataTransfer.files) : [];
  if (!files.length) return { accepted: [], totalNonDirectory: 0 };
  const directories = directorySet(dataTransfer, files);
  const nonDirectory = files.filter((file) => !directories.has(file));
  const accepted = nonDirectory.filter((file) => isSupportedManuscriptName(file.name));
  return { accepted, totalNonDirectory: nonDirectory.length };
}

export function resetHostDropMask(targetWindow: Window | undefined = globalThis.window): void {
  if (
    !targetWindow ||
    typeof targetWindow.dispatchEvent !== 'function' ||
    typeof Event === 'undefined'
  )
    return;
  targetWindow.dispatchEvent(new Event('dragend'));
}
