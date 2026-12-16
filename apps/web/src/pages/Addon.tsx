import './addon.css';

export function Addon() {
  return (
    <main className="page page-addon" data-testid="page-addon">
      <h1>Blender add-on</h1>
      <p><a href="/framemesh_addon.py" download data-testid="addon-link">Download Add-on</a></p>
    </main>
  );
}
