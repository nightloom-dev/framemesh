import { useEffect, useState } from 'react';
import { CheckIcon, CopyIcon } from './icons.tsx';

/** Кнопка-значок «скопировать»: две секунды показывает галочку. Без Clipboard API (http, старый браузер) не рисуется. */
export function CopyButton({ value, label, testid }: { value: string; label: string; testid?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  if (typeof navigator === 'undefined' || !navigator.clipboard) return null;
  const text = copied ? 'Copied' : label;
  return (
    <button type="button" className="icon-button" data-testid={testid} aria-label={text} title={text} onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}
