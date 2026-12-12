import { ConnectionState } from "@neoshard/core";
import { Button } from "@neoshard/ui";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";

import { copy } from "../actions";
import { instanceUrl } from "../instance";
import { diagnose, type Check, type CheckResult } from "../networkChecks";
import { api, state } from "../state";

function gatewayStatus(): CheckResult {
  switch (state.connection.state) {
    case ConnectionState.READY: return { level: "ok", detail: "Подключён" };
    case ConnectionState.CONNECTING: return { level: "warn", detail: "Подключение…" };
    case ConnectionState.IDENTIFYING: return { level: "warn", detail: "Проверка сессии…" };
    case ConnectionState.RESUMING: return { level: "warn", detail: "Восстанавливаем сессию…" };
    case ConnectionState.WAITING_RECONNECT: return { level: "warn", detail: "Ожидаем переподключения" };
    case ConnectionState.AUTH_FAILED: return { level: "error", detail: "Войдите снова" };
    default: return { level: "error", detail: "Нет подключения. Проверьте проксирование /gateway." };
  }
}

const rows: [Check | "ws", string][] = [
  ["discovery", "Конфигурация сервера"],
  ["api", "API и задержка"],
  ["ws", "WebSocket"],
  ["voice", "Голосовой сервер"],
];

export function Diagnostics() {
  const [results, setResults] = createSignal<Partial<Record<Check, CheckResult>>>({});
  const [running, setRunning] = createSignal(false);
  const [finished, setFinished] = createSignal("");
  const controller = new AbortController();
  const result = (key: Check | "ws") => key === "ws" ? gatewayStatus() : results()[key];
  const summary = (r?: CheckResult) => !r ? "Проверяем…" : r.ms === undefined ? r.detail : `${r.detail} · ${r.ms} мс`;
  const run = async () => {
    if (running()) return;
    setRunning(true);
    setResults({});
    setFinished("");
    try {
      await diagnose(instanceUrl(), () => api("GET", "/users/@me"),
        (key, value) => setResults((prev) => ({ ...prev, [key]: value })), controller.signal);
      if (!controller.signal.aborted) setFinished(new Date().toLocaleTimeString("ru-RU"));
    } finally {
      if (!controller.signal.aborted) setRunning(false);
    }
  };
  onMount(() => void run());
  onCleanup(() => controller.abort());
  const copySummary = () => {
    const lines = rows.map(([key, title]) => `${title} — ${summary(result(key))}`);
    void copy([`NeoShard ${__APP_VERSION__}`, ...lines].join("\n"), "Результаты скопированы");
  };
  return (
    <section class="diagnostics">
      <p class="pe-hint">Проверяем ваш текущий сеанс и доступность голосового сервера без звонка и доступа к микрофону.</p>
      <dl class="diagnostic-list" aria-live="polite">
        <For each={rows}>{([key, label]) => (
          <div class="diagnostic-row" data-state={result(key)?.level}>
            <dt>{label}</dt>
            <dd>{summary(result(key))}</dd>
          </div>
        )}</For>
      </dl>
      <div class="diagnostic-actions">
        <Button onClick={() => void run()} loading={running()}>Проверить снова</Button>
        <Button variant="secondary" disabled={!finished()} onClick={copySummary}>Скопировать отчёт</Button>
      </div>
      <Show when={finished()}>
        <p class="pe-hint">Проверено в {finished()}. Статус WebSocket обновляется в реальном времени. Отчёт не содержит адресов, токенов или данных профиля.</p>
      </Show>
    </section>
  );
}
