// Run only on user request. Discovery and the LiveKit probe never carry credentials.
// The authenticated API check is sent by the core, which owns the session token.
export type CheckResult = { level: "ok" | "warn" | "error"; detail: string; ms?: number };
export type Check = "api" | "discovery" | "voice";

function loopback(hostname: string): boolean {
  return /^(localhost\.?|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(hostname);
}

/** Preserve custom LiveKit paths and ports. Standalone can advertise its own localhost. */
export function voiceEndpoint(instance: string, advertised: string): URL {
  const base = new URL(instance);
  const target = new URL(advertised);
  if (!["ws:", "wss:"].includes(target.protocol) || target.username || target.password || target.hash) {
    throw new Error("Некорректный адрес голосового сервера");
  }
  if (loopback(target.hostname) && !loopback(base.hostname)) {
    target.hostname = base.hostname;
    if (base.protocol === "https:") target.protocol = "wss:";
  }
  if (base.protocol === "https:" && target.protocol !== "wss:") {
    throw new Error("Для HTTPS нужен защищённый адрес голосового сервера (wss)");
  }
  return target;
}

function instanceWarning(base: URL, api: string, gateway: string): boolean {
  const endpoints = [new URL(api), new URL(gateway)];
  if (!["http:", "https:"].includes(endpoints[0].protocol) || !["ws:", "wss:"].includes(endpoints[1].protocol)) {
    throw new Error("Некорректные адреса");
  }
  return endpoints.some((url) =>
    (loopback(url.hostname) && !loopback(base.hostname)) ||
    (base.protocol === "https:" && !["https:", "wss:"].includes(url.protocol)));
}

export async function diagnose(
  instance: string,
  request: () => Promise<{ status: number }>,
  report: (check: Check, result: CheckResult) => void,
  signal: AbortSignal,
  timeoutMs = 8000,
): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) return;
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  const options: RequestInit = {
    signal: controller.signal, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", redirect: "error",
  };
  const emit = (key: Check, result: CheckResult, start?: number) => {
    if (!signal.aborted) report(key, start === undefined ? result : { ...result, ms: Math.round(performance.now() - start) });
  };
  const failure = (detail: string): CheckResult => ({
    level: "error", detail: controller.signal.aborted ? "Время ожидания истекло" : detail,
  });
  const checkApi = async () => {
    const start = performance.now();
    try {
      // The core request may finish later. Never surface the user's profile in diagnostics.
      const timeout = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
      });
      const { status } = await Promise.race([request(), timeout]);
      if (status === 200) emit("api", { level: "ok", detail: "Сессия подтверждена" }, start);
      else if (status === 401) emit("api", failure("Сессия истекла. Войдите снова."));
      else emit("api", failure(status ? `Ошибка HTTP ${status}` : "Нет ответа. Проверьте сеть и доступ к API."));
    } catch {
      emit("api", failure("Не удалось связаться с API"));
    }
  };
  const checkServices = async () => {
    const start = performance.now();
    let livekit: unknown;
    try {
      const base = new URL(instance);
      const res = await fetch(instance.replace(/\/+$/, "") + "/.well-known/neoshard", options);
      if (!res.ok) throw new Error("discovery");
      const info = await res.json();
      const warning = instanceWarning(base, info.api, info.gateway);
      emit("discovery", warning
        ? { level: "warn", detail: "Сервер указывает локальный или незащищённый адрес. Проверьте домен и HTTPS." }
        : { level: "ok", detail: "Адреса API и шлюза получены" }, start);
      livekit = info.media?.livekit;
    } catch {
      emit("discovery", failure("Проверьте доступ к /.well-known/neoshard"));
      emit("voice", { level: "warn", detail: "Адрес голосового сервера неизвестен" });
      return;
    }
    if (!livekit) {
      emit("voice", { level: "warn", detail: "Голосовая связь не настроена" });
      return;
    }
    const voiceStart = performance.now();
    try {
      if (typeof livekit !== "string") throw new Error("bad address");
      const url = voiceEndpoint(instance, livekit);
      url.protocol = url.protocol === "wss:" ? "https:" : "http:";
      url.search = "";
      // LiveKit often has no CORS on its HTTP root. Opaque responses prove
      // reachability only, never that a media session can be established.
      // Browsers require redirect "follow" for cross-origin no-cors requests.
      const res = await fetch(url.href, { ...options, method: "HEAD", mode: "no-cors", redirect: "follow" });
      if (res.type === "opaque") emit("voice", { level: "warn", detail: "Узел отвечает. Статус скрыт браузером." }, voiceStart);
      else if (res.ok) emit("voice", { level: "ok", detail: "Узел сигнализации доступен" }, voiceStart);
      else emit("voice", failure(`Ошибка HTTP ${res.status}`));
    } catch {
      emit("voice", failure("Проверьте адрес LiveKit, порт и сертификат"));
    }
  };
  try {
    await Promise.all([checkApi(), checkServices()]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
