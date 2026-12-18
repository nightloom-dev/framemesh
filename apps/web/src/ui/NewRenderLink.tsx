/** Primary "New render" action; while the stand is down it is a disabled button, since the link would lead to a page with no scenes. */
export function NewRenderLink({ down }: { down: boolean }) {
  if (down) return <button type="button" className="primary" disabled title="The live stand is offline">New render</button>;
  return <a className="button primary" href="/studio">New render</a>;
}
