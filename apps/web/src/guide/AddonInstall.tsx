import { CopyButton } from '../ui/CopyButton.tsx';
import { DownloadIcon } from '../ui/icons.tsx';
import { ADDON_LIMITS, ADDON_STEPS } from './guide.ts';
import './addon-install.css';

/** Add-on install: three steps (file, install, stand address for Coordinator URL) and the stand's limits. The download button is the main action. */
export function AddonInstall() {
  const origin = window.location.origin;
  return (
    <div className="addon-install" data-testid="addon-steps">
      <ol>
        <li>
          {ADDON_STEPS[0]}
          <p><a className="button raised primary" href="/framemesh_addon.py" download data-testid="addon-link"><DownloadIcon />Download framemesh_addon.py</a></p>
        </li>
        <li>{ADDON_STEPS[1]}</li>
        <li>
          {ADDON_STEPS[2]}
          <p className="copy-field inset">
            <code data-testid="addon-origin">{origin}</code>
            <CopyButton value={origin} label="Copy the coordinator URL" testid="addon-copy" />
          </p>
        </li>
      </ol>
      <p className="muted limits">{ADDON_LIMITS}</p>
    </div>
  );
}
