import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("service worker never substitutes the web page for API responses", () => {
  const handlers = {};
  const self = {
    location: { origin: "https://leadops.webcarlos.dev" },
    addEventListener(name, handler) { handlers[name] = handler; },
  };
  runInNewContext(readFileSync(new URL("./public/sw.js", import.meta.url), "utf8"), { self, URL, Promise, fetch: () => Promise.resolve({}) });
  function intercepted(url, mode = "cors") {
    let handled = false;
    handlers.fetch({ request: { method: "GET", url, mode }, respondWith() { handled = true; } });
    return handled;
  }
  assert.equal(intercepted("https://lead-ops-ai-api.vercel.app/health"), false);
  assert.equal(intercepted("https://lead-ops-ai-api.vercel.app/v1/leads"), false);
  assert.equal(intercepted("https://leadops.webcarlos.dev/health"), false);
  assert.equal(intercepted("https://leadops.webcarlos.dev/", "navigate"), true);
});
