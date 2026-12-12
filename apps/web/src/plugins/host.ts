// Client plugins (ADR-0015). Only the host sees the core. Each running plugin
// gets one opaque-origin frame, a pinned script and its last approved grants.
import type { Update } from "@neoshard/core";

import { core, sid, state } from "../state";
import { fetchText, parseManifest, pluginUrl, readManifest, sha256Hex, type PluginManifest } from "./manifest";

export { parseManifest, sha256Hex, type PluginManifest, type PluginPermission } from "./manifest";

interface Installed {
  url: string;
  sha256: string;
  manifest: PluginManifest;
  enabled: boolean;
}

interface Instance {
  plugin: Installed;
  controller: AbortController;
  frame?: HTMLIFrameElement;
  timer?: number;
  code?: string;
  loaded: boolean;
  sent: number[];
}

const KEY = "neoshard.plugins";
const instances = new Map<string, Instance>();
const failures = new Map<string, { plugin: Installed; error: string }>();
const subscribers = new Set<() => void>();
let session: AbortController | undefined;

export function observePlugins(fn: () => void): () => void {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

function notify() {
  for (const fn of subscribers) fn();
}

function installed(): Installed[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const items = new Map<string, Installed>();
    for (const item of raw) {
      const url = pluginUrl(item?.url);
      const manifest = parseManifest(item?.manifest);
      if (!url || !manifest || typeof item.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(item.sha256)) continue;
      if (item.enabled !== undefined && typeof item.enabled !== "boolean") continue;
      // Before the switch was introduced all installed plugins ran on login.
      items.set(url, { url, sha256: item.sha256, manifest, enabled: item.enabled ?? true });
    }
    return [...items.values()];
  } catch {
    return [];
  }
}

export function listPlugins() {
  return installed().map((p) => ({
    ...p,
    error: failures.get(p.url)?.error,
    running: instances.get(p.url)?.loaded ?? false,
  }));
}

function save(items: Installed[], reviewed?: { url: string; code: string }) {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    throw new Error("Не удалось сохранить плагины. Проверьте доступ к локальному хранилищу.");
  }
  sync(reviewed);
}

function same(a?: Installed, b?: Installed): boolean {
  // Both objects have been normalized, including permission order.
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Nothing is persisted or executed until the user approves the exact bytes reviewed. */
export async function inspectPlugin(input: string, signal: AbortSignal) {
  const url = pluginUrl(input.trim());
  if (!url) throw new Error("Нужна прямая HTTPS-ссылка на файл .js без параметров.");
  const current = session;
  if (!current) throw new Error("Для установки плагина войдите в NeoShard.");
  const previous = installed().find((p) => p.url === url);
  const scope = AbortSignal.any([signal, current.signal]);
  const manifest = await readManifest(url, scope);
  const code = await fetchText(url, scope);
  const sha256 = await sha256Hex(code);
  const next = { url, sha256, manifest, enabled: previous?.enabled ?? true };
  scope.throwIfAborted();
  if (same(previous, next)) return null;
  return {
    previous,
    next,
    approve() {
      const list = installed();
      if (scope.aborted || !same(previous, list.find((p) => p.url === url))) {
        throw new Error("Список плагинов изменился. Проверьте обновление ещё раз.");
      }
      const updated = previous ? list.map((p) => p.url === url ? next : p) : [...list, next];
      // Pass the reviewed script directly to the new frame. A second download
      // could serve different content between approval and startup.
      save(updated, { url, code });
    },
  };
}

export type PluginReview = NonNullable<Awaited<ReturnType<typeof inspectPlugin>>>;

export function setPluginEnabled(url: string, enabled: boolean) {
  save(installed().map((p) => p.url === url ? { ...p, enabled } : p));
}

export function removePlugin(url: string) {
  save(installed().filter((p) => p.url !== url));
}

export function retryPlugin(url: string) {
  if (failures.delete(url)) sync();
}

function stop(url: string) {
  failures.delete(url);
  const entry = instances.get(url);
  if (!entry) return;
  instances.delete(url);
  entry.controller.abort();
  clearTimeout(entry.timer);
  entry.frame?.remove();
}

function fail(entry: Instance, error: string) {
  if (entry.controller.signal.aborted) return;
  stop(entry.plugin.url);
  failures.set(entry.plugin.url, { plugin: entry.plugin, error });
  notify();
}

async function start(plugin: Installed, preloaded?: string) {
  const entry: Instance = { plugin, controller: new AbortController(), loaded: false, sent: [] };
  instances.set(plugin.url, entry);
  const { signal } = entry.controller;
  try {
    const code = preloaded ?? await fetchText(plugin.url, signal);
    const digest = await sha256Hex(code);
    if (signal.aborted) return;
    if (digest !== plugin.sha256) {
      fail(entry, "Код изменился. Проверьте обновление перед запуском.");
      return;
    }
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("aria-hidden", "true");
    frame.style.display = "none";
    frame.src = `${import.meta.env.BASE_URL}plugin-sandbox.html`;
    entry.frame = frame;
    entry.code = code;
    entry.timer = window.setTimeout(() => fail(entry, "Песочница не ответила за 10 секунд."), 10_000);
    document.body.append(frame);
  } catch (error) {
    fail(entry, error instanceof Error ? error.message : "Не удалось запустить плагин.");
  }
}

/** Reconcile changes in this window and other tabs. Disabled plugins are never downloaded. */
function sync(reviewed?: { url: string; code: string }) {
  const items = installed().filter((p) => p.enabled);
  const enabled = new Map(items.map((p) => [p.url, p]));
  for (const [url, entry] of instances) {
    if (!same(entry.plugin, enabled.get(url))) stop(url);
  }
  for (const [url, failure] of failures) {
    if (!same(failure.plugin, enabled.get(url))) failures.delete(url);
  }
  if (session) {
    for (const p of items) {
      if (!instances.has(p.url) && !failures.has(p.url)) void start(p, p.url === reviewed?.url ? reviewed.code : undefined);
    }
  }
  notify();
}

export function startInstalledPlugins(): void {
  if (session) return;
  session = new AbortController();
  const { signal } = session;
  window.addEventListener("message", onMessage, { signal });
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) sync();
  }, { signal });
  sync();
}

export function stopAllPlugins(): void {
  session?.abort();
  session = undefined;
  for (const url of instances.keys()) stop(url);
  failures.clear();
  notify();
}

function onMessage(e: MessageEvent) {
  if (!e.source || e.origin !== "null" || !e.data || typeof e.data !== "object") return;
  const entry = [...instances.values()].find((r) => r.frame?.contentWindow === e.source);
  if (!entry) return;
  const msg = e.data;
  if (msg.type === "ready" && entry.code !== undefined) {
    entry.frame!.contentWindow!.postMessage({ type: "load", code: entry.code }, "*");
    delete entry.code;
    return;
  }
  if (entry.code !== undefined) return;
  if (msg.type === "loaded" && !entry.loaded) {
    clearTimeout(entry.timer);
    entry.loaded = true;
    notify();
  } else if (msg.type === "error") {
    fail(entry, entry.loaded ? "Плагин остановлен из-за ошибки." : "Ошибка в коде плагина при запуске.");
  } else if (entry.loaded && msg.type === "send-message" && entry.plugin.manifest.permissions.includes("messages.send")) {
    const now = Date.now();
    entry.sent = entry.sent.filter((t) => now - t < 10_000);
    if (entry.sent.length >= 5 || typeof msg.content !== "string" || !msg.content.trim()) return;
    const cid = msg.channelId || state.selection.channel;
    if (typeof cid !== "string" || !/^[1-9]\d{0,19}$/.test(cid) || BigInt(cid) > 0xffff_ffff_ffff_ffffn) return;
    entry.sent.push(now);
    core().send({ case: "sendMessage", value: { channelId: BigInt(cid), content: msg.content, replyToId: 0n } });
  }
}

/** Only deliver new messages. Never expose decrypted messages or attachment keys. */
export function forwardToPlugins(updates: Update[]): void {
  if (!instances.size) return;
  for (const u of updates) {
    if (u.kind.case !== "event" || u.kind.value.kind.case !== "messageCreate") continue;
    const m = u.kind.value.kind.value;
    const channelId = sid(m.channelId);
    if (m.e2eePayload.length || state.dms[channelId]?.e2ee) continue;
    const payload = { type: "message", id: sid(m.id), channelId, author: m.author?.username ?? "", content: m.content };
    for (const entry of instances.values()) {
      if (entry.loaded && entry.plugin.manifest.permissions.includes("messages.read")) {
        entry.frame?.contentWindow?.postMessage(payload, "*");
      }
    }
  }
}
