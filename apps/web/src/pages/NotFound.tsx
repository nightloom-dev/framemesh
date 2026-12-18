import './not-found.css';

/** Пусто (SPEC §10): одна фраза и одно действие. */
export function NotFound() {
  return (
    <main className="page page-not-found" data-testid="page-not-found">
      <h1>Nothing lives at this address.</h1>
      <a className="button raised primary" href="/studio">Open the Studio</a>
    </main>
  );
}
