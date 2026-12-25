// Keep the browser, REST and MCP clients on one origin. Only forward the
// application's own credentials and protocol headers to the commerce service.
const requestHeaders = [
  "accept",
  "authorization",
  "content-type",
  "mcp-protocol-version",
  "mcp-session-id",
  "last-event-id",
];
const responseHeaders = [
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "allow",
  "retry-after",
];

function pick(source, names) {
  const result = new Headers();
  for (const key of names) {
    if (source.has(key)) result.set(key, source.get(key));
  }
  return result;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path =
      url.pathname === "/api/gateway"
        ? "/" + (url.searchParams.get("route") || "")
        : url.pathname;
    if (
      !/^\/(?:health|mcp|api\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*)$/.test(path)
    ) {
      return Response.json({ detail: "Unknown route" }, { status: 404 });
    }
    const base = process.env.TWIGGY_API_BASE?.trim().replace(/\/+$/, "");
    if (!base?.startsWith("https://")) {
      return Response.json(
        { detail: "Missing commerce service" },
        { status: 503 },
      );
    }
    const upstream = new URL(base + path);
    url.searchParams.delete("route");
    // Vercel also sends the matched wildcard as a query parameter.
    // The menu and search tools only accept typed filter fields.
    url.searchParams.delete("path");
    upstream.search = url.search;
    const { method } = request;
    const body = ["GET", "HEAD"].includes(method)
      ? undefined
      : await request.arrayBuffer();
    try {
      const response = await fetch(upstream, {
        method,
        body,
        redirect: "error",
        signal: request.signal,
        headers: pick(request.headers, requestHeaders),
      });
      const headers = pick(response.headers, responseHeaders);
      headers.set("cache-control", "private, no-store, no-transform");
      if (response.status === 401) headers.set("www-authenticate", "Bearer");
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return Response.json(
        { detail: "Commerce service unavailable" },
        { status: 502 },
      );
    }
  },
};
