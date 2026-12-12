// Host-only operator tools for the root Docker Compose project. No HTTP listener.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { domainToASCII, fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const root = fileURLToPath(new URL("../../", import.meta.url));

export function domain(input) {
  const name = domainToASCII(input);
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!/^[\p{L}\p{N}.-]+$/u.test(input) || !/\.[a-z][a-z0-9-]*$/.test(name) ||
      name.length > 253 || !name.split(".").every((part) => label.test(part)) ||
      /\.(localhost|local|internal|test|invalid)$/.test(name)) {
    throw new Error("Укажите публичный домен без протокола, пути и порта.");
  }
  return name;
}

function port(value, used) {
  const n = Number(value);
  if (!/^\d{1,5}$/.test(value) || n < 1 || n > 65535) throw new Error("Нужен порт от 1 до 65535.");
  if (used.includes(n)) throw new Error("Порт " + n + " уже выбран для другой службы.");
  return n;
}

export async function setup(ask, print = console.log, directory = root) {
  const path = join(directory, ".env");
  if (existsSync(path)) throw new Error("Файл .env уже есть. Настройки не изменены. См. docs/standalone.md.");
  async function field(label, defaultValue, parse) {
    for (;;) {
      const answer = (await ask(label + (defaultValue ? " [" + defaultValue + "]" : "") + " > ")).trim();
      try {
        return parse(answer || defaultValue);
      } catch (e) {
        print(e.message);
      }
    }
  }

  print("NeoShard  •  Первый запуск\n1  На этом компьютере, HTTP\n2  В интернете, HTTPS с автоматическим сертификатом Caddy");
  const mode = await field("Способ подключения", "1", (s) => {
    if (s !== "1" && s !== "2") throw new Error("Выберите 1 или 2.");
    return s;
  });
  const local = mode === "1";
  const host = local ? "localhost" : await field("Домен (например, chat.example.ru)", "", domain);
  if (!local) print("Направьте DNS-запись A на сервер и откройте TCP 80 и 443 для Caddy.");
  const http = local ? await field("Порт HTTP", "80", (s) => port(s, [7881, 7882])) : 80;
  const voice = await field("Порт сигнализации голосовой связи", "7880", (s) =>
    port(s, [http, 7881, 7882, ...(local ? [] : [443])]));
  const origin = local ? "http://localhost" + (http === 80 ? "" : ":" + http) : "https://" + host;
  const config = [
    "NEOSHARD_DOMAIN=" + host,
    "NEOSHARD_HTTP_PORT=" + http,
    "NEOSHARD_HTTPS_PORT=" + (local ? "" : "443"),
    "NEOSHARD_VOICE_PORT=" + voice,
    "NEOSHARD_BIND_PREFIX=" + (local ? "127.0.0.1:" : ""),
  ];
  print("\nВеб-клиент  " + origin + "/app/");
  print("Голос       " + (local ? "ws://" : "wss://") + host + ":" + voice + "  ·  7881 TCP, 7882 UDP");
  print(local ? "Доступ только с этого компьютера." : "Публичный доступ. Регистрация открыта. До запуска укажите данные оператора и ссылку на политику в .env или закройте регистрацию через NEOSHARD_REGISTRATION_OPEN=false. См. docs/privacy.md.");
  if (!/^(да|д|yes|y)$/i.test((await ask("Записать .env? [д/Н] > ")).trim())) {
    print("Отменено. Файлы не изменены.");
    return;
  }
  writeFileSync(path, config.join("\n") + "\n", { flag: "wx", mode: 0o600 });
  print("Настройки сохранены. В корне проекта выполните docker compose up -d");
}

function docker(...args) {
  const result = spawnSync("docker", args, {
    cwd: root, encoding: "utf8", windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error?.code === "ENOENT") throw new Error("Установите Docker с Compose v2.");
  if (result.error || result.status !== 0) {
    throw new Error("Не удалось получить данные Docker. Проверьте docker compose ps и доступ к Docker.");
  }
  return result.stdout + (args[1] === "logs" ? "\n" + result.stderr : "");
}

// Compose versions return either an array or one JSON object per line.
function rows(output) {
  if (output.trimStart().startsWith("[")) return JSON.parse(output);
  return output.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));
}

export function errors(log) {
  const timestamp = (line) => line.match(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[.0-9]*Z/)?.[0] ?? "";
  return stripVTControlCharacters(log).split(/\r?\n/)
    .filter((line) => /\b(error|fatal|panic|panicked|failed|failure|exception|oom|critical)\b|ошибк/i.test(line))
    .sort((a, b) => timestamp(a).localeCompare(timestamp(b)))
    .slice(-10)
    .map((line) => line.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
      .replace(/(https?|postgres(?:ql)?|wss?):\/\/\S+/gi, "$1://…")
      .replace(/\b[\w-]*(?:authorization|bearer|cookie|password|secret(?:[_-]?key)?|token|api[_-]?key)\b.*/i, "[скрыто]")
      .slice(0, 240));
}

function statusLabel(service) {
  if (service.State === "exited") {
    if (service.Service === "secrets" && service.ExitCode === 0) return "готово";
    return "остановлен (" + service.ExitCode + ")";
  }
  const labels = {
    created: "создан", running: "запущен", paused: "на паузе", restarting: "перезапуск", dead: "сбой",
    healthy: "исправен", unhealthy: "сбой", starting: "проверка",
  };
  return [service.State, service.Health].filter(Boolean).map((s) => labels[s] ?? s).join(" · ");
}

export function status(run = docker) {
  const services = rows(run("compose", "ps", "--all", "--format", "json"));
  if (!services.length) return "Контейнеры не созданы. Выполните docker compose up -d";
  const ids = services.filter((s) => s.State === "running").map((s) => s.ID);
  const lines = ["NeoShard  •  Состояние служб  ·  " + new Date().toLocaleString("ru-RU")];
  let stats = [];
  if (ids.length) {
    // Never invoke unscoped docker stats, which would include unrelated projects.
    try {
      stats = rows(run("stats", "--no-stream", "--format", "{{json .}}", ...ids));
    } catch {
      lines.push("Нагрузка временно недоступна.");
    }
  }
  const header = (name, state, cpu, memory) =>
    name.padEnd(14) + state.padEnd(26) + cpu.padStart(8) + "   " + memory;
  lines.push("", header("Служба", "Состояние", "CPU", "Память"));
  for (const service of services) {
    const stat = stats.find((s) => s.Name === service.Name);
    lines.push(header(service.Service, statusLabel(service), stat?.CPUPerc || "—", stat?.MemUsage || "—"));
  }

  lines.push("", "Последние ошибки  ·  по 100 строк журнала каждой службы");
  try {
    const recent = errors(run("compose", "logs", "--no-color", "--timestamps", "--tail", "100"));
    lines.push(...(recent.length ? recent : ["В этом фрагменте ошибок нет."]));
  } catch {
    lines.push("Журналы временно недоступны.");
  }
  return lines.join("\n");
}

async function main(args) {
  if (args.join(" ") === "setup") {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const input = rl[Symbol.asyncIterator]();
    try {
      await setup(async (prompt) => {
        process.stdout.write(prompt);
        const line = await input.next();
        if (line.done) throw new Error("Ввод прерван. Файлы не изменены.");
        return line.value;
      });
    } finally {
      rl.close();
    }
  } else if (args.join(" ") === "status" || args.join(" ") === "status --watch") {
    const watch = args.includes("--watch");
    do {
      const screen = status();
      if (watch && process.stdout.isTTY) console.clear();
      console.log(screen);
      if (watch) {
        console.log("\nОбновление через 10 секунд  ·  Ctrl+C для выхода");
        await sleep(10_000);
      }
    } while (watch);
  } else {
    console.log("node deploy/standalone/admin.mjs setup\nnode deploy/standalone/admin.mjs status [--watch]");
    if (args.length && args[0] !== "--help") process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
