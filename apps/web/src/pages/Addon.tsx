import { useEffect, useState } from 'react';
import { ADDON_LIMITS, addonSteps } from '../guide/guide.ts';
import './addon.css';

export function Addon() {
  const origin = window.location.origin;
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () => void navigator.clipboard.writeText(origin).then(() => setCopied(true), () => setCopied(false));
  return (
    <main className="page page-addon" data-testid="page-addon">
      <h1>Blender add-on</h1>
      <p>
        Render from Blender through the same stand. The add-on uploads the scene; decryption and frame
        verification are done by the server on its behalf.
      </p>
      <p>
        <a href="/framemesh_addon.py" download data-testid="addon-link" className="button">Download Add-on</a>
        <span className="muted"> Requires Blender 4.5.</span>
      </p>
      <h2>Install</h2>
      <ol data-testid="addon-steps">
        {addonSteps(origin).map((t) => <li key={t}>{t}</li>)}
      </ol>
      <p className="muted">{ADDON_LIMITS}</p>
      <h2>Coordinator URL</h2>
      <p className="coordinator">
        <code className="num" data-testid="addon-origin">{origin}</code>
        {navigator.clipboard && <button type="button" onClick={copy} data-testid="addon-copy">{copied ? 'Copied' : 'Copy'}</button>}
      </p>
    </main>
  );
}
