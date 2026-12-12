import { createEffect, createSignal, onCleanup, Show } from "solid-js";

import { fetchNotice, type Notice } from "../privacy";

export function OperatorNotice(props: { instance: string; editing?: boolean }) {
  const [checked, setChecked] = createSignal("");
  const [result, setResult] = createSignal<Notice>();
  const [loading, setLoading] = createSignal(false);
  createEffect(() => {
    const base = props.instance;
    setResult(undefined);
    setLoading(false);
    // Don't send a discovery request for every keystroke in a custom host.
    if (!base || base === "https://" || (props.editing && checked() !== base)) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setLoading(false);
    }, 6000);
    setLoading(true);
    void fetchNotice(base, controller.signal).then((notice) => {
      if (!controller.signal.aborted) setResult(notice);
    }).catch(() => {
      // Registration still works with older or temporarily unavailable discovery.
    }).finally(() => {
      clearTimeout(timeout);
      if (!controller.signal.aborted) setLoading(false);
    });
    onCleanup(() => { clearTimeout(timeout); controller.abort(); });
  });
  return (
    <aside class="operator-notice" aria-label="Обработка данных" aria-live="polite">
      <strong>Кто обрабатывает данные</strong>
      <p>Выбранный сервер хранит профиль, хеш пароля, IP-адрес, сведения об устройстве и почту, если вы её укажете. Обычные чаты доступны оператору.</p>
      <Show when={props.instance.startsWith("http://") && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(props.instance)}>
        <strong role="alert">Подключение без HTTPS. Не отправляйте пароль по незащищённой сети.</strong>
      </Show>
      <Show when={props.editing && checked() !== props.instance} fallback={
        <Show when={!loading()} fallback="Получаем сведения…">
          <Show when={result()?.operator}>{(name) => <div>Оператор — <bdi>{name()}</bdi></div>}</Show>
          <Show when={result()?.contact}>{(contact) => <div>Контакт — <bdi>{contact()}</bdi></div>}</Show>
          <Show when={result()?.policy} fallback={
            <p>{result() ? "Сервер не указал ссылку на политику." : "Сведения о сервере недоступны."} Уточните условия у владельца.</p>
          }>
            {(link) => <a target="_blank" rel="noopener noreferrer" href={link().href}>Политика обработки данных · {link().host}</a>}
          </Show>
        </Show>
      }>
        <button type="button" disabled={props.instance === "https://"} onClick={() => setChecked(props.instance)}>
          Проверить сведения о сервере
        </button>
      </Show>
    </aside>
  );
}
