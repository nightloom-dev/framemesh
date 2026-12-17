/** Главное действие «New render»; пока стенд недоступен — выключенная кнопка: ссылка вела бы на страницу без сцен. */
export function NewRenderLink({ down }: { down: boolean }) {
  if (down) return <button type="button" className="primary" disabled title="The live stand is offline">New render</button>;
  return <a className="button primary" href="/app/new">New render</a>;
}
