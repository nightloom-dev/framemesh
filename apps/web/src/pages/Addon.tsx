import { AddonInstall } from '../guide/AddonInstall.tsx';
import { PanelPreview } from '../guide/PanelPreview.tsx';
import './addon.css';

/** Add-on (SPEC §6): the download button is the main element; single-column text and a panel preview. */
export function Addon() {
  return (
    <main className="page page-addon" data-testid="page-addon">
      <h1>Blender add-on</h1>
      <p className="muted intro">framemesh_addon.py · Blender 4.5 and newer · one file</p>
      <div className="addon-cols">
        <AddonInstall />
        <PanelPreview />
      </div>
    </main>
  );
}
