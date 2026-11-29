import React from 'react';

/** Keep the translated verb and closing quote visible when a manuscript title is long. */
export function NamedResult({ template, name }: { template: string; name: string }) {
  const [prefix, open, close, suffix] = template.split(/(『?)\{name\}(』?)/);
  return (
    <span className="mw-notice-named">
      <span>
        {prefix}
        {open && <i>{open}</i>}
      </span>
      <span className="mw-notice-title" title={name}>
        {name}
      </span>
      <span>
        {close && <i>{close}</i>}
        {suffix}
      </span>
    </span>
  );
}
