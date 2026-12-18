import './not-found.css';

/** Empty (SPEC §10): one sentence and one action. */
export function NotFound() {
  return (
    <main className="page page-not-found" data-testid="page-not-found">
      <h1>Nothing lives at this address.</h1>
      <a className="button raised primary" href="/studio">Open the Studio</a>
    </main>
  );
}
