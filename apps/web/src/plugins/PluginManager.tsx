import { Button, Modal, Switch, TextField, toast } from "@neoshard/ui";
import { createSignal, For, Index, onCleanup, Show } from "solid-js";

import {
  inspectPlugin, listPlugins, observePlugins, removePlugin, retryPlugin, setPluginEnabled,
  type PluginPermission, type PluginReview,
} from "./host";

const permissions: Record<PluginPermission, string> = {
  "messages.read": "Читать новые сообщения, включая личные, кроме сообщений со сквозным шифрованием",
  "messages.send": "Отправлять сообщения от вашего имени",
};

const label = (p: PluginReview["next"]) => `${p.manifest.name} · ${p.manifest.version}`;

function Review(props: { review: PluginReview; close: () => void; approve: () => void }) {
  const { previous, next } = props.review;
  const before = previous?.manifest.permissions ?? [];
  const after = next.manifest.permissions;
  const revoked = before.filter((p) => !after.includes(p));
  return (
    <Modal open title={previous ? "Обновить плагин?" : "Установить плагин?"} onClose={props.close}>
      <div style={{ "overflow-wrap": "anywhere" }}>
        <Show when={previous}>{(p) => <p class="pe-hint">Установлен {label(p())}</p>}</Show>
        <strong>{label(next)}</strong>
        <p class="pe-hint">{next.url}</p>
      </div>
      <div>
        <strong>Разрешения</strong>
        <For each={after} fallback={<p class="pe-hint">Плагин не запрашивает разрешений.</p>}>
          {(p) => (
            <p>
              <Show when={previous && !before.includes(p)}><b>Новое разрешение. </b></Show>
              {permissions[p]}
            </p>
          )}
        </For>
        <For each={revoked}>{(p) => <p class="pe-hint">Будет отозвано — {permissions[p].toLowerCase()}</p>}</For>
      </div>
      <div style={{ "overflow-wrap": "anywhere" }}>
        <b>{previous ? (next.sha256 !== previous.sha256 ? "Код изменился" : "Код не изменился") : "Контрольная сумма"}</b>
        <div class="mono">SHA-256 · {next.sha256}</div>
      </div>
      <Show when={!next.enabled}><p class="pe-hint">После обновления плагин останется выключенным.</p></Show>
      <div class="pe-row">
        <Button variant="secondary" onClick={props.close}>Отмена</Button>
        <Button onClick={props.approve}>{previous ? "Принять обновление" : "Установить"}</Button>
      </div>
    </Modal>
  );
}

export function PluginManager() {
  const [url, setUrl] = createSignal("");
  const [list, setList] = createSignal(listPlugins());
  const [checking, setChecking] = createSignal<string>();
  const [review, setReview] = createSignal<PluginReview>();
  const [removing, setRemoving] = createSignal<PluginReview["next"]>();
  const scope = new AbortController();
  onCleanup(observePlugins(() => setList(listPlugins())));
  onCleanup(() => scope.abort());

  const run = (action: () => void) => {
    try {
      action();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Не удалось изменить плагин.", "error");
    }
  };
  const check = async (input: string) => {
    if (checking() || !input.trim()) return;
    setChecking(input);
    try {
      const result = await inspectPlugin(input, scope.signal);
      if (result) setReview(result);
      else toast("Установленная версия совпадает с опубликованной.");
    } catch (e) {
      if (!scope.signal.aborted) toast(e instanceof Error ? e.message : "Не удалось проверить плагин.", "error");
    } finally {
      setChecking();
    }
  };

  return (
    <>
      <p class="pe-hint">Устанавливайте плагины только из знакомых источников. Перед запуском вы увидите, какие действия разрешаете. Обновления устанавливаются вручную.</p>
      <form class="settings-stack" onSubmit={(e) => { e.preventDefault(); void check(url()); }}>
        <TextField label="Ссылка на плагин" type="url" required placeholder="https://example.org/plugin.js" value={url()} onInput={setUrl} />
        <div class="pe-row">
          <Button type="submit" disabled={!url().trim() || !!checking()} loading={!!checking() && checking() === url()}>Проверить плагин</Button>
        </div>
      </form>
      <h2 class="settings-h2">Установленные плагины</h2>
      <Index each={list()} fallback={<span class="pe-hint">На этом устройстве пока нет плагинов.</span>}>
        {(plugin) => (
          <section class="pe-section" style={{ "min-width": "0", "overflow-wrap": "anywhere" }}>
            <Switch
              label={label(plugin())}
              description={!plugin().enabled ? "Выключен" : plugin().running ? "Работает" : plugin().error ? "Остановлен" : "Запускается…"}
              checked={plugin().enabled}
              onChange={(enabled) => run(() => setPluginEnabled(plugin().url, enabled))}
            />
            <Show when={plugin().error}>{(error) => <span class="ns-error" role="alert">{error()}</span>}</Show>
            <For each={plugin().manifest.permissions} fallback={<p class="pe-hint">Без разрешений</p>}>
              {(p) => <p class="pe-hint">{permissions[p]}</p>}
            </For>
            <details>
              <summary>Источник и контрольная сумма</summary>
              <div class="pe-hint">{plugin().url}</div>
              <div class="mono">SHA-256 · {plugin().sha256}</div>
            </details>
            <div class="pe-row">
              <Show when={plugin().error}><Button size="sm" onClick={() => retryPlugin(plugin().url)}>Повторить запуск</Button></Show>
              <Button size="sm" variant="secondary" disabled={!!checking()} loading={checking() === plugin().url} onClick={() => void check(plugin().url)}>Проверить обновления</Button>
              <Button size="sm" variant="ghost" onClick={() => setRemoving(plugin())}>Удалить</Button>
            </div>
          </section>
        )}
      </Index>
      <Show when={review()} keyed>
        {(r) => (
          <Review review={r} close={() => setReview()} approve={() => {
            setReview();
            run(() => {
              r.approve();
              if (!r.previous) setUrl("");
              toast(r.previous ? "Плагин обновлён" : "Плагин установлен");
            });
          }} />
        )}
      </Show>
      <Show when={removing()} keyed>
        {(p) => (
          <Modal open title="Удалить плагин?" onClose={() => setRemoving()}>
            <div style={{ "overflow-wrap": "anywhere" }}>{label(p)} будет удалён с этого устройства.</div>
            <div class="pe-row">
              <Button variant="secondary" onClick={() => setRemoving()}>Отмена</Button>
              <Button variant="danger" onClick={() => { setRemoving(); run(() => removePlugin(p.url)); }}>Удалить</Button>
            </div>
          </Modal>
        )}
      </Show>
    </>
  );
}
