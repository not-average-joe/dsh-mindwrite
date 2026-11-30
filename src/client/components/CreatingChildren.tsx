import React from 'react';
import { creatingChildren } from '../structure-copy.ts';

export function CreatingChildren({ language }: { language: string }) {
  return (
    <div role="status" className="mw-creating-children">
      <span>{creatingChildren(language)}</span>
      <i aria-hidden="true" />
      <i aria-hidden="true" />
    </div>
  );
}
