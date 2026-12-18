import { CopyButton } from '../ui/CopyButton.tsx';
import { DownloadIcon } from '../ui/icons.tsx';
import { ADDON_LIMITS, ADDON_STEPS } from './guide.ts';
import './addon-install.css';

/** Установка add-on: три шага (файл, установка, адрес стенда для Coordinator URL) и пределы стенда. */
export function AddonInstall() {
  const origin = window.location.origin;
  return (
    <div className="addon-install" data-testid="addon-steps">
      <ol>
        <li>
          <span className="n num">01</span>
          <div>
            <span>{ADDON_STEPS[0]}</span>
            <p><a className="button" href="/framemesh_addon.py" download data-testid="addon-link"><DownloadIcon />Download framemesh_addon.py</a></p>
          </div>
        </li>
        <li><span className="n num">02</span><div><span>{ADDON_STEPS[1]}</span></div></li>
        <li>
          <span className="n num">03</span>
          <div>
            <span>{ADDON_STEPS[2]}</span>
            <p className="copy-field">
              <code data-testid="addon-origin">{origin}</code>
              <CopyButton value={origin} label="Copy the coordinator URL" testid="addon-copy" />
            </p>
          </div>
        </li>
      </ol>
      <p className="muted">{ADDON_LIMITS}</p>
    </div>
  );
}
