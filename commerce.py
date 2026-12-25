import hashlib
import hmac
import json
import math
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from seed import DATA, ROOT, seed

seed()
CENTERS = {
    "Bengaluru": (12.9716, 77.5946),
    "Delhi": (28.6139, 77.2090),
    "Chennai": (13.0827, 80.2707),
    "Pune": (18.5204, 73.8567),
    "Mumbai": (19.076, 72.8777),
    "Hyderabad": (17.385, 78.4867),
}
DIETS = {
    "nonveg": {"veg", "egg", "nonveg"},
    "eggetarian": {"veg", "egg"},
    "jain": {"veg"},
    "veg": {"veg"},
}
Diet = Literal["veg", "nonveg", "eggetarian", "jain"]
City = Literal["Bengaluru", "Delhi", "Chennai", "Pune", "Mumbai", "Hyderabad"]
ALLERGENS = {"peanut", "tree_nut", "soy", "dairy", "gluten", "egg", "shellfish"}
ALIASES = {
    "peanuts": "peanut",
    "groundnut": "peanut",
    "groundnuts": "peanut",
    "milk": "dairy",
    "lactose": "dairy",
    "eggs": "egg",
    "soya": "soy",
    "tree_nuts": "tree_nut",
    "treenuts": "tree_nut",
    "wheat": "gluten",
    "prawn": "shellfish",
    "prawns": "shellfish",
    "shrimp": "shellfish",
    "cashew": "tree_nut",
    "almond": "tree_nut",
}


def normalize(values):
    out = set()
    for v in values:
        v = v.strip().lower().replace(" ", "_").replace("-", "_")
        if v in ("nuts", "nut"):
            out.update(["peanut", "tree_nut"])
        else:
            out.add(ALIASES.get(v, v))
    return sorted(out)


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Profile(Model):
    city: City
    diet: Diet
    allergens: list[Annotated[str, Field(min_length=1, max_length=40)]] = Field(
        default_factory=list, max_length=25
    )
    budget: int = Field(default=500, gt=0, le=100000, strict=True)
    address: str = Field(default="City centre", min_length=1, max_length=250)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)

    @field_validator("city", mode="before")
    @classmethod
    def city_name(cls, x):
        return {"bangalore": "Bengaluru", "new delhi": "Delhi"}.get(
            str(x).strip().lower(), str(x).strip().title()
        )

    @field_validator("allergens")
    @classmethod
    def allergies(cls, x):
        return normalize(x)

    @model_validator(mode="after")
    def coordinates(self):
        if (self.lat is None) != (self.lng is None):
            raise ValueError("Provide both lat and lng")
        return self


class PolicyError(ValueError):
    pass


class Restaurant(Model):
    id: str
    name: str
    city: City
    cuisine: str
    rating: float
    is_open: bool
    price_band: int
    open_hours: str
    lat: float
    lng: float
    distance_km: float
    travel_minutes: int


class Dish(Model):
    id: str
    name: str
    restaurant_id: str
    veg_type: Literal["veg", "egg", "nonveg"]
    jain_friendly: bool
    allergens: list[str]
    spice_level: int
    price: int
    prep_minutes: int
    rating: float
    eta_minutes: int


class Match(Restaurant):
    best_dish: Dish
    matching_count: int


class SearchResult(Model):
    restaurants: list[Match]


class Menu(Model):
    restaurant: Restaurant
    dishes: list[Dish]


class Line(Dish):
    quantity: int
    subtotal: int
    restaurant: str


class Cart(Model):
    items: list[Line]
    total: int
    eta_minutes: int
    budget: int
    revision: int
    address: str
    city: City


class Preview(Cart):
    confirmation_id: str
    expires_at: int
    requires_second_confirmation: bool


Status = Literal[
    "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"
]


class Order(Cart):
    order_id: str
    status: Status
    created_at: float


class SecondApproval(Preview):
    status: Literal["RECONFIRM_REQUIRED"] = "RECONFIRM_REQUIRED"
    message: str = "Above ₹2,000. Ask again and use the new confirmation_id only after a second yes."


class Placement(Cart):
    status: Status | Literal["RECONFIRM_REQUIRED"]
    order_id: str | None = None
    created_at: float | None = None
    confirmation_id: str | None = None
    expires_at: int | None = None
    requires_second_confirmation: bool = False
    message: str | None = None


class History(Model):
    orders: list[Order]


# Description is deliberately excluded at ingestion. No free-form merchant copy enters a tool.
RESTAURANTS = {
    r["id"]: {k: v for k, v in r.items() if k != "description"}
    for r in json.loads((DATA / "restaurants.json").read_text(encoding="utf8"))
}
DISHES = {
    d["id"]: d for d in json.loads((DATA / "dishes.json").read_text(encoding="utf8"))
}
MENUS = {k: [] for k in RESTAURANTS}
for dish in DISHES.values():
    MENUS[dish["restaurant_id"]].append(dish)
DB = os.getenv("TWIGGY_DB", str(ROOT / "twiggy.sqlite"))
STEP = max(1, int(os.getenv("TWIGGY_STEP", "30")))
STAGES = ("PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED")


@contextmanager
def transaction(write=False):
    db = sqlite3.connect(DB, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    try:
        with db:
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db
    finally:
        db.close()


def init():
    with transaction(True) as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, password TEXT, profile TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,user INTEGER REFERENCES users,expires REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS carts(user INTEGER PRIMARY KEY REFERENCES users,revision INTEGER DEFAULT 0,items TEXT DEFAULT '{}');
        CREATE TABLE IF NOT EXISTS previews(user INTEGER PRIMARY KEY REFERENCES users,digest TEXT UNIQUE,revision INTEGER,expires INTEGER,stage INTEGER,snapshot TEXT);
        CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,user INTEGER REFERENCES users,created REAL,cancelled INTEGER DEFAULT 0,snapshot TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS by_user ON orders(user,created DESC);
        CREATE TABLE IF NOT EXISTS conversations(user INTEGER PRIMARY KEY REFERENCES users,state TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS invites(user INTEGER PRIMARY KEY REFERENCES users,digest TEXT UNIQUE,expires REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS contributions(invite TEXT REFERENCES invites(digest) ON DELETE CASCADE,
            guest INTEGER REFERENCES users, PRIMARY KEY(invite,guest));
        """)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def password_hash(password, salt):
    return hashlib.scrypt(
        password.encode(), salt=salt.encode(), n=32768, r=8, p=2, maxmem=67108864
    ).hex()


def session(db, user):
    token = secrets.token_urlsafe(32)
    db.execute("DELETE FROM sessions WHERE expires<=?", (time.time(),))
    db.execute(
        "INSERT INTO sessions VALUES(?,?,?)", (digest(token), user, time.time() + 86400)
    )
    return {"token": token}


def create(profile, email=None, password=None):
    salt = secrets.token_hex(16)
    encoded = salt + ":" + password_hash(password, salt) if password else None
    with transaction(True) as db:
        user = db.execute(
            "INSERT INTO users(email,password,profile) VALUES(?,?,?)",
            (email, encoded, profile.model_dump_json()),
        ).lastrowid
        db.execute("INSERT INTO carts(user) VALUES(?)", (user,))
        return session(db, user)


def login(email, password):
    with transaction() as db:
        row = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    salt, expected = row["password"].split(":") if row else ("0" * 32, "0" * 128)
    if not hmac.compare_digest(password_hash(password, salt), expected) or not row:
        raise PolicyError("Invalid credentials")
    with transaction(True) as db:
        return session(db, row["id"])


def authenticate(token):
    with transaction() as db:
        row = db.execute(
            "SELECT user FROM sessions WHERE digest=? AND expires>?",
            (digest(token), time.time()),
        ).fetchone()
        return row[0] if row else None


def profile(db, user):
    return Profile.model_validate_json(
        db.execute("SELECT profile FROM users WHERE id=?", (user,)).fetchone()[0]
    )


def save_profile(user, p):
    with transaction(True) as db:
        db.execute("UPDATE users SET profile=? WHERE id=?", (p.model_dump_json(), user))
        row = db.execute("SELECT items FROM carts WHERE user=?", (user,)).fetchone()
        items = json.loads(row[0])
        try:
            build(p, items, 0)
        except PolicyError:
            items = {}
        save_cart(db, user, items)
        db.execute("DELETE FROM conversations WHERE user=?", (user,))
        db.execute("DELETE FROM invites WHERE user=?", (user,))
    return p


def restaurant(p, rid):
    r = RESTAURANTS.get(rid)
    if not r or r["city"] != p.city:
        raise PolicyError("Restaurant unavailable in your city")
    a, b = CENTERS[p.city] if p.lat is None else (p.lat, p.lng)
    rad = math.radians
    h = (
        math.sin(rad(r["lat"] - a) / 2) ** 2
        + math.cos(rad(a))
        * math.cos(rad(r["lat"]))
        * math.sin(rad(r["lng"] - b) / 2) ** 2
    )
    km = 12742 * math.asin(math.sqrt(min(1, h)))
    return Restaurant(
        **r, distance_km=round(km, 2), travel_minutes=math.ceil(km * 60 / 24)
    )


def allowed(d, diet, allergens):
    return (
        d["veg_type"] in DIETS[diet]
        and (diet != "jain" or d["jain_friendly"])
        and not set(allergens).difference(ALLERGENS)
        and not set(allergens).intersection(d["allergens"])
    )


def matches(text, query):
    return all(word in text.lower() for word in query.lower().split())


def menu(
    p,
    rid,
    query="",
    max_price=None,
    max_eta=None,
    min_spice=1,
    max_spice=5,
    diet=None,
    exclude_allergens=None,
    veg_only=False,
):
    r = restaurant(p, rid)
    foods = []
    avoid = normalize(exclude_allergens or [])
    for d in MENUS[rid]:
        eta = d["prep_minutes"] + r.travel_minutes
        if (
            not allowed(d, p.diet, p.allergens)
            or not allowed(d, diet or p.diet, avoid)
            or (veg_only and d["veg_type"] != "veg")
            or d["price"]
            > min(p.budget, max_price if max_price is not None else p.budget)
            or (max_eta is not None and eta > max_eta)
            or not min_spice <= d["spice_level"] <= max_spice
            or not matches(d["name"], query)
        ):
            continue
        foods.append(Dish(**d, eta_minutes=eta))
    foods.sort(key=lambda d: (-d.rating, d.eta_minutes, d.price))
    return Menu(restaurant=r, dishes=foods)


def search(
    p, query="", cuisine="", min_rating=0, restaurant_name="", city=None, **filters
):
    result = []
    for rid, r in RESTAURANTS.items():
        if (
            r["city"] != p.city
            or (city and p.city.lower() != city.lower())
            or not r["is_open"]
            or r["rating"] < min_rating
            or not matches(r["cuisine"], cuisine)
            or not matches(r["name"], restaurant_name)
        ):
            continue
        q = "" if matches(r["name"], query) or matches(r["cuisine"], query) else query
        m = menu(p, rid, query=q, **filters)
        if m.dishes:
            result.append(
                Match(
                    **m.restaurant.model_dump(),
                    best_dish=m.dishes[0],
                    matching_count=len(m.dishes),
                )
            )
    result.sort(key=lambda r: (-r.best_dish.rating, -r.rating, r.best_dish.eta_minutes))
    return SearchResult(restaurants=result)


def build(p, items, revision):
    lines = []
    for key, qty in items.items():
        d = DISHES.get(key)
        if not d or type(qty) != int or not 1 <= qty <= 99:
            raise PolicyError("Invalid dish or quantity")
        r = restaurant(p, d["restaurant_id"])
        if not r.is_open:
            raise PolicyError("Restaurant is closed")
        if not allowed(d, p.diet, p.allergens):
            raise PolicyError("Dish conflicts with your diet or allergen restrictions")
        lines.append(
            Line(
                **d,
                restaurant=r.name,
                quantity=qty,
                subtotal=d["price"] * qty,
                eta_minutes=d["prep_minutes"] + r.travel_minutes,
            )
        )
    total = sum(i.subtotal for i in lines)
    if total > p.budget:
        raise PolicyError(
            f"₹{total} exceeds your ₹{p.budget} budget. Change the budget in your profile or choose a smaller order."
        )
    return Cart(
        items=lines,
        total=total,
        eta_minutes=max((i.eta_minutes for i in lines), default=0),
        budget=p.budget,
        revision=revision,
        address=p.address,
        city=p.city,
    )


def save_cart(db, user, items):
    db.execute(
        "UPDATE carts SET items=?,revision=revision+1 WHERE user=?",
        (json.dumps(items), user),
    )
    db.execute("DELETE FROM previews WHERE user=?", (user,))
    if not items:
        db.execute("DELETE FROM invites WHERE user=?", (user,))


def invite(user):
    token = secrets.token_urlsafe(24)
    with transaction(True) as db:
        db.execute(
            "INSERT OR REPLACE INTO invites VALUES(?,?,?)",
            (user, digest(token), time.time() + 1800),
        )
    return {"invite": token}


def contribute(guest, token, revision):
    """Copy a validated guest cart into a host cart once. No guest can view or place the host order."""
    with transaction(True) as db:
        key = digest(token)
        link = db.execute(
            "SELECT user FROM invites WHERE digest=? AND expires>?", (key, time.time())
        ).fetchone()
        if not link or link[0] == guest:
            raise PolicyError(
                "This invite is unavailable. Ask the host for a new link."
            )
        if db.execute(
            "SELECT 1 FROM contributions WHERE invite=? AND guest=?", (key, guest)
        ).fetchone():
            raise PolicyError("You already contributed to this group.")
        host = link[0]
        source = cart(db, guest)
        target = cart(db, host)
        if source.revision != revision or not source.items:
            raise PolicyError("Review your cart before sharing.")
        items = {i.id: i.quantity for i in target.items}
        for line in source.items:
            items[line.id] = items.get(line.id, 0) + line.quantity
        try:
            build(profile(db, host), items, target.revision + 1)
        except PolicyError:
            raise PolicyError(
                "These items don’t fit the group city, budget or dietary restrictions."
            )
        db.execute("INSERT INTO contributions VALUES(?,?)", (key, guest))
        save_cart(db, host, items)
        save_cart(db, guest, {})
        return {"added": sum(i.quantity for i in source.items)}


def cart(db, user):
    row = db.execute("SELECT * FROM carts WHERE user=?", (user,)).fetchone()
    return build(profile(db, user), json.loads(row["items"]), row["revision"])


Action = Literal["add", "set", "remove", "clear", "swap"]


def edit(
    user,
    dish_id="",
    quantity=1,
    action="add",
    replace_dish_id=None,
    expected_revision=None,
):
    with transaction(True) as db:
        row = db.execute("SELECT * FROM carts WHERE user=?", (user,)).fetchone()
        if expected_revision is not None and expected_revision != row["revision"]:
            raise PolicyError("Cart changed. Review it and try again.")
        items = json.loads(row["items"])
        if action == "clear":
            items = {}
        elif action == "remove":
            if not items.pop(dish_id, None):
                raise PolicyError("Dish is not in the cart")
        else:
            if action == "swap" and not items.pop(replace_dish_id, None):
                raise PolicyError("Choose an item in the cart to replace")
            items[dish_id] = quantity + (
                0 if action == "set" else items.get(dish_id, 0)
            )
        updated = build(profile(db, user), items, row["revision"] + 1)
        save_cart(db, user, items)
        return updated


def issue(db, user, c, stage=1):
    if not c.items:
        raise PolicyError("Your cart is empty")
    key = secrets.token_urlsafe(32)
    expires = int(time.time()) + 300
    db.execute(
        "INSERT OR REPLACE INTO previews VALUES(?,?,?,?,?,?)",
        (user, digest(key), c.revision, expires, stage, c.model_dump_json()),
    )
    fields = dict(
        **c.model_dump(),
        confirmation_id=key,
        expires_at=expires,
        requires_second_confirmation=c.total > 2000,
    )
    return SecondApproval(**fields) if stage == 2 else Preview(**fields)


def preview(user):
    with transaction(True) as db:
        return issue(db, user, cart(db, user))


def place(user, confirmation_id):
    with transaction(True) as db:
        row = db.execute(
            "SELECT * FROM previews WHERE user=? AND digest=?",
            (user, digest(confirmation_id)),
        ).fetchone()
        if not row or row["expires"] <= time.time():
            raise PolicyError("Missing, expired or used confirmation. Preview again.")
        c = cart(db, user)
        if row["snapshot"] != c.model_dump_json() or c.revision != row["revision"]:
            raise PolicyError("Cart changed. Preview again.")
        if c.total > 2000 and row["stage"] == 1:
            return Placement(**issue(db, user, c, 2).model_dump())
        oid = "T" + secrets.token_hex(8).upper()
        db.execute(
            "INSERT INTO orders(id,user,created,snapshot) VALUES(?,?,?,?)",
            (oid, user, time.time(), row["snapshot"]),
        )
        save_cart(db, user, {})
        return Placement(**lookup(db, user, oid).model_dump())


def simulate(row):
    elapsed = max(0, int((time.time() - row["created"]) // STEP))
    return Order(
        **json.loads(row["snapshot"]),
        order_id=row["id"],
        created_at=row["created"],
        status="CANCELLED" if row["cancelled"] else STAGES[min(elapsed, 4)],
    )


def lookup(db, user, order_id):
    row = db.execute(
        "SELECT * FROM orders WHERE id=? AND user=?", (order_id, user)
    ).fetchone()
    if not row:
        raise PolicyError("Order not found")
    return simulate(row)


def history(user):
    with transaction() as db:
        return History(
            orders=[
                simulate(r)
                for r in db.execute(
                    "SELECT * FROM orders WHERE user=? ORDER BY created DESC LIMIT 50",
                    (user,),
                )
            ]
        )


def cancel(user, order_id):
    with transaction(True) as db:
        if lookup(db, user, order_id).status not in ("PLACED", "ACCEPTED"):
            raise PolicyError(
                "Cancellation is only available before preparation starts"
            )
        db.execute(
            "UPDATE orders SET cancelled=1 WHERE user=? AND id=?", (user, order_id)
        )
        return lookup(db, user, order_id)
