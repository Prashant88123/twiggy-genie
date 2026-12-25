const $ = (id) => document.getElementById(id);
const icon = (name) =>
  '<svg class="icon" aria-hidden="true"><use href="/static/icons.svg#' +
  name +
  '"/></svg>';
document
  .querySelectorAll("[data-i]")
  .forEach((i) => (i.outerHTML = icon(i.dataset.i)));
const escapeHTML = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const diets = {
  veg: "Vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
  nonveg: "Non-veg",
};
const cities = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const allergenNames = [
  "peanut",
  "tree_nut",
  "dairy",
  "egg",
  "gluten",
  "soy",
  "shellfish",
];
const nice = (s) => s[0].toUpperCase() + s.slice(1).replaceAll("_", " ");
const key = "twiggy-token";
const basePath = /^\/genie(?:\/|$)/.test(location.pathname) ? "/genie" : "";
const invite = new URLSearchParams(location.hash.slice(1)).get("group");
if (invite && /^[a-zA-Z0-9_-]{32}$/.test(invite)) {
  sessionStorage.setItem("group", invite);
  history.replaceState(null, "", location.pathname);
}
let token = sessionStorage.getItem(key),
  profile,
  cart,
  busy = false,
  voice = false,
  toaster,
  stream;
const guest = {
  diet: "veg",
  city: "Bengaluru",
  budget: 500,
  allergens: [],
  address: "City centre",
};
function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(toaster);
  toaster = setTimeout(() => ($("toast").hidden = true), 3500);
}
async function api(path, body, method = body ? "POST" : "GET", signal) {
  const response = await fetch(basePath + "/api/" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!response.ok) {
    let detail = (await response.json().catch(() => ({}))).detail;
    if (response.status === 401) {
      sessionStorage.clear();
      location.reload();
    }
    throw Error(
      typeof detail === "string"
        ? detail
        : detail?.[0]?.msg || "Request failed. Please retry.",
    );
  }
  return response.headers.get("content-type").includes("event-stream")
    ? response
    : response.json();
}
async function events(response, handle) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    let parts = buffer.split("\n\n");
    buffer = parts.pop();
    for (const part of parts) {
      if (!part.startsWith("event: ")) continue;
      const [kind, data] = part.split("\n");
      await handle(kind.slice(7), JSON.parse(data.slice(6)));
    }
  }
}
function dialog(title, content) {
  $("title").textContent = title;
  $("body").innerHTML = content;
  $("warning").textContent = "";
  if (!$("modal").open) $("modal").showModal();
}
$("close").onclick = () => $("modal").close();
function preferences() {
  $("city").textContent = profile.city;
  $("prefs").innerHTML = [
    ["leaf", "Diet", diets[profile.diet]],
    [
      "wheat-off",
      "Allergens",
      profile.allergens.map(nice).join(", ") || "None",
    ],
    ["wallet", "Budget", "₹" + profile.budget],
    ["map-pin", "Deliver to", profile.address],
  ]
    .map(
      ([i, k, v]) =>
        '<div class="row pref">' +
        icon(i) +
        k +
        '<div class="grow"></div><b>' +
        escapeHTML(v) +
        "</b></div>",
    )
    .join("");
  if (sessionStorage.getItem("signed"))
    $("account").querySelector("span").textContent = "Account";
}
function options(values, current) {
  return Object.entries(values)
    .map(
      ([k, v]) =>
        '<option value="' +
        k +
        '" ' +
        (k === current ? "selected" : "") +
        ">" +
        v +
        "</option>",
    )
    .join("");
}
function editProfile() {
  const p = profile;
  dialog(
    "Your preferences",
    '<form id="profile"><label>Delivery city<select name="city">' +
      options(Object.fromEntries(cities.map((c) => [c, c])), p.city) +
      '</select></label><label>Address<input required maxlength="250" name="address" value="' +
      escapeHTML(p.address) +
      '"></label>' +
      '<details><summary>Delivery coordinates (optional)</summary><div class="row"><label class="grow">Latitude<input name="lat" type="number" step="any" min="-90" max="90" value="' +
      (p.lat ?? "") +
      '"></label><label class="grow">Longitude<input name="lng" type="number" step="any" min="-180" max="180" value="' +
      (p.lng ?? "") +
      '"></label></div>Without coordinates, ETA uses the city centre.</details>' +
      '<div class="row"><label class="grow">Diet<select name="diet">' +
      options(diets, p.diet) +
      '</select></label><label class="grow">Budget (₹)<input name="budget" type="number" required min="1" max="100000" value="' +
      p.budget +
      '"></label></div>' +
      '<b>Allergens</b><div class="allergens">' +
      allergenNames
        .map(
          (a) =>
            '<label><input type="checkbox" name="avoid" value="' +
            a +
            '" ' +
            (p.allergens.includes(a) ? "checked" : "") +
            ">" +
            nice(a) +
            "</label>",
        )
        .join("") +
      '</div><p class="quiet">Changing preferences resets checkout and clears an incompatible cart.</p><button class="primary">Save preferences</button></form>',
  );
  $("profile").elements.city.onchange = () => {
    for (const k of ["lat", "lng"]) $("profile").elements[k].value = "";
  };
  $("profile").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      profile = await api(
        "profile",
        {
          city: f.get("city"),
          address: f.get("address"),
          diet: f.get("diet"),
          budget: Number(f.get("budget")),
          lat: f.get("lat") ? Number(f.get("lat")) : null,
          lng: f.get("lng") ? Number(f.get("lng")) : null,
          allergens: f.getAll("avoid"),
        },
        "PUT",
      );
      $("modal").close();
      preferences();
      await refresh();
      discover();
      picks();
      toast("Preferences saved");
    } catch (err) {
      $("warning").textContent = err.message;
    }
  };
}
$("location").onclick = $("edit").onclick = editProfile;
function account(signup = false) {
  if (sessionStorage.getItem("signed")) {
    dialog(
      "Account",
      "<p>Signed in as " +
        escapeHTML(sessionStorage.getItem("signed")) +
        '</p><button class="primary" id="logout">Sign out</button>',
    );
    $("logout").onclick = async () => {
      await api("logout", {});
      sessionStorage.clear();
      location.reload();
    };
    return;
  }
  dialog(
    signup ? "Create account" : "Sign in",
    '<form id="auth"><label>Email<input required type="email" name="email" autocomplete="email"></label><label>Password<input required minlength="8" maxlength="128" type="password" name="password" autocomplete="' +
      (signup ? "new-password" : "current-password") +
      '"></label><p class="quiet">' +
      (signup
        ? "We’ll use your current delivery preferences."
        : "Your saved cart and orders will replace this guest session.") +
      '</p><button class="primary">' +
      (signup ? "Create account" : "Sign in") +
      '</button></form><button class="small" id="switch">' +
      (signup ? "Already registered? Sign in" : "Create an account") +
      "</button>",
  );
  $("switch").onclick = () => account(!signup);
  $("auth").onsubmit = async (e) => {
    e.preventDefault();
    const creds = Object.fromEntries(new FormData(e.target));
    try {
      let auth = await api(
        signup ? "signup" : "login",
        signup ? { ...creds, profile } : creds,
      );
      sessionStorage.setItem(key, auth.token);
      sessionStorage.setItem("signed", creds.email);
      location.reload();
    } catch (err) {
      $("warning").textContent = err.message;
    }
  };
}
$("account").onclick = () => account();
let pool = [],
  offset = 0;
const food = [
  "Masala Dosa",
  "Paneer Butter Masala",
  "Hakka Noodles",
  "Gulab Jamun",
  "Biryani",
  "Quinoa Salad",
];
async function picks() {
  const results = await Promise.all(
    food.map((q) => api("restaurants?query=" + encodeURIComponent(q))),
  );
  pool = results
    .flatMap((r, index) =>
      r.restaurants.map((rest, rank) => ({ rest, rank, index })),
    )
    .sort((a, b) => a.rank - b.rank);
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      timeZone: "Asia/Kolkata",
    }).format(new Date()),
  );
  const preferred = hour < 11 ? 0 : hour < 16 ? 1 : hour < 19 ? 3 : 4;
  pool.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(b.index === preferred) - Number(a.index === preferred),
  );
  if (pool.length < 3)
    pool.push(
      ...(await api("restaurants")).restaurants.map((rest) => ({
        rest,
        index: -1,
      })),
    );
  offset = 0;
  drawCards();
}
function drawCards() {
  const picks = [];
  for (let i = 0; i < pool.length && picks.length < 3; i++) {
    const entry = pool[(offset + i) % pool.length];
    if (!picks.some((p) => p.rest.best_dish.id === entry.rest.best_dish.id))
      picks.push(entry);
  }
  $("shuffle").disabled = pool.length <= 3;
  $("cards").innerHTML =
    picks
      .map(({ rest, index }) => {
        const d = rest.best_dish;
        const name = d.name.split(" (")[0];
        const image =
          index < 0
            ? icon("utensils")
            : '<img src="/static/food.png" alt="" style="left:' +
              (index % 2 ? "-110%" : "-10%") +
              ";top:50%;transform:translateY(-" +
              ((Math.floor(index / 2) + 0.5) * 100) / 3 +
              '%)">';
        return (
          '<button class="card" data-msg="Add ' +
          d.id +
          '" data-label="Add ' +
          escapeHTML(name) +
          '" title="' +
          escapeHTML(d.name) +
          '"><div class="photo">' +
          image +
          "<b>" +
          icon("star") +
          d.rating.toFixed(1) +
          '</b></div><h3><span class="veg ' +
          (d.veg_type === "veg" ? "" : "meat") +
          '"></span>' +
          escapeHTML(name) +
          '</h3><div class="meta">' +
          escapeHTML(rest.name) +
          " · " +
          d.eta_minutes +
          ' min</div><div class="price row">₹' +
          d.price +
          '<div class="grow"></div><span class="add row">' +
          icon("plus") +
          "</span></div></button>"
        );
      })
      .join("") ||
    '<p class="quiet">No matches. Try changing your preferences.</p>';
}
$("shuffle").onclick = () => {
  offset = (offset + 3) % pool.length;
  drawCards();
};
function drawCart(data) {
  if (cart && cart.revision !== data.revision) {
    document.querySelectorAll(".actions").forEach((a) => a.remove());
    if (!data.items.length) {
      sessionStorage.removeItem("hosting");
      groupLabel();
    }
  }
  cart = data;
  $("count").textContent = $("mobileCart").querySelector("b").textContent =
    cart.items.reduce((a, i) => a + i.quantity, 0);
  $("clear").hidden = !cart.items.length;
  $("basket").innerHTML = cart.items.length
    ? cart.items
        .map(
          (i) =>
            '<div class="line"><b>' +
            escapeHTML(i.name) +
            '</b><div class="meta">' +
            escapeHTML(i.restaurant) +
            " · " +
            i.eta_minutes +
            ' min</div><div class="row step"><button aria-label="Decrease quantity" data-id="' +
            i.id +
            '" data-qty="' +
            (i.quantity - 1) +
            '">' +
            icon("minus") +
            "</button>" +
            i.quantity +
            '<button aria-label="Increase quantity" data-id="' +
            i.id +
            '" data-qty="' +
            (i.quantity + 1) +
            '">' +
            icon("plus") +
            '</button><div class="grow"></div><b>₹' +
            i.subtotal +
            "</b></div></div>",
        )
        .join("") +
      '<div class="row total"><b>Total</b><div class="grow"></div><b>₹' +
      cart.total +
      '</b></div><button class="primary" data-msg="Review cart">Review order</button>'
    : '<div class="empty"><img src="/static/bag.svg" alt=""><strong>Your cart is empty</strong><p>Tell Genie what you want or add a dish from the picks.</p></div>';
}
async function refresh() {
  drawCart(await api("cart"));
}
async function change(body) {
  if (busy) return;
  try {
    drawCart(await api("cart", { ...body, expected_revision: cart.revision }));
    document.querySelectorAll(".actions").forEach((a) => a.remove());
  } catch (e) {
    toast(e.message);
    refresh();
  }
}
$("clear").onclick = () => change({ action: "clear" });
function groupLabel() {
  $("group").innerHTML = sessionStorage.getItem("group")
    ? "Send my cart to the group"
    : sessionStorage.getItem("hosting")
      ? "Manage group order"
      : icon("plus") + "Start group order";
}
$("group").onclick = async () => {
  const link = sessionStorage.getItem("group");
  if (link) {
    dialog(
      "Join group order",
      '<p>Move your cart to the host for review. The host can see your dish names and quantities. Only the host can place the shared order.</p><button id="contribute" class="primary">Send items · ₹' +
        cart.total +
        '</button><button class="small" id="leave">Leave group</button>',
    );
    $("contribute").disabled = !cart.items.length;
    $("leave").onclick = () => {
      sessionStorage.removeItem("group");
      groupLabel();
      $("modal").close();
    };
    $("contribute").onclick = async () => {
      try {
        await api("group/contribute", {
          invite: link,
          revision: cart.revision,
        });
        await refresh();
        $("leave").click();
        discover();
        toast("Items sent to the host");
      } catch (e) {
        $("warning").textContent = e.message;
      }
    };
    return;
  }
  async function share(renew = false) {
    let code = sessionStorage.getItem("hosting");
    if (!code || renew) {
      code = (await api("group", {})).invite;
      sessionStorage.setItem("hosting", code);
      groupLabel();
    }
    dialog(
      "Group order",
      '<p>Send this link to friends in your city. They can add their cart once. You review the total and place the order.</p><label>Invite link<input readonly id="link"></label><p class="quiet">Expires in 30 minutes or when you clear or order your cart.</p><button id="copy" class="primary">Copy link</button><div class="row"><button class="small" id="renew">New link</button><div class="grow"></div><button class="small" id="revoke">Stop sharing</button></div>',
    );
    $("link").value = location.origin + basePath + "/#group=" + code;
    $("copy").onclick = async () => {
      try {
        await navigator.clipboard.writeText($("link").value);
        $("copy").textContent = "Copied";
      } catch {
        $("link").select();
      }
    };
    $("renew").onclick = () => share(true);
    $("revoke").onclick = async () => {
      await api("group", undefined, "DELETE");
      sessionStorage.removeItem("hosting");
      groupLabel();
      $("modal").close();
    };
  }
  await share();
};
$("mobileCart").onclick = () => $("sidebar").classList.add("open");
$("closeCart").onclick = () => $("sidebar").classList.remove("open");
function discover() {
  $("welcome").hidden = false;
  $("history").hidden = true;
  $("scroll").scrollTop = 0;
}
$("home").onclick = $("back").onclick = discover;
function append(tag, parent, cls, text = "") {
  let el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
}
function bottom() {
  $("scroll").scrollTop = $("scroll").scrollHeight;
}
function showChat() {
  $("welcome").hidden = true;
  $("history").hidden = false;
  $("sidebar").classList.remove("open");
  $("modal").close();
}
function speak(text) {
  if ("speechSynthesis" in window) {
    speechSynthesis.cancel();
    const msg = new SpeechSynthesisUtterance(text);
    msg.lang = "en-IN";
    speechSynthesis.speak(msg);
  }
}
async function send(text, label) {
  if (busy || !text.trim()) return;
  busy = true;
  $("send").disabled = true;
  showChat();
  $("question").value = "";
  document.querySelectorAll(".actions").forEach((a) => a.remove());
  append("div", $("messages"), "bubble mine", label || text);
  const box = append("div", $("messages"), "bubble reply");
  const trace = append("details", box, "");
  const title = append("summary", trace, "", "Checking your preferences…");
  const reply = append("p", box, "");
  const actions = append("div", box, "pending");
  let count = 0,
    preview;
  function action(label, msg, cls = "") {
    const button = append("button", actions, "tag " + cls, label);
    button.dataset.msg = msg;
    button.dataset.label = label;
  }
  bottom();
  try {
    await events(await api("chat", { text }), async (kind, data) => {
      if (kind === "tool") {
        title.textContent =
          ++count +
          " tool call" +
          (count === 1 ? "" : "s") +
          " · " +
          data.name.replaceAll("_", " ");
        append(
          "code",
          trace,
          "",
          data.name + " " + JSON.stringify(data.arguments),
        );
      } else if (kind === "delta") reply.textContent += data;
      else if (kind === "cart") drawCart(data);
      else if (kind === "preview") preview = data;
      else if (kind === "options")
        data.forEach((i) => action(i.name + " · ₹" + i.price, "Add " + i.id));
      else if (kind === "order") await refresh();
      else if (kind === "error") reply.textContent = data;
      bottom();
    });
    actions.className = "actions";
    if (!count) trace.remove();
    if (preview) {
      action(
        preview.status ? "Yes, confirm ₹" + preview.total : "Yes, place order",
        "yes",
        "yes",
      );
      action("No, thanks", "no");
    }
    if ("speechSynthesis" in window) {
      const read = append("button", actions, "small");
      read.innerHTML = icon("volume-2");
      read.title = "Read aloud";
      read.onclick = () => speak(reply.textContent);
    }
    if (voice) speak(reply.textContent);
  } catch (e) {
    reply.textContent = e.message;
  } finally {
    voice = false;
    busy = false;
    $("send").disabled = false;
    bottom();
  }
}
$("ask").onsubmit = (e) => {
  e.preventDefault();
  send($("question").value);
};
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.msg) send(b.dataset.msg, b.dataset.label);
  if (b.dataset.id)
    change({
      action: +b.dataset.qty ? "set" : "remove",
      dish_id: b.dataset.id,
      quantity: +b.dataset.qty || 1,
    });
});
$("orders").onclick = async () => {
  const { orders } = await api("orders");
  dialog(
    "My orders",
    orders
      .map(
        (o) =>
          '<div class="order"><b>' +
          escapeHTML(o.status.replaceAll("_", " ")) +
          " · ₹" +
          o.total +
          "</b><p>" +
          o.items
            .map((i) => i.quantity + " × " + escapeHTML(i.name))
            .join(", ") +
          "</p><small>" +
          o.order_id +
          " · " +
          new Date(o.created_at * 1000).toLocaleString() +
          '</small><div class="row"><button class="small" data-msg="Track ' +
          o.order_id +
          '">Track</button>' +
          (["PLACED", "ACCEPTED"].includes(o.status)
            ? '<button class="small" data-msg="Cancel ' +
              o.order_id +
              '">Cancel order</button>'
            : "") +
          "</div></div>",
      )
      .join("") || '<p class="quiet">Your orders will appear here.</p>',
  );
};
async function listen() {
  stream = new AbortController();
  let previous;
  while (!stream.signal.aborted) {
    try {
      await events(
        await api("events", undefined, "GET", stream.signal),
        async (_, state) => {
          if (cart?.revision !== state.revision) await refresh();
          for (const [id, status] of state.orders) {
            if (previous?.[id] && previous[id] !== status) {
              const msg = id + " · " + nice(status.toLowerCase());
              const line = append("div", $("messages"), "update", msg);
              line.insertAdjacentHTML("afterbegin", icon("truck"));
              if ($("history").hidden) toast(msg);
              else bottom();
            }
          }
          previous = Object.fromEntries(state.orders);
        },
      );
    } catch (e) {
      if (stream.signal.aborted) return;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}
$("mic").onclick = () => {
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Speech)
    return toast("Voice input needs a browser with speech recognition.");
  const mic = new Speech();
  mic.lang = "en-IN";
  mic.onstart = () => $("mic").classList.add("active");
  mic.onend = () => $("mic").classList.remove("active");
  mic.onerror = () =>
    toast("Couldn’t hear you. Check microphone access or type your request.");
  mic.onresult = (e) => {
    const text = e.results[0][0].transcript;
    voice = true;
    send(text);
  };
  mic.start();
};
async function boot() {
  if (!token) {
    token = (await api("eval/token", guest)).token;
    sessionStorage.setItem(key, token);
  }
  profile = await api("profile");
  preferences();
  groupLabel();
  await refresh();
  listen();
  await picks();
  if (sessionStorage.getItem("group"))
    toast("Group invite ready. Add food, then send your cart to the group.");
}
boot().catch((e) => toast(e.message));
