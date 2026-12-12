// Login / registration / 2FA. The core performs the requests and keeps the session.

import { AuthPhase } from "@neoshard/core";
import { Button, TextField } from "@neoshard/ui";
import { createEffect, createSignal, Match, Show, Switch } from "solid-js";

import config from "../../neoshard.config.json";
import { FIXED_INSTANCE, INSTANCE_KEY, instanceUrl } from "../instance";
import { core, state } from "../state";
import { OperatorNotice } from "./OperatorNotice";

const customInstance = !FIXED_INSTANCE && config.allowCustomInstance;

/** Match the server's Unicode character count without trimming the password. */
export function newPasswordError(password: string, confirmation: string): string {
  const length = [...password].length;
  if (length < 8 || length > 128) return "Пароль должен содержать от 8 до 128 символов.";
  return password === confirmation ? "" : "Пароли не совпадают.";
}

export function SecondFactorField(props: { value: string; onInput: (v: string) => void; busy: boolean; autofocus?: boolean }) {
  const [backup, setBackup] = createSignal(false);
  return (
    <>
      <TextField
        label={backup() ? "Одноразовый резервный код" : "Код из приложения-аутентификатора"}
        inputmode={backup() ? "text" : "numeric"}
        placeholder={backup() ? "xxxx-xxxx" : "6 цифр"}
        value={props.value}
        onInput={props.onInput}
        autocomplete="one-time-code"
        autofocus={props.autofocus}
        required
      />
      <div class="auth-switch">
        <button type="button" disabled={props.busy} onClick={() => { props.onInput(""); setBackup(!backup()); }}>
          {backup() ? "Ввести код из приложения" : "Использовать резервный код"}
        </button>
      </div>
    </>
  );
}

export function Auth() {
  const [mode, setMode] = createSignal<"login" | "register">("login");
  const [instance, setInstance] = createSignal(instanceUrl());
  const [login, setLogin] = createSignal("");
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [repeat, setRepeat] = createSignal("");
  const [code, setCode] = createSignal("");
  const [error, setError] = createSignal("");
  const [secondFactor, setSecondFactor] = createSignal(state.auth.phase === AuthPhase.MFA_REQUIRED);
  const [sending, setSending] = createSignal(false);
  const busy = () => sending() || state.auth.phase === AuthPhase.PENDING;
  // Pending can be either a password request or a code check. Keep the current
  // form mounted until the core knows which step comes next.
  createEffect(() => {
    const { phase, error } = state.auth;
    setSending(false);
    if (phase === AuthPhase.PENDING) return;
    const mfa = phase === AuthPhase.MFA_REQUIRED;
    setSecondFactor(mfa);
    setCode("");
    if (mfa) setPassword("");
    setError(mfa && error ? "Код не принят. Если прошло пять минут или исчерпаны попытки, начните вход заново." : error);
  });
  const switchMode = (next: "login" | "register") => {
    if (busy()) return;
    setPassword("");
    setRepeat("");
    setError("");
    setMode(next);
  };
  // Collapsed when a server is already known; the field opens on «Изменить» or when empty.
  const [editServer, setEditServer] = createSignal(!instance().trim());
  const host = () => base().replace(/^https?:\/\//, "");

  const base = () => {
    const v = instance().trim().replace(/\/+$/, "");
    return /^https?:\/\//.test(v) ? v : `https://${v}`;
  };

  const submit = (e: Event) => {
    e.preventDefault();
    if (busy()) return;
    if (secondFactor() && !code().trim()) {
      setError("Введите код подтверждения.");
      return;
    }
    if (mode() === "register") {
      const problem = newPasswordError(password(), repeat());
      if (problem) {
        setError(problem);
        return;
      }
    }
    setError("");
    setSending(true);
    if (secondFactor()) {
      core().send({ case: "mfa", value: { code: code().trim() } });
      return;
    }
    try {
      localStorage.setItem(INSTANCE_KEY, base());
    } catch {
      // ignore
    }
    if (mode() === "login") {
      core().send({ case: "login", value: { apiBase: base(), login: login().trim(), password: password() } });
    } else {
      core().send({ case: "register", value: { apiBase: base(), username: login().trim().toLowerCase(), password: password(), email: email().trim() } });
    }
  };

  return (
    <main class="auth" style={{ height: "100dvh" }}>
      <form class="auth-card" onSubmit={submit} aria-busy={busy()}>
        <header>
          <img src={config.logo} width="56" height="56" alt="" />
          <h1>
            <Switch>
              <Match when={secondFactor()}>Подтверждение входа</Match>
              <Match when={mode() === "login"}>С возвращением</Match>
              <Match when={true}>Создать аккаунт</Match>
            </Switch>
          </h1>
          <p>
            <Show when={secondFactor()} fallback={`${config.name} — открытый мессенджер для сообществ`}>
              Введите код в течение пяти минут после проверки пароля.
            </Show>
          </p>
        </header>

        <Show
          when={!secondFactor()}
          fallback={<SecondFactorField value={code()} onInput={setCode} busy={busy()} autofocus />}
        >
          <Show when={customInstance}>
            {/* There is no central server: a small «server» line, expanded only when needed. */}
            <Show
              when={editServer()}
              fallback={
                <div class="auth-server">
                  <span>Сервер</span>
                  <b title={base()}>{host()}</b>
                  <button type="button" disabled={busy()} onClick={() => setEditServer(true)}>Изменить</button>
                </div>
              }
            >
              <TextField label="Адрес сервера NeoShard" value={instance()} onInput={setInstance} autocomplete="url" placeholder="chat.example.ru" required autofocus />
              <p class="auth-hint">Центрального сервера нет: укажите свой или сервер друзей. Поднять свой можно одной командой — см. README проекта.</p>
            </Show>
          </Show>
          <TextField label={mode() === "login" ? "Имя пользователя или email" : "Имя пользователя"} value={login()} onInput={setLogin} autocomplete="username" required autofocus />
          <Show when={mode() === "register"}>
            <TextField label="Email (по желанию, если сервер отправляет письма)" type="email" value={email()} onInput={setEmail} autocomplete="email" />
          </Show>
          <TextField label={mode() === "login" ? "Пароль" : "Облачный пароль (8–128 символов)"} type="password" value={password()} onInput={setPassword} autocomplete={mode() === "login" ? "current-password" : "new-password"} required />
          <Show when={mode() === "register"}>
            <TextField label="Повторите пароль" type="password" value={repeat()} onInput={setRepeat} autocomplete="new-password" required />
            <OperatorNotice instance={base()} editing={editServer()} />
          </Show>
        </Show>

        <Show when={error()}>
          <div class="ns-error" role="alert">
            {error()}
          </div>
        </Show>

        <Button type="submit" loading={busy()}>
          {secondFactor() ? "Подтвердить" : mode() === "login" ? "Войти" : "Зарегистрироваться"}
        </Button>

        <div class="auth-switch">
          <Show when={!secondFactor()} fallback={
            <button type="button" disabled={busy()} onClick={() => core().send({ case: "logout", value: {} })}>Вернуться к входу</button>
          }>
            <Show when={mode() === "login"} fallback={<>Уже есть аккаунт? <button type="button" disabled={busy()} onClick={() => switchMode("login")}>Войти</button></>}>
              Нет аккаунта? <button type="button" disabled={busy()} onClick={() => switchMode("register")}>Зарегистрироваться</button>
            </Show>
          </Show>
        </div>
        <p class="auth-version">
          {config.name} {__APP_VERSION__}
          <Show when={FIXED_INSTANCE}> · {FIXED_INSTANCE.replace(/^https?:\/\//, "")}</Show>
        </p>
      </form>
    </main>
  );
}
