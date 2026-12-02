"use strict";
// Unit tests for the cf log parser and retry delays: node test/unit.test.js
// Requiring index.js must not start the action (main runs only as entry point).
const assert = require("assert");
const path = require("path");
const { parseCfLog, cfRetryDelayMs } = require(path.join(__dirname, "..", "index.js"));

function check(log, server, rateLimited, rateLimitLine) {
  assert.deepStrictEqual(parseCfLog(log), { server: server, rateLimited: rateLimited, rateLimitLine: rateLimitLine });
}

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

// URL in a JSON message, URL in plain text with CRLF
check('{"level":"info","message":"|  https://abc-def.trycloudflare.com  |"}\n', "abc-def.trycloudflare.com", false, "");
check("INF +----+\r\nINF |  https://x-y.trycloudflare.com  |\r\n", "x-y.trycloudflare.com", false, "");

// Other statuses are not rate limiting; "429 Too Many Requests" is
check("quick tunnel provisioning failed with status 500: internal\n", "", false, "");
check("quick tunnel provisioning failed with status 4290: x\n", "", false, "");
check('  {"status_code":"429 Too Many Requests"}  \r\n', "", true, '{"status_code":"429 Too Many Requests"}');

// Only the first 429 line is kept, cut to 200 characters
const long429 = "status 429: " + "x".repeat(300);
check(long429 + "\n" + line429 + "\n", "", true, long429.slice(0, 200));

// Empty and malformed input
check("", "", false, "");
check('{"message":42}\nnull\n{"message":', "", false, "");

// Backoff: 10s doubling to an 80s cap, plus [0, 10s) jitter
assert.deepStrictEqual([1, 2, 3, 4, 5].map((n) => cfRetryDelayMs(n, 0)), [10000, 20000, 40000, 80000, 80000]);
assert.deepStrictEqual([1, 2, 3, 4].map((n) => cfRetryDelayMs(n, 0.99999)), [19999, 29999, 49999, 89999]);

console.log("unit tests passed");
