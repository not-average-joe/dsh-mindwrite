import React from 'react';
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives';
import { styleTokens } from '../../style-tokens.ts';

export function MindwriteIcon({ size = styleTokens.icon.size, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={styleTokens.icon.stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.9 5.6h1.6q1.1 0 1.1 1.1v2.6q0 1.1-1.1 1.1H2.9q-1.1 0-1.1-1.1V6.7q0-1.1 1.1-1.1ZM5.6 8h4.1M7.8 4.1v7.8m0-7.8h1.9m-1.9 7.8h1.9" />
      <path d="M10.6 2.6h2.7q.9 0 .9.9v1.2q0 .9-.9.9h-2.7q-.9 0-.9-.9V3.5q0-.9.9-.9Zm0 3.9h2.7q.9 0 .9.9v1.2q0 .9-.9.9h-2.7q-.9 0-.9-.9V7.4q0-.9.9-.9Zm0 3.9h2.7q.9 0 .9.9v1.2q0 .9-.9.9h-2.7q-.9 0-.9-.9v-1.2q0-.9.9-.9Z" />
    </svg>
  );
}
