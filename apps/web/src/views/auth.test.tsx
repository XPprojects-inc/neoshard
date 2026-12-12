import { AuthPhase, create, UserSchema } from "@neoshard/core";
import { instantAnimator, setAnimator } from "@neoshard/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, resetForTests, setState, state } from "../state";
import { Auth, newPasswordError } from "./Auth";
import { SettingsModal } from "./Settings";

const send = vi.fn();
vi.mock("../state", async (importOriginal) => ({
  ...await importOriginal<typeof import("../state")>(),
  api: vi.fn(),
  core: () => ({ send }),
}));

beforeEach(() => {
  vi.stubGlobal("__APP_VERSION__", "test");
  setAnimator(instantAnimator.element, instantAnimator.value);
  resetForTests();
});

afterEach(() => {
  cleanup();
  setAnimator();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const input = (label: string, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });

describe("account credentials", () => {
  it("counts Unicode characters and checks exact confirmation without trimming", () => {
    const password = "😀".repeat(8);
    expect(newPasswordError(password, password)).toBe("");
    expect(newPasswordError(password.slice(2), password.slice(2))).toContain("8");
    expect(newPasswordError("a".repeat(129), "a".repeat(129))).toContain("128");
    expect(newPasswordError(" 1234567", "1234567")).toContain("не совпадают");
  });

  it("accepts a lettered backup code and lets users abandon an expired challenge", () => {
    setState("auth", { phase: AuthPhase.MFA_REQUIRED, error: "" });
    render(() => <Auth />);
    click("Использовать резервный код");
    const field = screen.getByLabelText("Одноразовый резервный код");
    expect(field.getAttribute("inputmode")).toBe("text");
    fireEvent.input(field, { target: { value: " abcd-1234 " } });
    click("Подтвердить");
    expect(send).toHaveBeenCalledWith({ case: "mfa", value: { code: "abcd-1234" } });
    setState("auth", { phase: AuthPhase.PENDING, error: "" });
    expect(screen.queryByLabelText("Пароль")).toBeNull();
    setState("auth", { phase: AuthPhase.MFA_REQUIRED, error: "invalid" });
    click("Вернуться к входу");
    expect(send).toHaveBeenLastCalledWith({ case: "logout", value: {} });
  });

  it("reflects confirmed 2FA changes only, and requires both factors before disabling", async () => {
    setState("me", create(UserSchema, { id: 5n, username: "test" }));
    const request = vi.mocked(api);
    request.mockResolvedValueOnce({ status: 200, body: { secret: "KEY" } })
      .mockResolvedValueOnce({ status: 200, body: { backup_codes: ["abcd-1234"] } })
      .mockResolvedValueOnce({ status: 401, body: null })
      .mockResolvedValueOnce({ status: 204, body: null });
    render(() => <SettingsModal open initial="security" onClose={() => {}} />);
    click("Настроить приложение-аутентификатор");
    await screen.findByText("KEY");
    input("Код из приложения", "123456");
    input("Облачный пароль", "first secret");
    click("Включить 2FA");
    await screen.findByText("abcd-1234");
    expect(state.me?.mfaEnabled).toBe(true);
    click("Коды сохранены");
    click("Отключить 2FA");
    input("Облачный пароль", "first secret");
    click("Отключить защиту");
    expect(request).toHaveBeenCalledTimes(2);
    input("Код из приложения-аутентификатора", "111111");
    click("Отключить защиту");
    await waitFor(() => expect((screen.getByLabelText("Код из приложения-аутентификатора") as HTMLInputElement).value).toBe(""));
    expect(state.me?.mfaEnabled).toBe(true);
    click("Использовать резервный код");
    input("Одноразовый резервный код", "abcd-1234");
    click("Отключить защиту");
    await waitFor(() => expect(state.me?.mfaEnabled).toBe(false));
    expect(request).toHaveBeenLastCalledWith("POST", "/auth/mfa/totp/disable", { code: "abcd-1234", password: "first secret" });
  });
});
