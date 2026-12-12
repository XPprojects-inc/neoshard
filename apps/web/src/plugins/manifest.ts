// Plugin metadata and downloads are untrusted, even on an already approved URL.
export type PluginPermission = "messages.read" | "messages.send";

export interface PluginManifest {
  name: string;
  version: string;
  permissions: PluginPermission[];
}

const ALLOWED: PluginPermission[] = ["messages.read", "messages.send"];
const MAX_BYTES = 512 * 1024;

function validLabel(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value);
}

export function parseManifest(raw: unknown): PluginManifest | null {
  if (!raw || typeof raw !== "object") return null;
  // Older plugins may omit version or permissions. Explicit malformed values fail closed.
  const { name, version = "0.0.0", permissions = [] } = raw as Record<string, unknown>;
  if (!validLabel(name, 64) || !validLabel(version, 32)) return null;
  if (!Array.isArray(permissions) || !permissions.every((p) => ALLOWED.includes(p))) return null;
  return { name: name.trim(), version: version.trim(), permissions: ALLOWED.filter((p) => permissions.includes(p)) };
}

export function pluginUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !/^https:\/\//i.test(raw) || /[\s\\?#]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || !url.pathname.endsWith(".js")) return null;
    return url.href;
  } catch {
    return null;
  }
}

export async function sha256Hex(text: string): Promise<string> {
  if (!crypto.subtle) throw new Error("Для проверки плагина откройте NeoShard по HTTPS или на localhost.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function fetchText(url: string, signal: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(15_000);
  try {
    const res = await fetch(url, {
      signal: AbortSignal.any([signal, timeout]),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
    if (!res.ok) throw new Error(`Не удалось загрузить файл (HTTP ${res.status}).`);
    if (!res.body) throw new Error("Сервер вернул пустой файл.");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        void reader.cancel();
        throw new Error("Размер файла плагина превышает 512 КиБ.");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    if (!text.trim()) throw new Error("Сервер вернул пустой файл.");
    return text;
  } catch (error) {
    if (timeout.aborted) throw new Error("Сервер плагина не ответил за 15 секунд.");
    if (error instanceof TypeError) throw new Error("Не удалось загрузить плагин. Проверьте адрес и доступ по CORS.");
    throw error;
  }
}

export async function readManifest(url: string, signal: AbortSignal): Promise<PluginManifest> {
  const text = await fetchText(url.replace(/\.js$/, ".json"), signal);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Не удалось прочитать JSON манифеста.");
  }
  const manifest = parseManifest(raw);
  if (!manifest) throw new Error("Проверьте имя, версию и разрешения в манифесте плагина.");
  return manifest;
}
