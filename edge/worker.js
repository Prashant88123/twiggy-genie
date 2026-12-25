const enc = new TextEncoder();
const json = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
async function digest(value) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(value)));
}
async function password(value, salt) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(value),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: enc.encode(salt),
      iterations: 100000,
    },
    key,
    256,
  );
  return hex(bits);
}
async function startSession(db, path, data) {
  let id = randomKey(16),
    email = null,
    pw = null;
  const login = path === "/api/login";
  if (path !== "/api/eval/token") {
    email = String(data.email ?? "")
      .trim()
      .toLowerCase();
    requireThat(
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
        email.length <= 254 &&
        typeof data.password === "string" &&
        data.password.length >= 8 &&
        data.password.length <= 128,
      "Enter email and a password of at least eight characters",
      422,
    );
    if (login) {
      const row = await db
        .prepare("SELECT id,pw FROM accounts WHERE email=?")
        .bind(email)
        .first();
      const [salt, expected] = row?.pw.split(":") || [randomKey(16), ""];
      const result = await password(data.password, salt);
      requireThat(row && expected === result, "Invalid credentials");
      id = row.id;
    } else {
      const salt = randomKey(16);
      pw = salt + ":" + (await password(data.password, salt));
    }
  }
  const token = randomKey(),
    ops = [];
  if (!login) {
    const profile = profileOf(path === "/api/signup" ? data.profile : data);
    const state = {
      profile,
      lines: {},
      revision: 0,
      orders: [],
      memory: {},
      approval: null,
      preview: null,
      invite: null,
    };
    ops.push(
      db
        .prepare("INSERT INTO accounts(id,email,pw,state) VALUES(?,?,?,?)")
        .bind(id, email, pw, JSON.stringify(state)),
    );
  }
  ops.push(
    db
      .prepare("INSERT INTO sessions(token,owner,expires) VALUES(?,?,?)")
      .bind(await digest(token), id, Date.now() + 86400000),
  );
  try {
    await db.batch(ops);
  } catch (e) {
    if (String(e).includes("UNIQUE"))
      throw new Problem("Email already registered");
    throw e;
  }
  return json({ token });
}
async function authenticate(db, request) {
  const token = (request.headers.get("authorization") || "").match(
    /^Bearer ([0-9a-f]{64})$/i,
  )?.[1];
  requireThat(token, "Valid bearer token required", 401);
  const hash = await digest(token);
  const row = await db
    .prepare(
      "SELECT a.id,a.state,a.version FROM sessions s JOIN accounts a ON s.owner=a.id WHERE s.token=? AND s.expires>?",
    )
    .bind(hash, Date.now())
    .first();
  requireThat(row, "Session expired", 401);
  return { ...row, hash, s: JSON.parse(row.state) };
}
// Commit all state transitions, including token redemption, with one version-checked write.
async function save(db, user) {
  const { s, id, version } = user;
  if (user.state === JSON.stringify(s)) return;
  const result = await db
    .prepare(
      "UPDATE accounts SET state=?,invite=?,version=version+1 WHERE id=? AND version=?",
    )
    .bind(JSON.stringify(s), s.invite?.key ?? null, id, version)
    .run();
  requireThat(
    result.meta.changes === 1,
    "A concurrent update changed this cart. Review and retry.",
  );
}
async function contribute(db, user, data) {
  const key = await digest(String(data.invite));
  const host = await db
    .prepare("SELECT id,version,state FROM accounts WHERE invite=?")
    .bind(key)
    .first();
  requireThat(host && host.id !== user.id, "Unavailable group invite");
  const target = JSON.parse(host.state),
    source = user.s;
  requireThat(
    target.invite?.until > Date.now() &&
      !target.invite.guests.includes(user.id),
    "Expired or already used invite",
  );
  const items = cart(source).items;
  requireThat(
    items.length && source.revision === data.revision,
    "Review your cart before sharing",
  );
  const merged = { ...target.lines };
  for (const d of items) merged[d.id] = (merged[d.id] || 0) + d.quantity;
  try {
    replaceCart(target, merged);
  } catch {
    throw new Problem(
      "Items conflict with the group budget, city or dietary restrictions.",
    );
  }
  target.invite.guests.push(user.id);
  replaceCart(source, {});
  // Both changes use the same precondition inside a single SQLite statement.
  const result = await db
    .prepare(
      "UPDATE accounts SET state=CASE id WHEN ? THEN ? ELSE ? END,invite=CASE id WHEN ? THEN NULL ELSE invite END,version=version+1 WHERE id IN (?,?) AND (SELECT COUNT(*) FROM accounts WHERE (id=? AND version=?) OR (id=? AND version=?))=2",
    )
    .bind(
      host.id,
      JSON.stringify(target),
      JSON.stringify(source),
      user.id,
      user.id,
      host.id,
      host.id,
      host.version,
      user.id,
      user.version,
    )
    .run();
  requireThat(result.meta.changes === 2, "Carts changed. Review and retry.");
  return json({ added: items.reduce((n, i) => n + i.quantity, 0) });
}
const sseHeaders = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
};
const frame = (kind, data) =>
  enc.encode("event: " + kind + "\ndata: " + JSON.stringify(data) + "\n\n");
function stream(list) {
  let i = 0;
  return new Response(
    new ReadableStream({
      async pull(controller) {
        if (i >= list.length) {
          controller.close();
          return;
        }
        const [k, data] = list[i++];
        if (k === "delta") await new Promise((done) => setTimeout(done, 20));
        controller.enqueue(frame(k, data));
      },
    }),
    { headers: sseHeaders },
  );
}
async function rpc(db, user, req) {
  const { id, method, params = {} } = req;
  const success = (result) => json({ jsonrpc: "2.0", id, result });
  if (method === "initialize")
    return success({
      protocolVersion: [
        "2026-07-28",
        "2025-11-25",
        "2025-06-18",
        "2025-03-26",
        "2024-11-05",
      ].includes(params.protocolVersion)
        ? params.protocolVersion
        : "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "Twiggy", version: "1.0.0" },
      instructions:
        "Show the preview and wait for explicit confirmation. Ask again on RECONFIRM_REQUIRED.",
    });
  if (method === "server/discover")
    return success({
      supportedVersions: [
        "2026-07-28",
        "2025-11-25",
        "2025-06-18",
        "2025-03-26",
      ],
      capabilities: { tools: {} },
    });
  if (method?.startsWith("notifications/"))
    return new Response(null, { status: 202 });
  if (method === "ping") return success({});
  if (method === "tools/list") return success({ tools: catalogue.tools });
  if (method !== "tools/call")
    return json({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Method not found" },
    });
  try {
    const data = tool(user.s, params.name, params.arguments || {});
    await save(db, user);
    return success({
      content: [{ type: "text", text: JSON.stringify(data) }],
      structuredContent: data,
      isError: false,
    });
  } catch (e) {
    if (!(e instanceof Problem)) throw e;
    return success({
      content: [{ type: "text", text: e.message }],
      isError: true,
    });
  }
}
function queryParams(url) {
  const f = Object.fromEntries(url.searchParams);
  for (const k of [
    "max_eta",
    "max_price",
    "min_spice",
    "max_spice",
    "min_rating",
  ])
    if (k in f) f[k] = Number(f[k]);
  if ("veg_only" in f) f.veg_only = ["true", "1"].includes(f.veg_only);
  if ("exclude_allergens" in f)
    f.exclude_allergens = url.searchParams.getAll("exclude_allergens");
  return f;
}
async function route(request, db) {
  const url = new URL(request.url),
    // Sites reserves the origin's /mcp for its OAuth integration.
    // Mount the complete application at /genie for app-issued bearer tokens.
    path = url.pathname.replace(/^\/genie(?:\/|$)/, "/"),
    method = request.method;
  if (method === "GET" && Object.hasOwn(assets, path)) {
    const [mime, base64] = assets[path],
      raw = atob(base64);
    const binary = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) binary[i] = raw.charCodeAt(i);
    return new Response(binary, {
      headers: {
        "Content-Type": mime,
        "Cache-Control": path === "/" ? "no-cache" : "public, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  if (path === "/health")
    return json({ restaurants: restaurants.size, dishes: dishes.size });
  if (!path.startsWith("/api/") && path !== "/mcp")
    throw new Problem("Not found", 404);
  let data = {};
  if (["POST", "PUT"].includes(method)) {
    const raw = await request.text();
    requireThat(raw.length < 65536, "Request too large", 413);
    try {
      data = JSON.parse(raw || "{}");
    } catch {
      throw new Problem("Invalid JSON", 400);
    }
    requireThat(
      data && typeof data === "object" && !Array.isArray(data),
      "Expected JSON object",
      400,
    );
  }
  if (
    method === "POST" &&
    ["/api/login", "/api/signup", "/api/eval/token"].includes(path)
  )
    return startSession(db, path, data);
  const user = await authenticate(db, request),
    s = user.s;
  if (path === "/mcp" || path === "/api/mcp") {
    if (method !== "POST")
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    return rpc(db, user, data);
  }
  const run = (name, args) => tool(s, name, args);
  const key = method + " " + path;
  let result;
  switch (key) {
    case "POST /api/logout":
      await db
        .prepare("DELETE FROM sessions WHERE token=?")
        .bind(user.hash)
        .run();
      return json({ ok: true });
    case "GET /api/profile":
      return json(s.profile);
    case "PUT /api/profile":
      s.profile = profileOf(data);
      try {
        replaceCart(s, s.lines);
      } catch {
        replaceCart(s, {});
      }
      s.invite = null;
      s.memory = {};
      result = s.profile;
      break;
    case "POST /api/group": {
      const invite = randomKey(16);
      s.invite = {
        key: await digest(invite),
        until: Date.now() + 1800000,
        guests: [],
      };
      result = { invite };
      break;
    }
    case "DELETE /api/group":
      s.invite = null;
      result = { ok: true };
      break;
    case "POST /api/group/contribute":
      return contribute(db, user, data);
    case "GET /api/restaurants":
      result = run("search_restaurants", queryParams(url));
      break;
    case "GET /api/cart":
      result = run("view_cart");
      break;
    case "POST /api/cart":
      result = run("add_to_cart", data);
      break;
    case "GET /api/orders":
      result = run("list_orders");
      break;
    case "POST /api/orders":
      result = run("place_order", data);
      break;
    case "POST /api/orders/preview":
      result = run("preview_order");
      break;
    case "POST /api/chat": {
      requireThat(
        typeof data.text === "string" &&
          data.text.trim() &&
          data.text.length <= 800,
        "Invalid message",
        422,
      );
      const events = chat(s, data.text);
      await save(db, user);
      return stream(events);
    }
    case "GET /api/events":
      return stream([
        [
          "update",
          {
            orders: s.orders.map((o) => [o.order_id, current(o).status]),
            revision: s.revision,
          },
        ],
      ]);
    default: {
      let match = path.match(/^\/api\/restaurants\/(R\d{3})\/menu$/);
      if (match && method === "GET")
        result = run("get_menu", {
          ...queryParams(url),
          restaurant_id: match[1],
        });
      else {
        match = path.match(/^\/api\/orders\/([A-Za-z0-9]+)(\/cancel)?$/);
        requireThat(
          match && method === (match[2] ? "POST" : "GET"),
          "Not found",
          404,
        );
        result = run(match[2] ? "cancel_order" : "track_order", {
          order_id: match[1],
        });
      }
    }
  }
  await save(db, user);
  return json(result);
}
export default {
  async fetch(request, env) {
    try {
      return await route(request, env.DB);
    } catch (e) {
      if (e instanceof Problem) return json({ detail: e.message }, e.code);
      console.error(
        "Unexpected error",
        e.name,
        String(e.message).slice(0, 150),
      );
      return json(
        { detail: "Unable to process this request. Please retry." },
        500,
      );
    }
  },
};
