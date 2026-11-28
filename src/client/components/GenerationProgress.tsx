import React, { useEffect, useState } from 'react';
import type { CopyKey } from '../../locales.ts';

/** The lock owns the start time, so switching views retains the elapsed time. Only this
 * small status updates while the model is thinking. CSS owns the frames between ticks. */
export function GenerationProgress({
  started,
  t,
}: {
  started: number | null;
  t: (key: CopyKey) => string;
}) {
  const elapsed = () => (started ? Math.max(0, Math.floor((Date.now() - started) / 1000)) : 0);
  const [seconds, setSeconds] = useState(elapsed);
  useEffect(() => {
    setSeconds(elapsed());
    if (!started) return;
    const timer = setInterval(() => setSeconds(elapsed()), 1000);
    return () => clearInterval(timer);
  }, [started]);
  return (
    <span role="timer" aria-live="off">
      {t('elapsedSeconds').replace('{n}', String(seconds))}
    </span>
  );
}
