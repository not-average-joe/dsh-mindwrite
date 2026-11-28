import { useCallback, useSyncExternalStore } from 'react';
import type { EditorStyle } from '../style-tokens.ts';

export const editorStyleKey = 'mindwrite:ui-style:v1';
export const defaultEditorStyle: EditorStyle = 'soft';

export function parseEditorStyle(raw: unknown): EditorStyle {
  return raw === 'typeset' ? 'typeset' : 'soft';
}

type StorageReader = { getItem(key: string): string | null };
type StorageWriter = { setItem(key: string, value: string): void };

let pendingStyle: EditorStyle | undefined;
const listeners = new Set<() => void>();
let listeningWindow: Window | undefined;

function notify() {
  for (const listener of listeners) listener();
}

export function resetEditorStyleFallback() {
  pendingStyle = undefined;
}

export function readEditorStyle(storage?: StorageReader): EditorStyle {
  if (!storage && pendingStyle !== undefined) return pendingStyle;
  try {
    const store = storage ?? globalThis.localStorage;
    return parseEditorStyle(store?.getItem(editorStyleKey));
  } catch {
    return storage ? defaultEditorStyle : (pendingStyle ?? defaultEditorStyle);
  }
}

export function writeEditorStyle(style: EditorStyle, storage?: StorageWriter): boolean {
  const next = parseEditorStyle(style);
  try {
    const store = storage ?? globalThis.localStorage;
    store.setItem(editorStyleKey, next);
    if (!storage) {
      pendingStyle = undefined;
      notify();
    }
    return true;
  } catch {
    if (!storage) {
      pendingStyle = next;
      notify();
    }
    return false;
  }
}

function isOwnStorageArea(area: Storage | null | undefined): boolean {
  if (area == null) return true;
  try {
    return area === globalThis.localStorage;
  } catch {
    return false;
  }
}

function onStorage(event: StorageEvent) {
  if (!isOwnStorageArea(event.storageArea)) return;
  if (event.key !== null && event.key !== editorStyleKey) return;
  pendingStyle = undefined;
  notify();
}

function subscribe(listener: () => void) {
  if (
    !listeners.size &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    listeningWindow = window;
    listeningWindow.addEventListener('storage', onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && listeningWindow) {
      listeningWindow.removeEventListener('storage', onStorage);
      listeningWindow = undefined;
    }
  };
}

export function useEditorStyle(): [EditorStyle, (style: EditorStyle) => void] {
  const style = useSyncExternalStore(
    subscribe,
    () => readEditorStyle(),
    () => defaultEditorStyle,
  );
  const setStyle = useCallback((next: EditorStyle) => {
    writeEditorStyle(next);
  }, []);
  return [style, setStyle];
}
