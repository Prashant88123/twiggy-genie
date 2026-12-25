const dishNames = [
  ...new Set([
    ...catalogue.dishes.map((d) => d.name.split(" (")[0].toLowerCase()),
    "chicken biryani",
    "biryani",
    "rice",
    "fried rice",
    "paneer",
    "dosa",
    "chicken",
    "egg",
    "noodles",
    "paratha",
    "thali",
    "idli",
    "prawn",
    "chocolate",
    "mutton",
    "fish",
    "dal",
    "roll",
    "salad",
    "chat",
    "chaat",
    "jamun",
    "brownie",
    "vada",
    "lemon rice",
    "upma",
    "manchurian",
    "khichdi",
    "crab",
    "puri",
  ]),
].sort((a, b) => b.length - a.length);
const numbers = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  ten: 10,
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  paanch: 5,
  das: 10,
};
function plan(t) {
  const term = t
    .replace(/biryanis|biriyani/g, "biryani")
    .replace(/dosas/g, "dosa")
    .replace(/teekha|teekhi|tikha/g, "spicy")
    .replace(/meetha|mitha|something sweet|sweet dish/g, "dessert")
    .replace(/non[ -]veg/g, "nonveg")
    .replace(/\bveg biryani/g, "veg dum biryani")
    .replace(/(\d),(\d{3})/g, "$1$2");
  const swap = /\b(swap|replace|change|milder|less spicy|kam spicy)\b/.test(
    term,
  );
  const parts = term.split(/\b(?:for|with|to)\b/);
  const rest =
    term.match(/\bfrom\s+([a-z &'.-]+?(?:\s+\d+\b|(?=,|$)))/)?.[1]?.trim() ||
    "";
  const focus = (swap ? parts[1] || "" : term)
    .replace(rest, "")
    .replace(
      /\b(no|without|avoid|allergic to|bina) eggs?\b|\begg[- ]free\b/g,
      "",
    );
  const f = {
    query:
      dishNames.find((n) => new RegExp("\\b" + n + "\\b").test(focus)) || "",
    restaurant_name: rest,
    cuisine:
      [
        "south indian",
        "north indian",
        "chinese",
        "healthy",
        "seafood",
        "street food",
      ].find((n) => focus.includes(n)) || "",
  };
  if (focus.includes("dessert")) f.cuisine = "desserts";
  if (term.includes("jain")) f.diet = "jain";
  else if (/\b(veg|vegetarian|shakahari)\b/.test(term)) f.diet = "veg";
  else if (term.includes("eggetarian")) f.diet = "eggetarian";
  if (/mild|light|not spicy|kam spicy|less spicy|low spice/.test(term))
    f.max_spice = 2;
  else if (term.includes("spicy")) f.min_spice = 4;
  const avoid = [];
  for (const a of [...allergens, ...aliases.keys(), "nut", "nuts"]) {
    const w = a.replace("_", "[ _-]");
    if (
      new RegExp(
        "\\b(no|without|avoid|allergic to|allergy to|bina|exclude)\\s+(?:[a-z_]+(?:,| and| or)?\\s+){0,3}" +
          w +
          "\\b|\\b" +
          w +
          "(?:[- ]free| allergy| nahi| mat)\\b",
      ).test(term)
    )
      avoid.push(a);
  }
  f.exclude_allergens = normalize(avoid);
  const eta = term.match(/(\d+)\s*(mins?|minutes?)\b/);
  if (eta) f.max_eta = Number(eta[1]);
  const stripped = term.replace(/\d+\s*(mins?|minutes?)\b/g, "");
  const cap =
    stripped.match(
      /(?:under|below|within|less than|up to|budget(?: of)?|max(?:imum)?|at most|₹|rs\.?)\s*₹?\s*(\d+)/,
    )?.[1] ?? stripped.match(/(\d+)\s*(?:rupees|rs|ke andar|se kam)/)?.[1];
  const count =
    term.match(
      /\b(?:make (?:it|that)|for|quantity|qty|x)\s+(\d+|one|two|three|four|five|six|seven|ten|ek|do|teen)\b/,
    )?.[1] ||
    term.match(
      /\b(\d+|two|three|four|five|six|seven|ten|ek|do|teen|char|paanch|das)\s+(?!(?:minutes?|mins?|rs|rupees|se|ke|that|it|you)\b)[a-z]/,
    )?.[1];
  const qty =
    !count || count === cap || count === eta?.[1] || rest.endsWith(" " + count)
      ? 1
      : numbers[count] || Number(count);
  return { f, swap, qty, cap: cap === undefined ? Infinity : Number(cap) };
}
function decide(s, t, call, emit) {
  const approval = s.approval;
  s.approval = null;
  function review() {
    const p = call("preview_order");
    if (
      p.total > (s.memory.cap ?? p.budget) ||
      p.items.some(
        (i) => !allowed(i, s.memory.diet || "nonveg", s.memory.avoid || []),
      )
    )
      return "Your cart changed and no longer fits your request. Which item should I remove?";
    s.approval = p.confirmation_id;
    const { confirmation_id, ...safe } = p;
    emit("preview", safe);
    return (
      p.items
        .map((i) => i.quantity + " × " + i.name + " from " + i.restaurant)
        .join(", ") +
      " · ₹" +
      p.total +
      " · " +
      p.eta_minutes +
      " min. Deliver to " +
      p.address +
      ", " +
      p.city +
      ". Place this order?"
    );
  }
  if (/\b(do not|don't|skip|never)\b/.test(t))
    return "I haven’t changed anything. What would you like instead?";
  if (
    /^(yes|yes please|confirm|haan|han|ha|yep|place it|confirm order)$/.test(t)
  ) {
    if (!approval)
      return call("view_cart").items.length
        ? review()
        : "Your cart is empty. What would you like to add?";
    const placed = call("place_order", { confirmation_id: approval });
    if (placed.status === "RECONFIRM_REQUIRED") {
      const { confirmation_id, ...safe } = placed;
      s.approval = confirmation_id;
      emit("preview", safe);
      return (
        "Your total is ₹" +
        placed.total +
        ", above ₹2,000. Please confirm again. Place it?"
      );
    }
    emit("order", placed);
    return (
      "Order " +
      placed.order_id +
      " placed for ₹" +
      placed.total +
      ". I’ll keep you updated here."
    );
  }
  if (/^(no|no thanks|stop|nahi|cancel|never mind)$/.test(t))
    return "I haven’t placed an order. Your cart is still here.";
  if (/\b(track|status|where is|cancel|usual|repeat|reorder)\b/.test(t)) {
    const orders = call("list_orders").orders;
    const id = t.match(/\bt[0-9a-f]{16}\b/)?.[0];
    const order = orders.find((o) =>
      id ? o.order_id.toLowerCase() === id : o.status !== "CANCELLED",
    );
    if (!order) return "I can’t find that order. What would you like to eat?";
    if (/\b(usual|repeat|reorder)\b/.test(t)) {
      const c = call("view_cart");
      if (c.items.length)
        return "Your cart has food already. Clear it before repeating the order?";
      if (order.items.length !== 1)
        return "Which dish from your last order should I add?";
      const line = order.items[0];
      call("add_to_cart", {
        dish_id: line.id,
        quantity: line.quantity,
        expected_revision: c.revision,
      });
      return review();
    }
    const cancel = t.includes("cancel");
    if (
      cancel &&
      !id &&
      orders.filter((o) => ["PLACED", "ACCEPTED"].includes(o.status)).length > 1
    )
      return "Which order ID should I cancel?";
    const o = call(cancel ? "cancel_order" : "track_order", {
      order_id: order.order_id,
    });
    emit("order", o);
    return (
      "Order " +
      o.order_id +
      " · " +
      o.status[0] +
      o.status.slice(1).toLowerCase().replaceAll("_", " ") +
      "."
    );
  }
  const c = call("view_cart"),
    items = c.items;
  if (
    /^(clear|clear cart|empty cart|clear my cart|start over|new order)$/.test(t)
  ) {
    call("add_to_cart", { action: "clear", expected_revision: c.revision });
    return "Your cart is empty. What would you like to try?";
  }
  if (
    /\b(checkout|preview|check out|review cart|view cart|show cart|place order|place my order)\b/.test(
      t,
    )
  )
    return items.length
      ? review()
      : "Your cart is empty. What would you like to add?";
  let { f, swap, qty, cap } = plan(t);
  const options = s.memory.suggested || [];
  if (!items.length && !options.length) s.memory = {};
  const index = ["first", "second", "third"].indexOf(
    t.match(/\b(first|second|third)\b/)?.[1],
  );
  let explicit = t.match(/\bd\d{4}\b/)?.[0].toUpperCase() || options[index];
  if (explicit && options.includes(explicit)) qty = s.memory.qty || 1;
  if (/\b(allergy|allergic|allergies)\b/.test(t) && !f.exclude_allergens.length)
    return "Which listed allergen should I exclude?";
  const adjust =
    /\b(make it|make that|quantity|remove|take out|delete|another one|one more)\b/.test(
      t,
    );
  if (
    ![
      f.query,
      f.cuisine,
      f.restaurant_name,
      f.min_spice,
      f.max_spice,
      f.max_eta,
      explicit,
      swap,
      adjust,
      Number.isFinite(cap),
      /\b(food|meal|lunch|dinner|breakfast|hungry|kuch|khana|surprise|recommend|snack)\b/.test(
        t,
      ),
    ].some(Boolean)
  )
    return "What dish or cuisine are you in the mood for?";
  if (qty < 1 || qty > 99)
    return "How many portions would you like, from 1 to 99?";
  let old;
  if (swap || adjust) {
    const words = t
      .split(/\b(?:for|with|to)\b/)[0]
      .split(/\s+/)
      .filter((w) => dishNames.includes(w));
    const choices = items.filter((i) =>
      explicit
        ? i.id === explicit
        : words.length
          ? words.some((w) => i.name.toLowerCase().split(" ").includes(w))
          : true,
    );
    if (choices.length !== 1) return "Which dish should I change?";
    old = choices[0];
    if (!swap && /\b(remove|take out|delete)\b/.test(t))
      return call("add_to_cart", {
        action: "remove",
        dish_id: old.id,
        expected_revision: c.revision,
      }).items.length
        ? review()
        : "Removed. Your cart is empty.";
    if (swap) {
      qty = old.quantity;
      if (/less spicy|milder|kam spicy/.test(t)) {
        if (old.spice_level <= 1)
          return "This is already the lowest spice level. Which dish would you like?";
        f.max_spice = old.spice_level - 1;
      }
    }
  }
  cap = Math.min(cap, c.budget, s.memory.cap ?? Infinity);
  const avoid = (f.exclude_allergens = [
    ...new Set([...f.exclude_allergens, ...(s.memory.avoid || [])]),
  ]);
  if (diets.indexOf(s.memory.diet) > diets.indexOf(f.diet))
    f.diet = s.memory.diet;
  if (s.memory.eta != null)
    f.max_eta = Math.min(s.memory.eta, f.max_eta ?? Infinity);
  if (items.some((i) => i !== old && !allowed(i, f.diet || "nonveg", avoid)))
    return "Your cart conflicts with those restrictions. Which item should I remove?";
  const remaining = cap - c.total + (old?.subtotal || 0);
  const memory = { cap, avoid, diet: f.diet, eta: f.max_eta };
  let choice;
  if (adjust && !swap) {
    choice = old;
    if (/another one|one more/.test(t)) qty = old.quantity + 1;
  } else {
    f.max_price = Math.max(0, Math.floor(remaining / qty));
    let matches = [];
    if (explicit) {
      const d = dishes.get(explicit);
      if (!d) return "Which dish did you mean?";
      const { restaurant_name, cuisine, ...filters } = f;
      choice = call("get_menu", {
        ...filters,
        query: "",
        restaurant_id: d.restaurant_id,
      }).dishes.find((i) => i.id === explicit);
    } else {
      matches = call("search_restaurants", f).restaurants;
      choice = matches.find((r) => r.best_dish.id !== old?.id)?.best_dish;
    }
    if (!choice) {
      if (qty > 1) {
        const smaller = call("search_restaurants", {
          ...f,
          max_price: Math.max(0, remaining),
        }).restaurants;
        const warning =
          qty >= 8 ? " Orders over ₹2,000 need two approvals." : "";
        return (
          "I couldn’t find " +
          qty +
          " portions in " +
          c.city +
          " within ₹" +
          cap +
          "." +
          warning +
          (smaller.length
            ? " Would you like fewer portions?"
            : " Would you like another dish?")
        );
      }
      return (
        "No matching option in " +
        c.city +
        " fits your diet, allergens, time and ₹" +
        cap +
        " limit. Would you like a different dish?"
      );
    }
    if (
      !swap &&
      !explicit &&
      /\b(show|find|suggest|recommend|options|list|what are)\b/.test(t) &&
      !t.includes("order")
    ) {
      const picks = matches.slice(0, 3).map((r) => r.best_dish);
      s.memory = { ...memory, qty, suggested: picks.map((d) => d.id) };
      emit("options", picks);
      return "Here are my picks. Which would you like?";
    }
  }
  if (
    choice.price * qty > remaining ||
    !allowed(choice, f.diet || "nonveg", avoid)
  )
    return (
      "That conflicts with your restrictions or ₹" +
      cap +
      " limit. Would you like something else?"
    );
  call("add_to_cart", {
    dish_id: choice.id,
    quantity: qty,
    action: swap ? "swap" : adjust ? "set" : "add",
    replace_dish_id: old?.id ?? null,
    expected_revision: c.revision,
  });
  s.memory = memory;
  return review();
}
function chat(s, text) {
  const events = [],
    emit = (kind, data) => events.push([kind, data]);
  const call = (name, args = {}) => {
    const { confirmation_id, ...safe } = args;
    emit("tool", { name, arguments: safe });
    const result = tool(s, name, args);
    if (["add_to_cart", "view_cart"].includes(name)) emit("cart", result);
    return result;
  };
  let reply;
  try {
    reply = decide(
      s,
      text
        .trim()
        .toLowerCase()
        .replace(/[.! ]+$/, ""),
      call,
      emit,
    );
  } catch (err) {
    if (!(err instanceof Problem)) throw err;
    reply = err.message;
  }
  for (const part of reply.match(/\S+\s*/g)) emit("delta", part);
  emit("done", {});
  return events;
}
