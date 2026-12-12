import { describe, expect, it } from "vitest";

import { createServerError } from "./AddServer";

describe("server creation errors", () => {
  it("distinguishes network errors, authentication, rate limiting and server failures", () => {
    expect(createServerError(0)).toContain("Нет ответа");
    expect(createServerError(401)).toContain("Войдите снова");
    expect(createServerError(429)).toContain("Попробуйте позже");
    expect(createServerError(503, "internal details")).toBe("Не удалось создать сервер (HTTP 503).");
  });

  it("explains known limits and avoids prompting another POST on an ambiguous response", () => {
    expect(createServerError(400, "guild limit reached (200)")).toContain("200");
    expect(createServerError(400, "name must be 1-100 characters")).toContain("100");
    expect(createServerError(201)).toContain("Проверьте список");
  });
});
