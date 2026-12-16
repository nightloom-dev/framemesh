import './not-found.css';

export function NotFound() {
  return (
    <main className="page page-not-found" data-testid="page-not-found">
      <h1>Page not found</h1>
      <p className="actions"><a href="/">Home</a> <a href="/app">Open the app</a></p>
    </main>
  );
}
