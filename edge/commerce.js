// Shared by the HTTP handlers, JSON-RPC tools and the chat planner.
const cities = {
  Bengaluru: [12.9716, 77.5946],
  Delhi: [28.6139, 77.209],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
  Mumbai: [19.076, 72.8777],
  Hyderabad: [17.385, 78.4867],
};
const restaurants = new Map(catalogue.restaurants.map((r) => [r.id, r]));
const dishes = new Map(catalogue.dishes.map((d) => [d.id, d]));
const menus = new Map(catalogue.restaurants.map((r) => [r.id, []]));
for (const d of dishes.values()) menus.get(d.restaurant_id).push(d);
const aliases = new Map(
  Object.entries({
    peanuts: "peanut",
    groundnuts: "peanut",
    groundnut: "peanut",
    milk: "dairy",
    lactose: "dairy",
    eggs: "egg",
    soya: "soy",
    tree_nuts: "tree_nut",
    treenuts: "tree_nut",
    wheat: "gluten",
    shrimp: "shellfish",
    prawn: "shellfish",
    prawns: "shellfish",
    cashew: "tree_nut",
    almond: "tree_nut",
  }),
);
const allergens = [
  "peanut",
  "tree_nut",
  "soy",
  "dairy",
  "gluten",
  "egg",
  "shellfish",
];
const diets = ["nonveg", "eggetarian", "veg", "jain"];
class Problem extends Error {
  constructor(msg, code = 409) {
    super(msg);
    this.code = code;
  }
}
function requireThat(condition, msg, code) {
  if (!condition) throw new Problem(msg, code);
}
function randomKey(n = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
function normalize(list = []) {
  requireThat(
    Array.isArray(list) && list.length <= 25,
    "Provide a list of allergens",
    422,
  );
  const normalized = new Set();
  for (let v of list) {
    requireThat(
      typeof v === "string" && v.trim().length && v.length <= 40,
      "Invalid allergen",
      422,
    );
    v = v.trim().toLowerCase().replace(/[- ]/g, "_");
    if (["nut", "nuts"].includes(v)) {
      normalized.add("peanut");
      normalized.add("tree_nut");
    } else normalized.add(aliases.get(v) || v);
  }
  return [...normalized].sort();
}
function profileOf(p) {
  let {
    diet,
    budget = 500,
    address = "City centre",
    lat = null,
    lng = null,
  } = p || {};
  const name = String(p?.city).trim().toLowerCase();
  const city =
    name === "bangalore"
      ? "Bengaluru"
      : name === "new delhi"
        ? "Delhi"
        : Object.keys(cities).find((c) => c.toLowerCase() === name);
  requireThat(
    city &&
      diets.includes(diet) &&
      Number.isInteger(budget) &&
      budget > 0 &&
      budget <= 100000,
    "Check city, diet and budget",
    422,
  );
  requireThat(
    typeof address === "string" && address.trim() && address.length <= 250,
    "Enter a delivery address",
    422,
  );
  requireThat(
    (lat === null && lng === null) ||
      (Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        Math.abs(lat) <= 90 &&
        Math.abs(lng) <= 180),
    "Invalid coordinates",
    422,
  );
  return {
    city,
    diet,
    budget,
    address: address.trim(),
    lat,
    lng,
    allergens: normalize(p.allergens),
  };
}
function allowed(d, diet, avoid) {
  return (
    (diet === "nonveg" ||
      (diet === "eggetarian" && d.veg_type !== "nonveg") ||
      (d.veg_type === "veg" &&
        (diet === "veg" || (diet === "jain" && d.jain_friendly)))) &&
    avoid.every((a) => allergens.includes(a) && !d.allergens.includes(a))
  );
}
function restaurant(p, id) {
  const r = restaurants.get(id);
  requireThat(r && r.city === p.city, "Restaurant unavailable in your city");
  const [a, b] = p.lat == null ? cities[p.city] : [p.lat, p.lng],
    rad = Math.PI / 180;
  const h =
    Math.sin((rad * (r.lat - a)) / 2) ** 2 +
    Math.cos(rad * a) *
      Math.cos(rad * r.lat) *
      Math.sin((rad * (r.lng - b)) / 2) ** 2;
  const km = 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
  return {
    ...r,
    distance_km: Math.round(100 * km) / 100,
    travel_minutes: Math.ceil(km * 2.5),
  };
}
function includesWords(value, query = "") {
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => value.toLowerCase().includes(word));
}
function menu(p, f) {
  const r = restaurant(p, f.restaurant_id),
    avoid = normalize(f.exclude_allergens ?? []);
  const choices = [];
  for (const item of menus.get(r.id)) {
    const eta = item.prep_minutes + r.travel_minutes;
    if (
      allowed(item, p.diet, p.allergens) &&
      allowed(item, f.diet || p.diet, avoid) &&
      (!f.veg_only || item.veg_type === "veg") &&
      item.price <= Math.min(p.budget, f.max_price ?? p.budget) &&
      eta <= (f.max_eta ?? Infinity) &&
      item.spice_level >= (f.min_spice ?? 1) &&
      item.spice_level <= (f.max_spice ?? 5) &&
      includesWords(item.name, f.query)
    )
      choices.push({ ...item, eta_minutes: eta });
  }
  return {
    restaurant: r,
    dishes: choices.sort(
      (a, b) =>
        b.rating - a.rating ||
        a.eta_minutes - b.eta_minutes ||
        a.price - b.price,
    ),
  };
}
function search(p, f) {
  const results = [];
  for (const r of restaurants.values()) {
    if (
      r.city !== p.city ||
      !r.is_open ||
      (f.city && p.city.toLowerCase() !== f.city.toLowerCase()) ||
      r.rating < (f.min_rating ?? 0) ||
      !includesWords(r.cuisine, f.cuisine) ||
      !includesWords(r.name, f.restaurant_name)
    )
      continue;
    const query =
      includesWords(r.name, f.query) || includesWords(r.cuisine, f.query)
        ? ""
        : f.query;
    const out = menu(p, { ...f, query, restaurant_id: r.id });
    if (out.dishes.length)
      results.push({
        ...out.restaurant,
        best_dish: out.dishes[0],
        matching_count: out.dishes.length,
      });
  }
  return {
    restaurants: results.sort(
      (a, b) =>
        b.best_dish.rating - a.best_dish.rating ||
        b.rating - a.rating ||
        a.best_dish.eta_minutes - b.best_dish.eta_minutes,
    ),
  };
}
function cart(s, lines = s.lines) {
  const { budget, city, address, diet, allergens } = s.profile;
  let total = 0,
    eta_minutes = 0;
  const items = Object.entries(lines).map(([id, quantity]) => {
    const d = dishes.get(id);
    requireThat(
      d && Number.isInteger(quantity) && quantity > 0 && quantity <= 99,
      "Invalid dish or quantity",
    );
    const r = restaurant(s.profile, d.restaurant_id);
    requireThat(r.is_open, "Restaurant is closed");
    requireThat(
      allowed(d, diet, allergens),
      "Dish conflicts with your diet or allergen restrictions",
    );
    const subtotal = d.price * quantity,
      eta = d.prep_minutes + r.travel_minutes;
    total += subtotal;
    eta_minutes = Math.max(eta_minutes, eta);
    return { ...d, quantity, subtotal, eta_minutes: eta, restaurant: r.name };
  });
  requireThat(
    total <= budget,
    "₹" + total + " exceeds your ₹" + budget + " budget.",
  );
  return {
    items,
    total,
    eta_minutes,
    budget,
    address,
    city,
    revision: s.revision,
  };
}
function replaceCart(s, lines) {
  cart(s, lines);
  s.lines = lines;
  s.revision++;
  s.preview = null;
  s.approval = null;
  if (!Object.keys(lines).length) {
    s.invite = null;
    s.memory = {};
  }
  return cart(s);
}
function edit(
  s,
  {
    action = "add",
    dish_id: id,
    quantity = 1,
    expected_revision,
    replace_dish_id: old,
  },
) {
  requireThat(
    expected_revision == null || expected_revision === s.revision,
    "Cart changed. Review before continuing.",
  );
  if (action === "clear") return replaceCart(s, {});
  requireThat(
    dishes.has(id) &&
      Number.isInteger(quantity) &&
      quantity >= 1 &&
      quantity <= 99,
    "Invalid dish or quantity",
  );
  const next = { ...s.lines };
  if (action === "remove" || action === "swap") {
    const key = action === "remove" ? id : old;
    requireThat(Object.hasOwn(next, key), "Dish is not in cart");
    delete next[key];
  }
  if (action !== "remove")
    next[id] = quantity + (action === "set" ? 0 : next[id] || 0);
  return replaceCart(s, next);
}
function preview(s, stage = 1) {
  const c = cart(s);
  requireThat(c.items.length, "Your cart is empty");
  const confirmation_id = randomKey(),
    expires_at = Math.floor(Date.now() / 1000) + 300;
  s.approval = null;
  s.preview = {
    confirmation_id,
    expires_at,
    stage,
    snapshot: JSON.stringify(c),
  };
  return {
    ...c,
    confirmation_id,
    expires_at,
    requires_second_confirmation: c.total > 2000,
    ...(stage === 2
      ? {
          status: "RECONFIRM_REQUIRED",
          message: "Ask again before confirming this high-value order.",
        }
      : {}),
  };
}
function place(s, key) {
  const p = s.preview;
  requireThat(
    p && key && p.confirmation_id === key && Date.now() < p.expires_at * 1000,
    "Missing, expired or used confirmation. Preview again.",
  );
  const c = cart(s);
  requireThat(
    c.items.length && JSON.stringify(c) === p.snapshot,
    "Cart changed. Preview again.",
  );
  if (c.total > 2000 && p.stage === 1) return preview(s, 2);
  const order = {
    ...c,
    status: "PLACED",
    order_id: "T" + randomKey(8).toUpperCase(),
    created_at: Date.now() / 1000,
  };
  s.orders.unshift(order);
  s.orders = s.orders.slice(0, 50);
  replaceCart(s, {});
  return order;
}
function current(o) {
  const statuses = [
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
  ];
  return {
    ...o,
    status:
      o.status === "CANCELLED"
        ? o.status
        : statuses[
            Math.max(
              0,
              Math.min(4, Math.floor((Date.now() / 1000 - o.created_at) / 30)),
            )
          ],
  };
}
function validate(name, args) {
  const schema = catalogue.tools.find((t) => t.name === name)?.inputSchema;
  requireThat(
    schema && args && typeof args === "object" && !Array.isArray(args),
    "Invalid tool or arguments",
    422,
  );
  for (const k of schema.required || [])
    requireThat(Object.hasOwn(args, k), "Missing " + k, 422);
  for (const [k, v] of Object.entries(args)) {
    const f = schema.properties[k];
    requireThat(
      Object.hasOwn(schema.properties, k) &&
        (f.anyOf || [f]).some((o) => {
          if (o.enum && !o.enum.includes(v)) return false;
          if (o.type === "null") return v === null;
          if (o.type === "array")
            return Array.isArray(v) && v.every((x) => typeof x === "string");
          if (o.type === "integer" || o.type === "number")
            return (
              Number.isFinite(v) &&
              (o.type === "number" || Number.isInteger(v)) &&
              v >= (o.minimum ?? -Infinity) &&
              v <= (o.maximum ?? Infinity)
            );
          return (
            typeof v === o.type && (o.type !== "string" || v.length <= 800)
          );
        }),
      "Invalid " + k,
      422,
    );
  }
}
function tool(s, name, a = {}) {
  validate(name, a);
  switch (name) {
    case "search_restaurants":
      return search(s.profile, a);
    case "get_menu":
      return menu(s.profile, a);
    case "view_cart":
      return cart(s);
    case "add_to_cart":
      return edit(s, a);
    case "preview_order":
      return preview(s);
    case "place_order":
      return place(s, a.confirmation_id);
    case "list_orders":
      return { orders: s.orders.map(current) };
    case "track_order":
    case "cancel_order": {
      const o = s.orders.find((x) => x.order_id === a.order_id);
      requireThat(o, "Order not found");
      if (name === "cancel_order") {
        requireThat(
          ["PLACED", "ACCEPTED"].includes(current(o).status),
          "Cancellation is only available before preparation starts",
        );
        o.status = "CANCELLED";
      }
      return current(o);
    }
    default:
      throw new Problem("Unknown tool");
  }
}
