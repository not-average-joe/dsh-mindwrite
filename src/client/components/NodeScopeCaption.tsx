import React from 'react';
import type { scopeNodeCaption } from '../scope-presentation.ts';

export function NodeScopeCaption({ parts }: { parts: ReturnType<typeof scopeNodeCaption> }) {
  return (
    <>
      {parts.map(({ kind, text }) => (
        <span key={kind + text} data-scope-caption={kind}>
          {text}
        </span>
      ))}
    </>
  );
}
