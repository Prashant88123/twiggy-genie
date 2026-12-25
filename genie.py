"""A local, bounded natural-language planner. All commerce operations go through MCP."""

import asyncio
import json
import logging
import os
import re
from contextlib import suppress

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

import commerce as c
import gateway as g

WORDS = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "ten": 10,
    "ek": 1,
    "do": 2,
    "teen": 3,
    "char": 4,
    "paanch": 5,
    "das": 10,
}
NAMES = {d["name"].split(" (")[0].lower() for d in c.DISHES.values()}
TERMS = sorted(
    NAMES
    | {
        "prawn",
        "chicken",
        "paneer",
        "noodles",
        "fried rice",
        "egg",
        "rice",
        "biryani",
        "salad",
        "dosa",
        "thali",
        "idli",
        "fish",
        "mutton",
        "dal",
        "jamun",
        "vada",
        "chaat",
        "chocolate",
        "paratha",
        "roll",
        "masala dosa",
        "chicken biryani",
        "veg dum biryani",
        "veg biryani",
        "manchurian",
        "khichdi",
        "puri",
        "brownie",
        "crab",
        "lemon rice",
        "upma",
        "rasmalai",
    },
    key=lambda x: (-len(x), x),
)
CUISINES = sorted(
    {r["cuisine"].lower() for r in c.RESTAURANTS.values()} - {"biryani"},
    key=len,
    reverse=True,
)
LOCKS = [asyncio.Lock() for _ in range(128)]


def number(s):
    return int(s) if s.isdigit() else WORDS.get(s, 1)


def first(pattern, text, default=None):
    match = re.search(pattern, text)
    return match[1] if match else default


def parse(text):
    t = (
        text.lower()
        .replace("biryanis", "biryani")
        .replace("biriyani", "biryani")
        .replace("dosas", "dosa")
        .replace("chinese food", "chinese")
        .replace("desserts", "dessert")
    )
    t = re.sub(r"\b(teekha|tikha|teekhi|teekha sa)\b", "spicy", t)
    t = re.sub(r"(?<=\d),(?=\d{3}\b)", "", t)
    t = re.sub(r"\b(mitha|meetha|sweet dish|something sweet)\b", "dessert", t)
    t = re.sub(r"\bnon[ -]?veg(?:etarian)?\b", "nonveg", t)
    t = re.sub(r"\bveg biryani\b", "veg dum biryani", t)
    swap = bool(
        re.search(r"\b(swap|replace|instead|change|less spicy|milder|kam spicy)\b", t)
    )
    target = (
        re.split(r"\b(?:for|with|to|instead of)\b", t, maxsplit=1)[-1] if swap else t
    )
    if swap and target == t and "spicy" in t:
        target = ""
    restaurant_name = first(
        r"\bfrom\s+([a-z][a-z &'.-]*?(?:\s+\d+\b|(?=,|$)))", t, ""
    ).strip()
    focus = target.replace(restaurant_name, "") if restaurant_name else target
    focus = re.sub(
        r"\b(no|without|avoid|allergic to|bina) eggs?\b|\begg[- ]free\b", "", focus
    )
    term = next((name for name in TERMS if re.search(r"\b" + name + r"\b", focus)), "")
    cuisine = next((name for name in CUISINES if name in focus), "")
    if "dessert" in focus:
        cuisine = "desserts"
    params = {"query": term, "cuisine": cuisine, "restaurant_name": restaurant_name}
    if "jain" in t:
        params["diet"] = "jain"
    elif re.search(r"\b(veg|vegetarian|shakahari|pure veg)\b", t):
        params["diet"] = "veg"
    elif "eggetarian" in t:
        params["diet"] = "eggetarian"
    if re.search(
        r"\b(mild|light|not spicy|low spice|kam spicy|less spicy|milder)\b", t
    ):
        params["max_spice"] = 2
    elif "spicy" in t or "hot food" in t:
        params["min_spice"] = 4 if "spicy" in t else 3
    avoid = []
    for a in c.ALLERGENS | set(c.ALIASES) | {"nuts", "nut"}:
        word = a.replace("_", r"[ _-]")
        if re.search(
            rf"\b(?:no|without|avoid|allergic to|allergy to|bina|exclude)\s+(?:any\s+)?(?:[a-z_]+(?:,| and| or)?\s+){{0,3}}{word}\b|\b{word}(?:[- ]free| allergy| nahi| mat)\b",
            t,
        ):
            avoid.append(a)
    params["exclude_allergens"] = c.normalize(avoid)
    eta = first(r"(\d+)\s*(?:mins?|minutes?)\b", t)
    if eta:
        params["max_eta"] = int(eta)
    stripped = re.sub(r"\d+\s*(?:mins?|minutes?)\b", "", t)
    cap = first(
        r"(?:under|below|less than|within|up to|budget(?: of)?|max(?:imum)?|at most|₹|rs\.?)\s*₹?\s*(\d+)",
        stripped,
    ) or first(r"(\d+)\s*(?:rupees|rs|ke andar|se kam)", stripped)
    qty = first(r"\b(?:make (?:it|that)|for|quantity|qty|x)\s+(\d+|\w+)\b", t)
    if not qty or (qty not in WORDS and not qty.isdigit()):
        qty = first(
            r"\b(\d+|one|two|three|four|five|six|ten|ek|do|teen|char|paanch|das)\s+(?!(?:minutes?|mins?|rs|rupees|se|ke|that|it|you)\b)[a-z]",
            t,
            "one",
        )
        if qty == cap or qty == eta or (" " + qty in restaurant_name):
            qty = "one"
    return params, number(qty), int(cap) if cap else None, swap


def summary(cart):
    return (
        ", ".join(
            f"{line['quantity']} × {line['name']} from {line['restaurant']}"
            for line in cart["items"]
        )
        + f" · ₹{cart['total']} · {cart['eta_minutes']} min"
    )


def read_state(user):
    with c.transaction() as db:
        row = db.execute(
            "SELECT state FROM conversations WHERE user=?", (user,)
        ).fetchone()
        return json.loads(row[0]) if row else {}


def write_state(user, state):
    with c.transaction(True) as db:
        db.execute(
            "INSERT OR REPLACE INTO conversations VALUES(?,?)",
            (user, json.dumps(state)),
        )


class Planner:
    def __init__(self, session, send):
        self.session = session
        self.send = send
        self.user = g.identity.get()
        self.state = read_state(self.user)

    async def call(self, tool, **args):
        await self.send(
            (
                "tool",
                {
                    "name": tool,
                    "arguments": {
                        k: v for k, v in args.items() if k != "confirmation_id"
                    },
                },
            )
        )
        res = await self.session.call_tool(tool, args)
        if res.isError:
            raise c.PolicyError(res.content[0].text.split(": ", 1)[-1])
        data = res.structuredContent
        if tool in ("view_cart", "add_to_cart"):
            await self.send(("cart", data))
        return data

    async def show(self):
        preview = await self.call("preview_order")
        if preview["total"] > self.state.get("cap", preview["budget"]) or any(
            not c.allowed(
                line, self.state.get("diet") or "nonveg", self.state.get("avoid", [])
            )
            for line in preview["items"]
        ):
            return "Your cart changed and no longer fits your request. Which item should I remove?"
        self.state["approval"] = preview.pop("confirmation_id")
        await self.send(("preview", preview))
        return (
            summary(preview)
            + f". Deliver to {preview['address']}, {preview['city']}. Place this order?"
        )

    async def run(self, text):
        t = text.strip().lower().rstrip(".! ")
        approval = self.state.pop("approval", None)
        if re.search(r"\b(don't|do not|never|skip)\b", t):
            return "I haven’t changed anything. What would you like instead?"
        if t in {
            "yes",
            "yes please",
            "confirm",
            "haan",
            "ha",
            "han",
            "yep",
            "place it",
            "confirm order",
        }:
            if not approval:
                cart = await self.call("view_cart")
                return (
                    await self.show()
                    if cart["items"]
                    else "Your cart is empty. What would you like to add?"
                )
            result = await self.call("place_order", confirmation_id=approval)
            if result["status"] == "RECONFIRM_REQUIRED":
                self.state["approval"] = result.pop("confirmation_id")
                await self.send(("preview", result))
                return f"This order costs ₹{result['total']}, above ₹2,000. Please confirm again. Place it?"
            self.state.clear()
            await self.send(("order", result))
            return f"Order {result['order_id']} placed for ₹{result['total']}. I’ll keep you updated here."
        if t in {
            "no",
            "no thanks",
            "nahi",
            "stop",
            "don't order",
            "do not order",
            "never mind",
            "cancel",
        }:
            return "I haven’t placed an order. Your cart is still here."
        if re.search(r"\b(track|status|cancel|usual|reorder|repeat|where is)\b", t):
            orders = (await self.call("list_orders"))["orders"]
            oid = first(r"\b(t[0-9a-f]{16})\b", t)
            order = next(
                (
                    o
                    for o in orders
                    if (
                        o["order_id"].lower() == oid
                        if oid
                        else o["status"] != "CANCELLED"
                    )
                ),
                None,
            )
            if not order:
                return "I can’t find a matching order. What would you like to eat?"
            if re.search(r"\b(usual|reorder|repeat)\b", t):
                cart = await self.call("view_cart")
                if cart["items"]:
                    return "Your cart already has food. Clear it before repeating the previous order?"
                if len(order["items"]) != 1:
                    return "Which dish from your last order should I add?"
                line = order["items"][0]
                await self.call(
                    "add_to_cart",
                    dish_id=line["id"],
                    quantity=line["quantity"],
                    expected_revision=cart["revision"],
                )
                return await self.show()
            cancel = "cancel" in t
            if (
                cancel
                and not oid
                and sum(o["status"] in ("PLACED", "ACCEPTED") for o in orders) > 1
            ):
                return "Which order ID should I cancel?"
            data = await self.call(
                "cancel_order" if cancel else "track_order", order_id=order["order_id"]
            )
            await self.send(("order", data))
            return f"Order {data['order_id']} · {data['status'].replace('_', ' ').title()}."
        cart = await self.call("view_cart")
        lines = cart["items"]
        if t in {
            "clear",
            "clear cart",
            "empty cart",
            "start over",
            "clear my cart",
            "new order",
        }:
            await self.call(
                "add_to_cart", action="clear", expected_revision=cart["revision"]
            )
            self.state.clear()
            return "Your cart is empty. What would you like to try?"
        options = self.state.pop("suggested", [])
        if not lines and not options:
            self.state.clear()
        if re.search(
            r"\b(preview|checkout|check out|review cart|place order|place my order|view cart|show cart)\b",
            t,
        ):
            return (
                await self.show()
                if lines
                else "Your cart is empty. What would you like to add?"
            )
        params, qty, cap, swap = parse(t)
        if (
            re.search(r"\b(?:allergic|allergy|allergies)\b", t)
            and not params["exclude_allergens"]
        ):
            return "I can only check the listed allergens. Which allergen should I exclude?"
        explicit = first(r"\b(d\d{4})\b", t)
        ordinal = first(r"\b(first|second|third)\b", t)
        if ordinal and options:
            index = ["first", "second", "third"].index(ordinal)
            if index >= len(options):
                return "Which of the listed dishes would you like?"
            explicit = options[index].lower()
        if explicit and explicit.upper() in options:
            qty = self.state.pop("suggested_qty", 1)
        adjust = bool(
            re.search(
                r"\b(make (?:it|that)|quantity|remove|take out|delete|another one|one more)\b",
                t,
            )
        )
        if not (
            params["query"]
            or params["cuisine"]
            or params["restaurant_name"]
            or params.get("min_spice")
            or params.get("max_spice")
            or params.get("max_eta")
            or explicit
            or swap
            or adjust
            or cap
            or re.search(
                r"\b(food|meal|lunch|dinner|breakfast|snack|surprise|recommend|hungry|kuch|khana)\b",
                t,
            )
        ):
            return "What dish or cuisine are you in the mood for?"
        if qty > 99 or qty < 1:
            return "How many portions would you like, from 1 to 99?"
        old = None
        if adjust or swap:
            before = re.split(r"\b(?:for|with|to)\b", t)[0]
            choices = [
                i
                for i in lines
                if (explicit and i["id"].lower() == explicit)
                or any(
                    w in i["name"].lower().split() for w in before.split() if w in TERMS
                )
            ]
            if len(choices) == 1:
                old = choices[0]
            elif (
                len(lines) == 1
                and not choices
                and not explicit
                and not any(w in TERMS for w in before.split())
            ):
                old = lines[0]
            else:
                return "Which dish should I change?"
        if adjust and not swap and ("remove" in t or "delete" in t or "take out" in t):
            updated = await self.call(
                "add_to_cart",
                action="remove",
                dish_id=old["id"],
                expected_revision=cart["revision"],
            )
            return (
                await self.show()
                if updated["items"]
                else "Removed. Your cart is empty."
            )
        cap = min(
            cart["budget"],
            cap if cap is not None else cart["budget"],
            self.state.get("cap", cart["budget"]),
        )
        avoid = sorted(set(params["exclude_allergens"] + self.state.get("avoid", [])))
        params["exclude_allergens"] = avoid
        ranking = ["nonveg", "eggetarian", "veg", "jain"]
        if self.state.get("diet") and ranking.index(self.state["diet"]) > ranking.index(
            params.get("diet", "nonveg")
        ):
            params["diet"] = self.state["diet"]
        if self.state.get("eta") is not None:
            params["max_eta"] = min(
                self.state["eta"], params.get("max_eta", self.state["eta"])
            )
        if any(
            set(i["allergens"]) & set(avoid)
            or not c.allowed(i, params.get("diet", "nonveg"), avoid)
            for i in lines
            if i != old
        ):
            return "The current cart conflicts with those restrictions. Should we start over?"
        remaining = cap - cart["total"] + (old["subtotal"] if old else 0)
        if swap:
            qty = old["quantity"]
            if "less spicy" in t or "milder" in t or "kam spicy" in t:
                if old["spice_level"] == 1:
                    return "That dish is already at the lowest spice level. Which dish would you prefer?"
                params["max_spice"] = old["spice_level"] - 1
        if adjust and not swap:
            if "one more" in t or "another" in t:
                qty = old["quantity"] + 1
            choice = old
        else:
            params["max_price"] = max(0, remaining // qty)
            if explicit:
                dish = c.DISHES.get(explicit.upper())
                if not dish:
                    return "I couldn’t find that dish. Which one would you like?"
                params["query"] = ""
                params["cuisine"] = ""
                options = (
                    await self.call(
                        "get_menu",
                        restaurant_id=dish["restaurant_id"],
                        **{
                            k: v
                            for k, v in params.items()
                            if k not in ("restaurant_name", "cuisine")
                        },
                    )
                )["dishes"]
                choice = next((i for i in options if i["id"] == dish["id"]), None)
            else:
                matches = (await self.call("search_restaurants", **params))[
                    "restaurants"
                ]
                choice = next(
                    (
                        r["best_dish"]
                        for r in matches
                        if not old or r["best_dish"]["id"] != old["id"]
                    ),
                    None,
                )
            if not choice:
                if qty > 1 and (cap <= 2000 or remaining <= 0):
                    alternatives = (
                        await self.call(
                            "search_restaurants",
                            **{**params, "max_price": max(0, remaining)},
                        )
                    )["restaurants"]
                    warning = (
                        " Orders over ₹2,000 need two approvals." if qty >= 8 else ""
                    )
                    if not alternatives:
                        return f"I couldn’t find {params['query'] or 'that dish'} in {cart['city']} within ₹{cap}.{warning} Would you like another dish?"
                    return f"I couldn’t fit {qty} portions within ₹{cap}.{warning} Would you like fewer portions?"
                return f"No matching option in {cart['city']} fits your diet, allergens, time and ₹{cap} limit. Would you like a different dish?"
            if (
                not swap
                and re.search(
                    r"\b(show|find|suggest|recommend|options|list|what are)\b", t
                )
                and "order" not in t
                and not explicit
            ):
                suggestions = [r["best_dish"] for r in matches[:3]]
                self.state.update(
                    suggested=[d["id"] for d in suggestions],
                    suggested_qty=qty,
                    cap=cap,
                    avoid=avoid,
                    diet=params.get("diet"),
                    eta=params.get("max_eta"),
                )
                await self.send(("options", suggestions))
                return "Here are my picks. Which would you like?"
        if choice["price"] * qty > remaining or not c.allowed(
            choice, params.get("diet", "nonveg"), avoid
        ):
            return f"That change conflicts with your restrictions or ₹{cap} limit. Would you like something else?"
        self.state.update(
            cap=cap, avoid=avoid, diet=params.get("diet"), eta=params.get("max_eta")
        )
        await self.call(
            "add_to_cart",
            dish_id=choice["id"],
            quantity=qty,
            action="swap" if swap else "set" if adjust else "add",
            replace_dish_id=old["id"] if old else None,
            expected_revision=cart["revision"],
        )
        return await self.show()


async def respond(text):
    queue = asyncio.Queue()

    async def produce():
        try:
            async with LOCKS[g.identity.get() % len(LOCKS)]:
                # Use the official SDK and the same authenticated ASGI endpoint, without a loopback socket.
                async with (
                    httpx.AsyncClient(
                        transport=httpx.ASGITransport(app=g.Auth(g.transport)),
                        headers={"Authorization": "Bearer " + g.credential.get()},
                    ) as http,
                    streamable_http_client(
                        "http://localhost/mcp", http_client=http
                    ) as (r, w, _),
                    ClientSession(r, w) as session,
                ):
                    await session.initialize()
                    agent = Planner(session, queue.put)
                    try:
                        reply = await agent.run(text)
                    except c.PolicyError as exc:
                        reply = str(exc)
                    write_state(agent.user, agent.state)
                for part in re.findall(r"\S+\s*", reply):
                    await queue.put(("delta", part))
                    if os.getenv("TWIGGY_FAST") != "1":
                        await asyncio.sleep(0.025)
        except Exception:
            logging.getLogger(__name__).exception("Genie turn failed")
            await queue.put(
                (
                    "error",
                    "The tool connection failed. Please review your cart and orders before retrying.",
                )
            )
        finally:
            await queue.put(("done", {}))

    worker = asyncio.create_task(produce())
    try:
        while True:
            kind, data = await queue.get()
            yield kind, data
            if kind == "done":
                break
    finally:
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker
