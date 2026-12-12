import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchNotice, noticeFrom } from "./privacy";

afterEach(() => vi.unstubAllGlobals());

describe("instance privacy information", () => {
  it("supports older instances and only displays public HTTPS policies", () => {
    expect(noticeFrom(undefined)).toEqual({});
    const url = "https://chat.example/privacy";
    const notice = noticeFrom({ operator: " Example ", contact: "help@example.org", url });
    expect(notice.operator).toBe("Example");
    expect(notice.contact).toBe("help@example.org");
    expect(notice.policy?.href).toBe(url);
    for (const unsafe of ["javascript:alert(1)", "//example.org", "https://user@example.org", url + "?token=secret", "http://example.org"]) {
      expect(noticeFrom({ url: unsafe }).policy).toBeUndefined();
    }
    expect(noticeFrom({ contact: "a\u202eb" }).contact).toBeUndefined();
  });

  it("sends no registration data or credentials and does not follow redirects", async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ privacy: { operator: "Example" } }) });
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    expect((await fetchNotice("https://chat.example/", signal)).operator).toBe("Example");
    expect(fetcher).toHaveBeenCalledWith("https://chat.example/.well-known/neoshard", {
      credentials: "omit", signal, cache: "no-store", referrerPolicy: "no-referrer", redirect: "error",
    });
    for (const url of ["https://user@chat.example", "ftp://example.org", "https://chat.example/?q=test"]) {
      await expect(fetchNotice(url, signal)).rejects.toThrow();
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
