import { AddonInstall } from '../guide/AddonInstall.tsx';
import { PanelPreview } from '../guide/PanelPreview.tsx';
import './addon.css';

export function Addon() {
  return (
    <main className="page page-addon" data-testid="page-addon">
      <h1>Blender add-on</h1>
      <p className="muted intro">framemesh_addon.py · Blender 4.5 and newer · one file</p>
      <AddonInstall />
      <PanelPreview />
    </main>
  );
}
