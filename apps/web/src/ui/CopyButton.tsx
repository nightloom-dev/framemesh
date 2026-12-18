import { useEffect, useState } from 'react';
import { CheckIcon, CopyIcon } from './icons.tsx';

/** Copy icon button: shows a check mark for two seconds and announces "Copied". Not rendered without the Clipboard API (http, old browser). */
export function CopyButton({ value, label, testid }: { value: string; label: string; testid?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  if (typeof navigator === 'undefined' || !navigator.clipboard) return null;
  return (
    <>
      <button type="button" className="quiet icon-button" data-testid={testid} aria-label={label} title={copied ? 'Copied' : label} onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}>
        {copied ? <CheckIcon /> : <CopyIcon />}
      </button>
      {/* live region: the screen reader announces "Copied"; it cannot see the icon change */}
      <span className="sr-only" role="status">{copied ? 'Copied' : ''}</span>
    </>
  );
}
