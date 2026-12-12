// Full-screen user settings (sections on the left, content on the right).

import { deviceE2ee, isTauri } from "@neoshard/core";
import { applyTheme, Avatar, builtinThemes, Button, Modal, parseTheme, Switch, TextField, toast } from "@neoshard/ui";
import { createResource, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";

import config from "../../neoshard.config.json";
import { copy, statusName } from "../actions";
import { Bell, Globe, Headphones, Keyboard, Lock, LogOut, MonitorSmartphone, Palette, Shield, Sparkles, UserIcon, X } from "../icons";
import { stopAllPlugins } from "../plugins/host";
import { PluginManager } from "../plugins/PluginManager";
import { newPasswordError, SecondFactorField } from "./Auth";
import { instanceUrl } from "../instance";
import { OperatorNotice } from "./OperatorNotice";
import { Diagnostics } from "./Diagnostics";
import { prefs, setPref } from "../prefs";
import { cssUrl, UserAvatar } from "../profile/components";
import { hex } from "../profile/cosmetics";
import { fetchProfile } from "../profile/data";
import { ProfileEditor } from "../profile/ProfileEditor";
import { api, asset, core, setState, sid, state } from "../state";

export type SettingsTab = "account" | "profiles" | "security" | "privacy" | "devices" | "appearance" | "voice" | "notifications" | "keybinds" | "plugins" | "connection";
type Tab = SettingsTab;

interface SessionRow {
  id: string;
  device: string;
  ip: string;
  last_seen_at: number;
  current: boolean;
}

const NAV: Array<{ group: string; items: Array<[Tab, string, () => JSX.Element]> }> = [
  {
    group: "Настройки пользователя",
    items: [
      ["account", "Моя учётная запись", () => <UserIcon size={16} />],
      ["profiles", "Профили", () => <Sparkles size={16} />],
      ["security", "Безопасность", () => <Shield size={16} />],
      ["privacy", "Шифрование", () => <Lock size={16} />],
      ["devices", "Устройства", () => <MonitorSmartphone size={16} />],
    ],
  },
  {
    group: "Настройки приложения",
    items: [
      ["appearance", "Внешний вид", () => <Palette size={16} />],
      ["voice", "Голос и видео", () => <Headphones size={16} />],
      ["notifications", "Уведомления", () => <Bell size={16} />],
      ["keybinds", "Сочетания клавиш", () => <Keyboard size={16} />],
      ["connection", "Соединение", () => <Globe size={16} />],
      ["plugins", "Плагины", () => <Sparkles size={16} />],
    ],
  },
];

export function SettingsModal(props: { open: boolean; onClose: () => void; initial?: Tab }) {
  return (
    <Show when={props.open}>
      <SettingsLayer onClose={props.onClose} initial={props.initial} />
    </Show>
  );
}

function SettingsLayer(props: { onClose: () => void; initial?: Tab }) {
  const initial = props.initial === "plugins" && !config.features.plugins ? "account" : props.initial;
  const [tab, setTab] = createSignal<Tab>(initial ?? "account");
  let root!: HTMLDivElement;
  const prev = document.activeElement as HTMLElement | null;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !document.querySelector(".ns-backdrop, .ns-popover")) props.onClose();
  };
  onMount(() => {
    document.addEventListener("keydown", onKey);
    requestAnimationFrame(() => root.querySelector<HTMLElement>('[aria-current="page"]')?.focus());
  });
  onCleanup(() => {
    document.removeEventListener("keydown", onKey);
    prev?.focus?.();
  });
  const logout = () => {
    props.onClose();
    stopAllPlugins();
    core().send({ case: "logout", value: {} });
  };
  const page = (id: Tab, title: string, body: () => JSX.Element) => (
    <Show when={tab() === id}>
      <Page title={title}>{body()}</Page>
    </Show>
  );
  return (
    <Portal>
      <div ref={root} class="settings-layer" role="dialog" aria-modal="true" aria-label="Настройки">
        <nav class="settings-nav" aria-label="Разделы настроек">
          <div class="settings-nav-inner">
            <For each={NAV}>
              {(g) => (
                <>
                  <h2>{g.group}</h2>
                  <For each={g.items.filter(([id]) => id !== "plugins" || config.features.plugins)}>
                    {([id, label, icon]) => (
                      <button class="settings-nav-item" aria-current={tab() === id ? "page" : undefined} onClick={() => setTab(id)}>
                        {icon()}
                        {label}
                      </button>
                    )}
                  </For>
                  <div class="settings-sep" />
                </>
              )}
            </For>
            <button class="settings-nav-item danger" onClick={logout}>
              <LogOut size={16} />
              Выйти
            </button>
            <p class="settings-version">NeoShard · {__APP_VERSION__}</p>
          </div>
        </nav>
        <main class="settings-content">
          <div class="settings-content-inner">
            <Show when={tab() === "account"}>
              <Account onTab={setTab} />
            </Show>
            <Show when={tab() === "profiles"}>
              <ProfileEditor />
            </Show>
            {page("security", "Безопасность", () => <Security />)}
            {page("privacy", "Шифрование", () => <Privacy />)}
            {page("devices", "Устройства", () => <Devices />)}
            {page("appearance", "Внешний вид", () => <Appearance />)}
            {page("voice", "Голос и видео", () => <VoiceSettings />)}
            {page("notifications", "Уведомления", () => <Notifications />)}
            {page("keybinds", "Сочетания клавиш", () => <Keybinds />)}
            {page("connection", "Диагностика соединения", () => <Diagnostics />)}
            {config.features.plugins && page("plugins", "Плагины", () => <PluginManager />)}
          </div>
          <div class="settings-close">
            <button class="settings-close-btn" aria-label="Закрыть настройки (Esc)" onClick={props.onClose}>
              <X size={18} />
            </button>
            <small aria-hidden="true">ESC</small>
          </div>
        </main>
      </div>
    </Portal>
  );
}

function Page(props: { title: string; children: JSX.Element }) {
  return (
    <div class="settings-page">
      <h1>{props.title}</h1>
      <div class="settings-stack">{props.children}</div>
    </div>
  );
}

function Account(props: { onTab: (t: Tab) => void }) {
  const me = () => state.me;
  // The same banner as the profile card: image, colour, theme, or the avatar tint.
  const [profile] = createResource(() => sid(state.me?.id ?? 0n), (id) => fetchProfile(id, undefined, true));
  const banner = () => {
    const p = profile();
    const key = p?.banner;
    if (key && asset(key)) return `center / cover no-repeat ${cssUrl(asset(key)!)}`;
    if (p?.banner_color !== undefined && p?.banner_color !== null) return hex(p.banner_color);
    if (p?.theme_colors?.length === 2) return `linear-gradient(120deg, ${hex(p.theme_colors[0])}, ${hex(p.theme_colors[1])})`;
    return undefined;
  };
  const [del, setDel] = createSignal(false);
  return (
    <div class="settings-page">
      <h1>Моя учётная запись</h1>
      <div class="acct-card">
        <div class="acct-banner" style={banner() ? { background: banner() } : undefined} />
        <div class="acct-head">
          <UserAvatar user={me()} size={80} status={statusName(state.myPresence.status)} />
          <div style={{ flex: 1, "min-width": 0 }}>
            <h2>{me()?.displayName || me()?.username}</h2>
            <span class="edited">@{me()?.username}</span>
          </div>
          <Button onClick={() => props.onTab("profiles")}>Редактировать профиль</Button>
        </div>
        <div class="acct-fields">
          <div class="acct-field">
            <div>
              <h3>Отображаемое имя</h3>
              <span>{me()?.displayName || "не задано"}</span>
            </div>
            <Button size="sm" variant="secondary" onClick={() => props.onTab("profiles")}>Изменить</Button>
          </div>
          <div class="acct-field">
            <div>
              <h3>Имя пользователя</h3>
              <span>{me()?.username}</span>
            </div>
            <Button size="sm" variant="secondary" onClick={() => void copy(me()?.username ?? "", "Имя скопировано")}>Копировать</Button>
          </div>
          <div class="acct-field">
            <div>
              <h3>ID пользователя</h3>
              <span class="mono">{sid(me()?.id ?? 0n)}</span>
            </div>
            <Button size="sm" variant="secondary" onClick={() => void copy(sid(me()?.id ?? 0n), "ID скопирован")}>Копировать</Button>
          </div>
        </div>
      </div>
      <CloudPassword />
      <OperatorNotice instance={instanceUrl()} />
      <h2 class="settings-h2">Удаление аккаунта</h2>
      <p class="pe-hint">Профиль, почта, ключи и сеансы удаляются. Ваши сообщения остаются в беседах, но привязываются к анонимному аккаунту.</p>
      <div>
        <Button variant="danger" onClick={() => setDel(true)}>Удалить аккаунт</Button>
      </div>
      <Show when={del()}><DeleteModal onClose={() => setDel(false)} /></Show>
    </div>
  );
}

function createSecurityRequest() {
  const [busy, setBusy] = createSignal(false);
  async function post<T = unknown>(path: string, body: unknown) {
    if (busy()) return;
    const user = state.me?.id;
    if (!user) {
      toast("Дождитесь подключения к серверу.", "error");
      return;
    }
    setBusy(true);
    try {
      const result = await api<T | null>("POST", path, body);
      if (state.me?.id !== user) return;
      if (result.status === 429) toast("Слишком много попыток. Попробуйте позже.", "error");
      else if (result.status === 0 || result.status >= 500) toast("Проверьте соединение и состояние аккаунта перед повторной попыткой.", "error");
      else return result;
    } catch {
      toast("Не удалось связаться с сервером.", "error");
    } finally {
      setBusy(false);
    }
  }
  return { busy, post };
}

function CloudPassword() {
  const [show, setShow] = createSignal(false);
  return (
    <>
      <h2 class="settings-h2">Облачный пароль</h2>
      <p class="pe-hint">Это пароль вашей учётной записи на сервере NeoShard. Он защищает вход на новых устройствах.</p>
      <div>
        <Button variant="secondary" onClick={() => setShow(true)}>Сменить пароль</Button>
      </div>
      <Show when={show()}><PasswordModal onClose={() => setShow(false)} /></Show>
    </>
  );
}

function PasswordModal(props: { onClose: () => void }) {
  const [old, setOld] = createSignal("");
  const [next, setNext] = createSignal("");
  const [repeat, setRepeat] = createSignal("");
  const [code, setCode] = createSignal("");
  const { busy, post } = createSecurityRequest();
  const ready = () => old() && next() && repeat() && (!state.me?.mfaEnabled || code().trim());
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!ready()) return;
    const problem = newPasswordError(next(), repeat());
    if (problem) return toast(problem, "error");
    const r = await post("/auth/password", { password: old(), new_password: next(), code: code().trim() || undefined });
    if (!r) return;
    if (r.status === 200 || r.status === 204) {
      toast("Облачный пароль изменён. Остальные сеансы завершены.");
      props.onClose();
    } else toast("Проверьте текущий пароль и код подтверждения.", "error");
  };
  return (
    <Modal open title="Сменить облачный пароль" onClose={props.onClose}>
      <p class="pe-hint">Пароль защищает вход на новых устройствах. После смены пароля все остальные сеансы завершатся.</p>
      <form class="settings-stack" onSubmit={submit}>
        <TextField label="Текущий пароль" type="password" value={old()} onInput={setOld} autocomplete="current-password" required />
        <TextField label="Новый пароль (8–128 символов)" type="password" value={next()} onInput={setNext} autocomplete="new-password" required />
        <TextField label="Повторите новый пароль" type="password" value={repeat()} onInput={setRepeat} autocomplete="new-password" required />
        <Show when={state.me?.mfaEnabled}>
          <SecondFactorField value={code()} onInput={setCode} busy={busy()} />
        </Show>
        <Button type="submit" loading={busy()} disabled={!ready()}>Сохранить</Button>
      </form>
    </Modal>
  );
}

function DeleteModal(props: { onClose: () => void }) {
  const [password, setPassword] = createSignal("");
  const [code, setCode] = createSignal("");
  const { busy, post } = createSecurityRequest();
  const submit = async () => {
    const r = await post("/users/@me/delete", { password: password(), code: code().trim() || undefined });
    if (!r) return;
    if (r.status === 204) {
      stopAllPlugins();
      core().send({ case: "logout", value: {} });
    } else toast(r.status === 409 ? "Сначала передайте или удалите свои серверы" : "Проверьте пароль и код подтверждения.", "error");
  };
  return (
    <Modal open title="Удалить аккаунт?" onClose={props.onClose}>
      <p style={{ margin: 0 }}>Это нельзя отменить.</p>
      <TextField label="Облачный пароль" type="password" value={password()} onInput={setPassword} autocomplete="current-password" />
      <Show when={state.me?.mfaEnabled}>
        <SecondFactorField value={code()} onInput={setCode} busy={busy()} />
      </Show>
      <Button variant="danger" loading={busy()} disabled={!password() || (state.me?.mfaEnabled && !code().trim())} onClick={submit}>Удалить навсегда</Button>
    </Modal>
  );
}

function Security() {
  const [secret, setSecret] = createSignal("");
  const [disabling, setDisabling] = createSignal(false);
  const [code, setCode] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [backup, setBackup] = createSignal<string[]>([]);
  const { busy, post } = createSecurityRequest();
  const cancel = () => {
    if (busy()) return;
    setSecret("");
    setDisabling(false);
    setPassword("");
    setCode("");
  };
  // The account endpoints do not send a UserUpdate. Reflect a confirmed change
  // immediately so password changes and account deletion ask for the right code.
  const markEnabled = (enabled: boolean) => setState("me", (me) => me && { ...me, mfaEnabled: enabled });
  const start = async () => {
    const r = await post<{ secret: string }>("/auth/mfa/totp/setup", {});
    if (!r) return;
    if (r.status === 200 && r.body?.secret) setSecret(r.body.secret);
    else if (r.status === 409) {
      markEnabled(true);
      toast("Двухфакторная аутентификация уже включена.");
    } else toast("Не удалось получить ключ. Проверьте сеанс.", "error");
  };
  const ready = () => password() && (disabling() ? code().trim() : /^\d{6}$/.test(code().trim()));
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!ready() || busy()) return;
    const disable = disabling();
    const r = await post<{ backup_codes: string[] }>(`/auth/mfa/totp/${disable ? "disable" : "enable"}`, {
      password: password(), code: code().trim(),
    });
    if (!r) return;
    if (r.status !== (disable ? 204 : 200)) {
      setCode("");
      toast("Проверьте пароль и введите новый код.", "error");
      return;
    }
    markEnabled(!disable);
    cancel();
    if (disable) {
      toast("Двухфакторная аутентификация отключена.");
    } else if (Array.isArray(r.body?.backup_codes) && r.body.backup_codes.length) {
      setBackup(r.body.backup_codes);
    } else {
      toast("Защита включена, но резервные коды не получены. Сохраните доступ к приложению.", "error");
    }
  };
  return (
    <>
      <h2 class="settings-h2">Двухфакторная аутентификация</h2>
      <Show when={state.me?.mfaEnabled} fallback={
        <>
          <p class="pe-hint">Для входа после пароля понадобится код из приложения-аутентификатора. При включении защиты остальные сеансы завершатся.</p>
          <div>
            <Button variant="secondary" loading={busy() && !secret()} onClick={start}>Настроить приложение-аутентификатор</Button>
          </div>
        </>
      }>
        <p class="pe-hint">Включена. После пароля введите код из приложения или одноразовый резервный код.</p>
        <div>
          <Button variant="secondary" onClick={() => setDisabling(true)}>Отключить 2FA</Button>
        </div>
      </Show>

      <Modal open={!!secret() || disabling()} title={disabling() ? "Отключить 2FA?" : "Настроить 2FA"} onClose={cancel}>
        <form class="settings-stack" onSubmit={submit}>
          <Show when={disabling()} fallback={
            <>
              <p class="pe-hint">Добавьте этот ключ в приложение-аутентификатор. Никому его не передавайте.</p>
              <code class="md-code" style={{ "overflow-wrap": "anywhere" }}>{secret()}</code>
              <Button size="sm" variant="secondary" onClick={() => void copy(secret(), "Ключ скопирован")}>Скопировать ключ</Button>
              <TextField label="Код из приложения" value={code()} onInput={setCode} inputmode="numeric" placeholder="6 цифр" autocomplete="one-time-code" required />
            </>
          }>
            <p class="pe-hint">Для входа будет достаточно пароля. Резервные коды перестанут действовать, остальные сеансы завершатся.</p>
            <SecondFactorField value={code()} onInput={setCode} busy={busy()} />
          </Show>
          <TextField label="Облачный пароль" type="password" value={password()} onInput={setPassword} autocomplete="current-password" required />
          <div class="pe-row">
            <Button variant="secondary" disabled={busy()} onClick={cancel}>Отмена</Button>
            <Button type="submit" variant={disabling() ? "danger" : "primary"} loading={busy()} disabled={!ready()}>
              {disabling() ? "Отключить защиту" : "Включить 2FA"}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal open={backup().length > 0} title="2FA включена" onClose={() => setBackup([])}>
        <p class="pe-hint">Сохраните резервные коды в надёжном месте. Каждый заменяет код из приложения один раз. После закрытия окна этот список исчезнет.</p>
        <pre class="md-pre">{backup().join("\n")}</pre>
        <Button variant="secondary" onClick={() => void copy(backup().join("\n"), "Резервные коды скопированы")}>Скопировать коды</Button>
        <Button onClick={() => setBackup([])}>Коды сохранены</Button>
      </Modal>
      <CloudPassword />
    </>
  );
}

function Privacy() {
  return (
    <>
      <p class="pe-hint">
        Зашифрованные ЛС (MLS): ключи создаются и хранятся только на устройстве, сервер видит лишь шифротекст. В браузере это загружает ядро побольше (≈440 КБ вместо ≈150 КБ).
      </p>
      <Show when={!isTauri()} fallback={<p>В настольном приложении шифрование включено всегда.</p>}>
        <Switch
          label="Зашифрованные ЛС на этом устройстве"
          description="После переключения страница перезагрузится."
          checked={deviceE2ee.get()}
          onChange={(on) => {
            deviceE2ee.set(on);
            location.reload();
          }}
        />
      </Show>
    </>
  );
}

function Devices() {
  const [sessions, { refetch }] = createResource(async () => (await api<SessionRow[]>("GET", "/sessions")).body ?? []);
  return (
    <>
      <p class="pe-hint">Устройства, где выполнен вход. Завершите сеанс, если не узнаёте устройство.</p>
      <For each={sessions() ?? []}>
        {(s) => (
          <div class="device-row">
            <MonitorSmartphone size={28} aria-hidden="true" />
            <div style={{ flex: 1 }}>
              <b>{s.device || "Неизвестное устройство"}</b>
              <Show when={s.current}>
                <span class="tag-chip">это устройство</span>
              </Show>
              <br />
              <small class="edited">
                {s.ip} · {new Date(s.last_seen_at).toLocaleString("ru-RU")}
              </small>
            </div>
            <Show when={!s.current}>
              <Button size="sm" variant="ghost" onClick={async () => (await api("DELETE", `/sessions/${s.id}`), refetch())}>Завершить</Button>
            </Show>
          </div>
        )}
      </For>
    </>
  );
}

function VoiceSettings() {
  const [devices] = createResource(async () => {
    try {
      return await navigator.mediaDevices.enumerateDevices();
    } catch {
      return [];
    }
  });
  const list = (kind: MediaDeviceKind) => (devices() ?? []).filter((d) => d.kind === kind);
  const pick = (label: string, kind: MediaDeviceKind, key: "micId" | "camId" | "speakerId") => (
    <label class="ns-field">
      <span class="ns-label">{label}</span>
      <select class="ns-select" value={prefs[key]} onChange={(e) => setPref(key, e.currentTarget.value)}>
        <option value="">По умолчанию</option>
        <For each={list(kind)}>{(d, i) => <option value={d.deviceId}>{d.label || `Устройство ${i() + 1}`}</option>}</For>
      </select>
    </label>
  );
  return (
    <>
      {pick("Микрофон", "audioinput", "micId")}
      {pick("Динамики", "audiooutput", "speakerId")}
      {pick("Камера", "videoinput", "camId")}
      <p class="pe-hint">Названия устройств браузер показывает после первого разрешения доступа к микрофону.</p>
      <Switch label="Шумоподавление" description="Подавление фонового шума и эха при захвате микрофона." checked={prefs.noiseSuppression} onChange={(v) => setPref("noiseSuppression", v)} />
    </>
  );
}

function Notifications() {
  const [perm, setPerm] = createSignal<NotificationPermission>(typeof Notification === "undefined" ? "denied" : Notification.permission);
  return (
    <>
      <Switch
        label="Уведомления на рабочем столе"
        description={perm() === "denied" ? "Браузер запретил уведомления для этого сайта — разрешите их в настройках браузера." : "Об упоминаниях и личных сообщениях, когда вкладка неактивна."}
        checked={prefs.desktopNotifications && perm() === "granted"}
        disabled={perm() === "denied"}
        onChange={async (on) => {
          if (on && perm() !== "granted") setPerm(await Notification.requestPermission());
          setPref("desktopNotifications", on);
        }}
      />
      <Switch label="Звук уведомлений" checked={prefs.notificationSound} onChange={(v) => setPref("notificationSound", v)} />
    </>
  );
}

const KEYS: Array<[string, string]> = [
  ["Enter", "Отправить сообщение"],
  ["Shift + Enter", "Новая строка"],
  ["↑ в пустом поле", "Изменить последнее сообщение"],
  ["Esc", "Отменить ответ или правку, закрыть окно"],
  ["Alt + ↑ / ↓", "Переставить сервер в списке (фокус на сервере)"],
  ["Shift + F10 / ПКМ", "Меню действий с сообщением или пользователем"],
  ["Ctrl + K", "Быстрый переход по каналам"],
];

function Keybinds() {
  return (
    <div class="keys">
      <For each={KEYS}>
        {([k, what]) => (
          <div class="keys-row">
            <span>{what}</span>
            <kbd>{k}</kbd>
          </div>
        )}
      </For>
    </div>
  );
}

function Appearance() {
  const [json, setJson] = createSignal("");
  const pick = (name: string) => {
    applyTheme(builtinThemes[name]);
    try {
      localStorage.setItem("neoshard.themeName", name);
      localStorage.removeItem("neoshard.theme");
    } catch {
      // ignore
    }
  };
  const importTheme = () => {
    let raw: unknown;
    try {
      raw = JSON.parse(json());
    } catch {
      toast("Это не JSON", "error");
      return;
    }
    const t = parseTheme(raw);
    if (!t) return toast("Тема не прошла проверку", "error");
    applyTheme(t);
    try {
      localStorage.setItem("neoshard.theme", JSON.stringify(t));
      localStorage.removeItem("neoshard.themeName");
    } catch {
      // ignore
    }
    toast(`Тема «${t.name}» применена`);
  };
  return (
    <>
      <div style={{ display: "flex", gap: "8px" }}>
        <Button variant="secondary" onClick={() => pick("neoshard-dark")}>Тёмная</Button>
        <Button variant="secondary" onClick={() => pick("neoshard-light")}>Светлая</Button>
        <Button variant="secondary" onClick={() => pick("neoshard-midnight")}>Полночь</Button>
      </div>
      <div class="ns-field">
        <label class="ns-label" for="theme-json">Своя тема (JSON)</label>
        <textarea id="theme-json" class="ns-input" style={{ height: "120px", padding: "8px" }} value={json()} onInput={(e) => setJson(e.currentTarget.value)} placeholder='{"name":"моя","scheme":"dark","colors":{"accent":"#ff8800"}}' />
      </div>
      <Button onClick={importTheme}>Применить</Button>
    </>
  );
}
