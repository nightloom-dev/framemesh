import './not-found.css';

export function NotFound() {
  return (
    <main className="page page-not-found" data-testid="page-not-found">
      <h1>Page not found</h1>
      <p className="muted">Nothing lives at this address.</p>
      <p className="actions"><a className="button primary" href="/app">Open the app</a> <a className="button" href="/">Home</a></p>
    </main>
  );
}
