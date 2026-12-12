import type { Update } from "@neoshard/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  forwardToPlugins, inspectPlugin, listPlugins, removePlugin, retryPlugin,
  setPluginEnabled, startInstalledPlugins, stopAllPlugins,
} from "./host";
import { parseManifest, pluginUrl } from "./manifest";

const send = vi.fn();
vi.mock("../state", () => ({
  core: () => ({ send }),
  sid: String,
  state: { selection: { channel: "1" }, dms: {} },
}));

const url = "https://example.org/plugin.js";
const controller = new AbortController();
const check = () => inspectPlugin(url, controller.signal);
const manifest = { name: "Пример", version: "1.0", permissions: ["messages.read"] };
const download = vi.fn();

function publish(permissions = manifest.permissions, code = "A") {
  download.mockImplementation(async (path: string) =>
    new Response(path.endsWith(".json") ? JSON.stringify({ ...manifest, permissions }) : code));
}

beforeEach(() => {
  // jsdom has no SubtleCrypto. Different script bytes must still produce different pins.
  vi.stubGlobal("crypto", { subtle: { digest: async (_: string, bytes: Uint8Array) => new Uint8Array(32).fill(bytes[0]).buffer } });
  vi.stubGlobal("fetch", download);
  publish();
  startInstalledPlugins();
});

afterEach(() => {
  stopAllPlugins();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function sandbox() {
  const frame = await vi.waitFor(() => {
    const f = document.querySelector("iframe");
    if (!f?.contentWindow) throw new Error("Missing sandbox");
    return f;
  });
  const source = frame.contentWindow!;
  const post = vi.spyOn(source, "postMessage").mockImplementation(() => {});
  const emit = (type: string, origin = "null") =>
    window.dispatchEvent(new MessageEvent("message", { source, origin, data: { type, channelId: "9", content: "Hi" } }));
  emit("ready");
  emit("loaded");
  return { frame, post, emit };
}

describe("plugin approval", () => {
  it("normalizes legacy manifests and rejects invalid grants or misleading names", () => {
    expect(parseManifest({ name: " a " })).toEqual({ name: "a", version: "0.0.0", permissions: [] });
    expect(parseManifest({ ...manifest, permissions: ["messages.read", "messages.read"] })).toEqual(manifest);
    for (const permissions of [null, "messages.send", ["unknown"], [1]]) {
      expect(parseManifest({ ...manifest, permissions })).toBeNull();
    }
    expect(parseManifest({ ...manifest, version: 2 })).toBeNull();
    expect(parseManifest({ ...manifest, name: "a\u202eb" })).toBeNull();
    for (const input of ["http://example.org/p.js", "https://user@example.org/p.js", url + "?x=.js", url + "#x.js"]) {
      expect(pluginUrl(input)).toBeNull();
    }
  });

  it("waits for approval, ignores unauthorized sends, and replaces the frame when grants change", async () => {
    const proposal = await check();
    expect(listPlugins()).toHaveLength(0);
    expect(document.querySelector("iframe")).toBeNull();
    proposal!.approve();
    const first = await sandbox();
    expect(download).toHaveBeenCalledTimes(2);
    expect(first.frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(first.post).toHaveBeenCalledWith({ type: "load", code: "A" }, "*");
    expect(await check()).toBeNull();
    publish(["messages.send"]);
    const upgrade = await check();
    first.emit("send-message");
    expect(send).not.toHaveBeenCalled();
    expect(listPlugins()[0].manifest.permissions).toEqual(["messages.read"]);
    upgrade!.approve();
    expect(first.frame.isConnected).toBe(false);
    const second = await sandbox();
    first.emit("send-message");
    second.emit("send-message", "https://example.org");
    expect(send).not.toHaveBeenCalled();
    for (let i = 0; i < 6; i++) second.emit("send-message");
    expect(send).toHaveBeenCalledTimes(5);
    expect(listPlugins()[0].running).toBe(true);
  });

  it("never forwards encrypted events or events after a runtime failure", async () => {
    (await check())!.approve();
    const frame = await sandbox();
    const message = (encrypted: boolean) => ({
      kind: { case: "event", value: { kind: { case: "messageCreate", value: {
        id: 8n, channelId: 9n, content: "text", e2eePayload: new Uint8Array(encrypted ? 1 : 0),
      } } } },
    }) as unknown as Update;
    frame.post.mockClear();
    forwardToPlugins([message(true), message(false)]);
    expect(frame.post).toHaveBeenCalledTimes(1);
    frame.emit("error");
    expect(listPlugins()[0].error).toBeTruthy();
    expect(frame.frame.isConnected).toBe(false);
    forwardToPlugins([message(false)]);
    expect(frame.post).toHaveBeenCalledTimes(1);
  });

  it("preserves disabled state across reload and explicit update, and refuses stale approvals", async () => {
    (await check())!.approve();
    setPluginEnabled(url, false);
    stopAllPlugins();
    startInstalledPlugins();
    expect(download).toHaveBeenCalledTimes(2);
    publish([], "B");
    (await check())!.approve();
    expect(listPlugins()[0].enabled).toBe(false);
    expect(document.querySelector("iframe")).toBeNull();
    publish([], "C");
    const proposal = await check();
    removePlugin(url);
    expect(() => proposal!.approve()).toThrow();
    expect(listPlugins()).toHaveLength(0);
  });

  it("refuses changed scripts on restart and permits a retry after the pinned script returns", async () => {
    (await check())!.approve();
    stopAllPlugins();
    publish([], "B");
    startInstalledPlugins();
    await vi.waitFor(() => expect(listPlugins()[0].error).toMatch(/изменился/));
    expect(document.querySelector("iframe")).toBeNull();
    publish();
    retryPlugin(url);
    await sandbox();
    expect(listPlugins()[0].error).toBeUndefined();
  });

  it("ignores invalid storage and stops old startup tasks on logout", async () => {
    stopAllPlugins();
    const old = { url, sha256: "41".repeat(32), manifest };
    localStorage.setItem("neoshard.plugins", JSON.stringify([null, { ...old, enabled: 1 }, old]));
    startInstalledPlugins();
    expect(listPlugins()[0].enabled).toBe(true);
    stopAllPlugins();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector("iframe")).toBeNull();
  });
});
