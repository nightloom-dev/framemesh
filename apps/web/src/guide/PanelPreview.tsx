import './addon-install.css';

/** Preview of the framemesh_addon.py panel (RENDER_PT_framemesh): same fields and labels, not clickable. */
export function PanelPreview() {
  return (
    <figure className="panel-preview" data-testid="addon-panel-preview" aria-label="Preview of the FrameMesh panel in Blender">
      <figcaption className="muted">The panel in Blender</figcaption>
      <div className="pp-body inset" aria-hidden="true">
        <div className="pp-title">FrameMesh</div>
        <div className="pp-row"><span>Coordinator URL</span><span className="pp-field">http://localhost:8080</span></div>
        <div className="pp-row"><span>Price per frame (CKB)</span><span className="pp-field">0.15</span></div>
        <div className="pp-btn">Render on FrameMesh</div>
        <div className="pp-row"><span>Channels: not checked</span><span className="pp-btn">Check network</span></div>
      </div>
    </figure>
  );
}
