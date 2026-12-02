"use strict";
// Unit tests: node test/unit.test.js
// Requiring index.js must not start the action (main runs only as entry point).
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const indexJs = path.join(__dirname, "..", "index.js");
const { parseCfLog, parsePinggyLog, cfRetryDelayMs, startBackgroundProcess, stopBackgroundProcess } = require(indexJs);

function check(log, server, rateLimited, rateLimitLine) {
  assert.deepStrictEqual(parseCfLog(log), { server: server, rateLimited: rateLimited, rateLimitLine: rateLimitLine });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

function testParser() {
  // The 429 log seen on GitHub runners (cloudflared 2026.11.2)
  const line429 = "quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed";
  const log429 = [
    '{"level":"info","message":"Thank you for trying Cloudflare Tunnel.","time":"2026-12-02T04:35:07Z"}',
    '{"level":"info","message":"Requesting new quick Tunnel on trycloudflare.com...","time":"2026-12-02T04:35:07Z"}',
    line429,
  ].join("\n");
  check(log429, "", true, line429);

  // The request line alone is neither a URL nor a 429
  check(log429.split("\n").slice(0, 2).join("\n"), "", false, "");

  // URL in a JSON message, plain text with CRLF, JSON with escaped slashes
  check('{"level":"info","message":"|  https://abc-def.trycloudflare.com  |"}\n', "abc-def.trycloudflare.com", false, "");
  check("INF +----+\r\nINF |  https://x-y.trycloudflare.com  |\r\n", "x-y.trycloudflare.com", false, "");
  check('{"level":"info","message":"|  https:\\/\\/esc-host.trycloudflare.com  |"}\n', "esc-host.trycloudflare.com", false, "");

  // The first tunnel URL wins
  check("INF https://first-host.trycloudflare.com\nINF https://second-host.trycloudflare.com\n", "first-host.trycloudflare.com", false, "");

  // The provisioning API host and malformed hosts are not tunnels
  check('{"level":"error","error":"Post \\"https://api.trycloudflare.com/tunnel\\": dial tcp: i/o timeout","message":"failed to request quick Tunnel"}\n', "", false, "");
  const api429 = 'ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": 429 Too Many Requests';
  check(api429 + "\n", "", true, api429);
  check("ERR https://..trycloudflare.com and https://-x.trycloudflare.com\n", "", false, "");
  check("ERR https://API.trycloudflare.com then INF https://real-one.trycloudflare.com\n", "real-one.trycloudflare.com", false, "");

  // A URL and a 429 in one log: both are reported
  const okLine = "INF |  https://ok-host.trycloudflare.com  |";
  check(line429 + "\n" + okLine + "\n", "ok-host.trycloudflare.com", true, line429);
  check(okLine + "\n" + line429 + "\n", "ok-host.trycloudflare.com", true, line429);

  // Other statuses are not rate limiting; the match ignores case
  check("quick tunnel provisioning failed with status 500: internal\n", "", false, "");
  check("quick tunnel provisioning failed with status 4290: x\n", "", false, "");
  check('  {"status_code":"429 Too Many Requests"}  \r\n', "", true, '{"status_code":"429 Too Many Requests"}');
  check("  ERROR STATUS 429\r\n", "", true, "ERROR STATUS 429");

  // Only the first 429 line is kept, without CR, cut to 200 characters
  const long429 = "status 429: " + "x".repeat(300);
  check(long429 + "\n" + line429 + "\n", "", true, long429.slice(0, 200));
  check("a\rstatus 429 b\n", "", true, "astatus 429 b");

  // Empty and malformed input
  check("", "", false, "");
  check('{"message":42}\nnull\n{"message":', "", false, "");
}

function testPinggy() {
  // ssh output seen on GitHub runners on 2026-12-02
  const head = [
    "Warning: Permanently added '[a.pinggy.io]:443' (RSA) to the list of known hosts.",
    "Allocated port 2 for remote forward to 127.0.0.1:8899",
    "You are not authenticated.",
    "Your tunnel will expire in 60 minutes. Upgrade to Pinggy Pro to get unrestricted tunnels. https://dashboard.pinggy.io",
  ].join("\n");
  const http = head + "\nhttps://kvhhh-13-86-110-210.run.pinggy-free.link\nhttps://lhffk-13-86-110-210.free.pinggy.net\n";
  assert.strictEqual(parsePinggyLog(http, "http"), "kvhhh-13-86-110-210.run.pinggy-free.link");
  const tcp = head + "\ntcp://iyjib-172-149-48-162.run.pinggy-free.link:40243\n";
  assert.strictEqual(parsePinggyLog(tcp, "tcp"), "iyjib-172-149-48-162.run.pinggy-free.link:40243");

  // the older domain, and the .net alias alone
  assert.strictEqual(parsePinggyLog("http://rnxyz-1-2-3-4.a.pinggy.link\n", "http"), "rnxyz-1-2-3-4.a.pinggy.link");
  assert.strictEqual(parsePinggyLog("tcp://rnxyz-1-2-3-4.a.pinggy.link:41234\n", "tcp"), "rnxyz-1-2-3-4.a.pinggy.link:41234");
  assert.strictEqual(parsePinggyLog("https://lhffk.free.pinggy.net\r\n", "http"), "lhffk.free.pinggy.net");

  // the ssh host, the dashboard and a tcp address are not http tunnels
  assert.strictEqual(parsePinggyLog(head + "\n", "http"), "");
  assert.strictEqual(parsePinggyLog(tcp, "http"), "");
  assert.strictEqual(parsePinggyLog(http, "tcp"), "");
  assert.strictEqual(parsePinggyLog("", "tcp"), "");
}

function testDelays() {
  // 10s doubling to an 80s cap, plus [0, 10s) jitter
  assert.deepStrictEqual([1, 2, 3, 4, 5].map((n) => cfRetryDelayMs(n, 0)), [10000, 20000, 40000, 80000, 80000]);
  assert.deepStrictEqual([1, 2, 3, 4].map((n) => cfRetryDelayMs(n, 0.99999)), [19999, 29999, 49999, 89999]);
}

async function testProcesses() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cf-tunnel-test-"));
  try {
    const log = path.join(tmp, "cf.log");

    // A short-lived child: the old log is gone, its last stderr line is kept
    fs.writeFileSync(log, "stale status 429\n");
    const shortChild = startBackgroundProcess(process.execPath,
      ["-e", 'process.stderr.write("fresh status 429 line\\n"); process.exit(1);'], log);
    assert.ok(shortChild && shortChild.pid > 0);
    let content = "";
    for (let i = 0; i < 50 && !content.includes("fresh"); i++) {
      await sleep(200);
      content = fs.readFileSync(log, "utf8");
    }
    assert.ok(!content.includes("stale"), "the previous log survived: " + JSON.stringify(content));
    assert.ok(content.includes("fresh status 429 line"), "the child's last line was lost: " + JSON.stringify(content));

    // An exited child is not signalled again
    for (let i = 0; i < 50 && shortChild.exitCode === null; i++) {
      await sleep(100);
    }
    assert.notStrictEqual(shortChild.exitCode, null, "exit of the short-lived child was not seen");
    stopBackgroundProcess(shortChild);

    // A long-running child is stopped
    const longChild = startBackgroundProcess(process.execPath, ["-e", "setInterval(() => {}, 60000);"], path.join(tmp, "long.log"));
    await sleep(500);
    assert.ok(isAlive(longChild.pid), "the long-running child did not start");
    stopBackgroundProcess(longChild);
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      await sleep(100);
      alive = isAlive(longChild.pid);
    }
    assert.ok(!alive, "the long-running child was not stopped");

    // No child, no PID
    stopBackgroundProcess(null);
    stopBackgroundProcess({});
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      // a log may still be open on Windows for a moment
    }
  }
}

function testEntryPoint() {
  // Run directly, index.js starts the action: no port is an error
  const env = Object.assign({}, process.env);
  delete env.INPUT_PORT;
  delete env.GITHUB_OUTPUT;
  const cli = spawnSync(process.execPath, [indexJs], { env: env, encoding: "utf8", windowsHide: true });
  assert.notStrictEqual(cli.status, 0);
  assert.ok(cli.stdout.includes("No port !"), "main() did not run: " + cli.stdout);
}

(async () => {
  testParser();
  testPinggy();
  testDelays();
  testEntryPoint();
  await testProcesses();
  console.log("unit tests passed");
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
