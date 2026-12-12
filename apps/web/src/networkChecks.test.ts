import { afterEach, describe, expect, it, vi } from "vitest";

import { diagnose, voiceEndpoint, type Check, type CheckResult } from "./networkChecks";

const base = "https://chat.example";
const info = { api: base + "/api/v1", gateway: "wss://chat.example/gateway", media: { livekit: "wss://chat.example:7880" } };
function collect() {
  const values: Partial<Record<Check, CheckResult>> = {};
  return { values, report: (key: Check, value: CheckResult) => { values[key] = value; } };
}

afterEach(() => vi.unstubAllGlobals());

describe("voiceEndpoint", () => {
  it("replaces a remote server's localhost and preserves dedicated voice endpoints", () => {
    expect(voiceEndpoint(base, "ws://localhost:7990").href).toBe("wss://chat.example:7990/");
    expect(voiceEndpoint("http://192.168.1.4", "ws://[::1]:7880").href).toBe("ws://192.168.1.4:7880/");
    expect(voiceEndpoint(base, "wss://media.example/custom").href).toBe("wss://media.example/custom");
    expect(voiceEndpoint("http://localhost:8000", "ws://localhost:7880").port).toBe("7880");
  });
  it("rejects insecure, credentialed and non-WebSocket endpoints", () => {
    for (const url of ["ws://external.example", "wss://user@chat.example", "https://chat.example"]) {
      expect(() => voiceEndpoint(base, url)).toThrow();
    }
  });
});

describe("connection diagnostics", () => {
  it("keeps authenticated data out of probes and reports", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => info })
      .mockResolvedValueOnce({ ok: true, type: "basic" });
    vi.stubGlobal("fetch", fetcher);
    const { values, report } = collect();
    await diagnose(base, async () => ({ status: 200, body: { username: "secret" } }), report, new AbortController().signal);
    expect(values.api?.level).toBe("ok");
    expect(values.api?.ms).toBeGreaterThanOrEqual(0);
    expect(values.voice?.level).toBe("ok");
    expect(JSON.stringify(values)).not.toContain("secret");
    expect(fetcher.mock.calls[1][0]).toBe("https://chat.example:7880/");
    expect(fetcher.mock.calls[0][1].redirect).toBe("error");
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      mode: "no-cors", method: "HEAD", redirect: "follow", referrerPolicy: "no-referrer",
    });
    for (const [, init] of fetcher.mock.calls) expect(init.credentials).toBe("omit");
  });
  it("reports standalone defaults and an opaque LiveKit response separately from expired auth", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({
      ...info, gateway: "ws://localhost/gateway", media: { livekit: "ws://localhost:7880" },
    }) }).mockResolvedValueOnce({ ok: false, type: "opaque" });
    vi.stubGlobal("fetch", fetcher);
    const { values, report } = collect();
    await diagnose(base, async () => ({ status: 401 }), report, new AbortController().signal);
    expect(values.api?.detail).toContain("Войдите");
    expect(values.discovery?.level).toBe("warn");
    expect(values.voice?.level).toBe("warn");
    expect(fetcher.mock.calls[1][0]).toBe("https://chat.example:7880/");
  });
  it("times out without waiting for the core and skips voice if discovery fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const { values, report } = collect();
    await diagnose(base, () => new Promise<never>(() => {}), report, new AbortController().signal, 10);
    expect(values.api?.detail).toContain("ожидания");
    expect(values.discovery?.level).toBe("error");
    expect(values.voice?.level).toBe("warn");
  });
  it("never updates a closed diagnostics page", async () => {
    const controller = new AbortController();
    const { values, report } = collect();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => info }));
    const done = diagnose(base, async () => ({ status: 200 }), report, controller.signal);
    controller.abort();
    await done;
    expect(values).toEqual({});
  });
});
