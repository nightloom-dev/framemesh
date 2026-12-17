import { CopyButton } from '../ui/CopyButton.tsx';
import { DownloadIcon } from '../ui/icons.tsx';
import { ADDON_LIMITS, addonSteps } from './guide.ts';
import './addon-install.css';

/** Установка add-on: файл, шаги и адрес стенда для поля Coordinator URL. Один блок для /guide и /app/addon. */
export function AddonInstall() {
  const origin = window.location.origin;
  return (
    <div className="addon-install" data-testid="addon-steps">
      <p className="addon-download">
        <a className="button" href="/framemesh_addon.py" download data-testid="addon-link"><DownloadIcon />Download Add-on</a>
        <span className="muted">framemesh_addon.py, for Blender 4.5</span>
      </p>
      <ol>
        {addonSteps(origin).map((t) => <li key={t}>{t}</li>)}
      </ol>
      <p className="addon-url">
        <span className="muted">Coordinator URL</span>
        <span className="copy-field">
          <code data-testid="addon-origin">{origin}</code>
          <CopyButton value={origin} label="Copy the coordinator URL" testid="addon-copy" />
        </span>
      </p>
      <p className="muted">{ADDON_LIMITS}</p>
    </div>
  );
}
