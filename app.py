import asyncio
import json
import os
import sqlite3
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import FastAPI, Query, Request
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import Field

import commerce as c
import gateway as g
from genie import respond


@asynccontextmanager
async def lifespan(app):
    c.init()
    async with g.mcp.session_manager.run():
        yield


app = FastAPI(title="Twiggy Commerce", lifespan=lifespan)
app.add_middleware(g.Auth)
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["localhost", "127.0.0.1", "testserver"]
    + [h.split(":")[0] for h in os.getenv("TWIGGY_HOSTS", "").split(",") if h],
)


@app.exception_handler(c.PolicyError)
async def rejected(request, exc):
    return JSONResponse({"detail": str(exc)}, status_code=409)


class Credentials(c.Model):
    email: str = Field(pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$", max_length=254)
    password: str = Field(min_length=8, max_length=128)


class Signup(Credentials):
    profile: c.Profile


@app.post("/api/signup")
def signup(body: Signup):
    try:
        return c.create(body.profile, body.email.lower(), body.password)
    except sqlite3.IntegrityError:
        raise c.PolicyError("Email already registered")


@app.post("/api/login")
def login(body: Credentials):
    return c.login(body.email.lower(), body.password)


@app.post("/api/logout")
def logout():
    with c.transaction(True) as db:
        db.execute(
            "DELETE FROM sessions WHERE digest=?", (c.digest(g.credential.get()),)
        )
    return {"ok": True}


@app.post("/api/eval/token")
def token(profile: c.Profile):
    return c.create(profile)


app.get("/api/profile")(g.current)


@app.post("/api/group")
def group():
    return c.invite(g.identity.get())


@app.delete("/api/group")
def close_group():
    with c.transaction(True) as db:
        db.execute("DELETE FROM invites WHERE user=?", (g.identity.get(),))
    return {"ok": True}


class Contribution(c.Model):
    invite: str = Field(max_length=100)
    revision: int


@app.post("/api/group/contribute")
def contribute(body: Contribution):
    return c.contribute(g.identity.get(), body.invite, body.revision)


@app.put("/api/profile")
def save(profile: c.Profile):
    return c.save_profile(g.identity.get(), profile)


@app.get("/api/restaurants")
def search(
    query: str = "",
    cuisine: str = "",
    restaurant_name: str = "",
    city: str | None = None,
    veg_only: bool = False,
    diet: c.Diet | None = None,
    exclude_allergens: Annotated[list[str] | None, Query()] = None,
    max_price: g.Price | None = None,
    max_eta: g.Price | None = None,
    min_rating: g.Rating = 0,
    min_spice: g.Spice = 1,
    max_spice: g.Spice = 5,
) -> c.SearchResult:
    return g.search_restaurants(**locals())


@app.get("/api/restaurants/{restaurant_id}/menu")
def menu(
    restaurant_id: str,
    query: str = "",
    max_price: g.Price | None = None,
    max_eta: g.Price | None = None,
) -> c.Menu:
    return g.get_menu(**locals())


class Edit(c.Model):
    dish_id: str = ""
    quantity: g.Quantity = 1
    action: c.Action = "add"
    replace_dish_id: str | None = None
    expected_revision: int | None = None


@app.post("/api/cart")
def edit(body: Edit) -> c.Cart:
    return g.add_to_cart(**body.model_dump())


class Confirmation(c.Model):
    confirmation_id: str


@app.post("/api/orders")
def place(body: Confirmation) -> c.Placement:
    return g.place_order(body.confirmation_id)


app.get("/api/cart")(g.view_cart)
app.post("/api/orders/preview")(g.preview_order)
app.get("/api/orders")(g.list_orders)
app.get("/api/orders/{order_id}")(g.track_order)
app.post("/api/orders/{order_id}/cancel")(g.cancel_order)


class Message(c.Model):
    text: str = Field(min_length=1, max_length=800)


def event(kind, data):
    return f"event: {kind}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


stream_headers = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}


@app.post("/api/chat")
async def chat(body: Message):
    async def events():
        async for kind, data in respond(body.text):
            yield event(kind, data)

    return StreamingResponse(
        events(), media_type="text/event-stream", headers=stream_headers
    )


@app.get("/api/events")
async def updates(request: Request):
    async def events():
        last = None
        while not await request.is_disconnected() and c.authenticate(
            g.credential.get()
        ):
            state = [(o.order_id, o.status) for o in g.list_orders().orders]
            with c.transaction() as db:
                revision = db.execute(
                    "SELECT revision FROM carts WHERE user=?", (g.identity.get(),)
                ).fetchone()[0]
            if (state, revision) != last:
                yield event("update", {"orders": state, "revision": revision})
                last = (state, revision)
            else:
                yield ": keepalive\n\n"
            await asyncio.sleep(2)

    return StreamingResponse(
        events(), media_type="text/event-stream", headers=stream_headers
    )


@app.get("/")
def home():
    return FileResponse(
        c.ROOT / "static" / "index.html", headers={"Cache-Control": "no-cache"}
    )


@app.get("/health")
def health():
    return {"restaurants": len(c.RESTAURANTS), "dishes": len(c.DISHES)}


app.mount("/static", StaticFiles(directory=c.ROOT / "static"))
app.mount("/", g.transport)
