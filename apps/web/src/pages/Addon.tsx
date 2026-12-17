import { AddonInstall } from '../guide/AddonInstall.tsx';
import './addon.css';

export function Addon() {
  return (
    <main className="page page-addon" data-testid="page-addon">
      <h1>Blender add-on</h1>
      <p className="muted intro">
        Render from Blender through the same stand. The add-on uploads the scene; the server decrypts and verifies the frames on its behalf.
      </p>
      <AddonInstall />
    </main>
  );
}
