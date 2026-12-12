import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { domain, errors, setup, status } from "./admin.mjs";

function wizard(t) {
  const dir = mkdtempSync(join(tmpdir(), "neoshard-wizard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, ".env");
  const output = [];
  return {
    path,
    output,
    read: () => readFileSync(path, "utf8"),
    run: (...answers) => setup(() => {
      assert.ok(answers.length, "unexpected prompt");
      return answers.shift();
    }, (line) => output.push(line), dir),
  };
}

test("local setup limits published ports to this computer and leaves 443 free", async (t) => {
  const local = wizard(t);
  await local.run("", "", "", "да");
  assert.match(local.read(), /^NEOSHARD_BIND_PREFIX=127\.0\.0\.1:$/m);
  assert.match(local.read(), /^NEOSHARD_HTTPS_PORT=$/m);
  assert.match(local.output.join("\n"), /http:\/\/localhost\/app\//);
});

test("re-prompts for invalid or conflicting HTTP, voice and media ports", async (t) => {
  const local = wizard(t);
  await local.run("1", "0", "65536", "7881", "8080", "7882", "8080", "9898", "д");
  assert.match(local.read(), /^NEOSHARD_HTTP_PORT=8080$/m);
  assert.match(local.read(), /^NEOSHARD_VOICE_PORT=9898$/m);
  assert.match(local.output.join("\n"), /http:\/\/localhost:8080\/app\//);
});

test("HTTPS uses the normalized domain, standard Caddy ports and public bindings", async (t) => {
  const web = wizard(t);
  await web.run("2", "https://wrong", "Chat.Example.org", "443", "80", "9000", "y");
  assert.match(web.read(), /^NEOSHARD_DOMAIN=chat\.example\.org$/m);
  assert.match(web.read(), /^NEOSHARD_HTTPS_PORT=443$/m);
  assert.match(web.read(), /^NEOSHARD_BIND_PREFIX=$/m);
  assert.match(web.output.join("\n"), /https:\/\/chat\.example\.org\/app\//);
  assert.match(web.output.join("\n"), /wss:\/\/chat\.example\.org:9000/);
});

test("allows IDNs, refuses non-domains and injected settings", () => {
  assert.equal(domain("пример.рф"), "xn--e1afmkfd.xn--p1ai");
  for (const value of ["", "localhost", "chat.local", "127.0.0.1", "foo..org", "-foo.org",
    "example.org/path", "example.org:8080", "admin@example.org", "foo.org\nVAR=1", "foo.org$VARIABLE"]) {
    assert.throws(() => domain(value), /домен/);
  }
});

test("declining is the default and setup won't overwrite an existing .env", async (t) => {
  const env = wizard(t);
  await env.run("", "", "", "");
  assert.equal(existsSync(env.path), false);
  writeFileSync(env.path, "EXISTING=yes");
  await assert.rejects(env.run(), /уже есть/);
  assert.equal(env.read(), "EXISTING=yes");
});

const server = { Service: "server", Name: "demo-server", ID: "abc", State: "running", Health: "healthy" };
const init = { Service: "secrets", Name: "demo-secrets", ID: "def", State: "exited", ExitCode: 0 };

test("dashboard scopes stats to running project containers and merges logs", () => {
  const calls = [];
  const screen = status((...args) => {
    calls.push(args);
    if (args[1] === "ps") return [server, init].map((s) => JSON.stringify(s)).join("\n");
    if (args[0] === "stats") return JSON.stringify({ Name: server.Name, CPUPerc: "2.3%", MemUsage: "14MiB / 4GiB" });
    return "server | INFO started\nserver | ERROR network down";
  });
  assert.deepEqual(calls[1], ["stats", "--no-stream", "--format", "{{json .}}", "abc"]);
  assert.match(screen, /server +запущен · исправен +2\.3% +14MiB/);
  assert.match(screen, /secrets +готово/);
  assert.match(screen, /ERROR network down/);
  assert.doesNotMatch(screen, /INFO started/);
});

test("empty or stopped project never asks Docker for host-wide stats", () => {
  const commands = [];
  const run = (rows) => status((...args) => {
    commands.push(args[0]);
    return args[1] === "ps" ? JSON.stringify(rows) : "";
  });
  assert.match(run([]), /не созданы/);
  assert.match(run([{ ...server, State: "exited", ExitCode: 1 }]), /остановлен \(1\)/);
  assert.equal(commands.includes("stats"), false);
});

test("missing metrics and logs do not hide service failures", () => {
  const screen = status((...args) => {
    if (args[1] === "ps") return JSON.stringify([{ ...server, Health: "unhealthy" }]);
    throw new Error("unavailable");
  });
  assert.match(screen, /запущен · сбой/);
  assert.match(screen, /Нагрузка временно недоступна/);
  assert.match(screen, /Журналы временно недоступны/);
});

test("displays ten latest errors, stripping common credentials and terminal escapes", () => {
  const masked = errors([
    "\x1b[31mERROR\x1b[0m postgres://user:hunter2@db/neo",
    'server | {"level":"ERROR","token":"hunter2"}',
    "FATAL authorization: Bearer hunter2", "failed DB_PASSWORD=hunter2", "panic secret_key=hunter2",
  ].join("\n"));
  assert.equal(masked.length, 5);
  assert.doesNotMatch(masked.join(""), /hunter2|\x1b/);
  const recent = errors(Array.from({ length: 11 }, (_, i) =>
    "server | 2026-01-01T10:00:" + String(10 - i).padStart(2, "0") + "Z ERROR").join("\n"));
  assert.equal(recent.length, 10);
  assert.match(recent[0], /:01Z/);
});

test("Docker Compose renders default, loopback and HTTPS port mappings", async (t) => {
  if (spawnSync("docker", ["compose", "version"]).status !== 0) return t.skip("Docker Compose not installed");
  const local = wizard(t), web = wizard(t), defaults = wizard(t);
  await local.run("1", "8181", "9000", "д");
  await web.run("2", "chat.example.org", "", "д");
  writeFileSync(defaults.path, "");
  function render(file) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("NEOSHARD_")));
    const result = spawnSync("docker", ["compose", "--env-file", file, "config", "--format", "json"], {
      cwd: new URL("../../", import.meta.url), encoding: "utf8", windowsHide: true, env,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).services;
  }
  const a = render(local.path);
  assert.ok([...a.caddy.ports, ...a.livekit.ports].every((p) => p.host_ip === "127.0.0.1"));
  assert.equal(a.caddy.ports.find((p) => p.target === 80).published, "8181");
  assert.equal(a.caddy.ports.find((p) => p.target === 7880).published, "9000");
  assert.equal(a.server.environment.NEOSHARD_VOICE_PORT, "9000");
  for (const file of [web.path, defaults.path]) {
    const b = render(file);
    assert.ok([...b.caddy.ports, ...b.livekit.ports].every((p) => !p.host_ip));
    assert.equal(b.caddy.ports.find((p) => p.target === 443).published, "443");
  }
});
