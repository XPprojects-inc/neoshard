export interface Notice {
  operator?: string;
  contact?: string;
  policy?: URL;
}

function publicText(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const text = value.trim();
  if (text && text.length <= 254 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text)) return text;
}

/** Discovery is controlled by the selected server. Untrusted values stay plain text. */
export function noticeFrom(value: unknown): Notice {
  if (!value || typeof value !== "object") return {};
  const data = value as Record<string, unknown>;
  const notice: Notice = { operator: publicText(data.operator), contact: publicText(data.contact) };
  if (typeof data.url === "string" && data.url.length <= 2048) {
    try {
      const url = new URL(data.url);
      if (url.protocol === "https:" && !url.username && !url.password && !url.search) notice.policy = url;
    } catch { /* Older servers may not have a public policy. */ }
  }
  return notice;
}

export async function fetchNotice(instance: string, signal: AbortSignal): Promise<Notice> {
  const url = new URL(instance);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Invalid instance");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/.well-known/neoshard";
  const res = await fetch(url.href, {
    signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store",
  });
  if (!res.ok) throw new Error("Discovery unavailable");
  return noticeFrom((await res.json())?.privacy);
}
