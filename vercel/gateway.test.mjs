import { test } from "node:test";
import assert from "node:assert/strict";
import gateway from "./gateway.mjs";

test("the gateway preserves app credentials, query parameters and stream frames", async (t) => {
  process.env.TWIGGY_API_BASE = "https://api.example.org/genie/";
  const frame = "event: done\ndata: {}\n\n";
  const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.href, "https://api.example.org/genie/api/chat?x=1&x=2");
    assert.equal(init.headers.get("authorization"), "Bearer test");
    assert.equal(init.headers.get("mcp-protocol-version"), "2025-06-18");
    assert.equal(init.headers.has("cookie"), false);
    assert.equal(new TextDecoder().decode(init.body), "{}");
    return new Response(frame, {
      headers: {
        "Content-Type": "text/event-stream",
        "Set-Cookie": "origin-only=1",
      },
    });
  });
  const result = await gateway.fetch(
    new Request(
      "https://twiggy.example.org/api/gateway?route=api/chat&path=chat&x=1&x=2",
      {
        method: "POST",
        body: "{}",
        headers: {
          authorization: "Bearer test",
          cookie: "debug=1",
          "mcp-protocol-version": "2025-06-18",
        },
      },
    ),
  );
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(result.headers.has("set-cookie"), false);
  assert.equal(result.headers.get("content-type"), "text/event-stream");
  assert.match(result.headers.get("cache-control"), /no-store/);
  assert.equal(await result.text(), frame);
});

test("only application routes can reach the service", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", () => {
    throw new Error("unexpected request");
  });
  for (const path of [
    "/other",
    "/api/gateway?route=api/../admin",
    "/api/gateway?route=//other.example",
  ]) {
    const response = await gateway.fetch(
      new Request("https://twiggy.example.org" + path),
    );
    assert.equal(response.status, 404);
  }
  assert.equal(mock.mock.callCount(), 0);
});

test("MCP returns the original status for missing bearer credentials", async (t) => {
  process.env.TWIGGY_API_BASE = "https://api.example.org";
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url.href, "https://api.example.org/mcp");
    return Response.json({ detail: "Bearer token required" }, { status: 401 });
  });
  const response = await gateway.fetch(
    new Request("https://twiggy.example.org/mcp", { method: "POST" }),
  );
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("www-authenticate"), "Bearer");
});
