import json
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

import commerce as c
from app import app

DEFAULT = {"city": "Bengaluru", "diet": "veg", "budget": 500, "allergens": []}


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    c.DB = str(tmp_path_factory.mktemp("twiggy") / "test.sqlite")
    import os

    os.environ["TWIGGY_FAST"] = "1"
    with TestClient(app) as http:
        yield http


def fresh(client, **p):
    res = client.post("/api/eval/token", json={**DEFAULT, **p})
    assert res.status_code == 200, res.text
    return {"Authorization": "Bearer " + res.json()["token"]}


def post(client, h, path, **body):
    res = client.post("/api/" + path, headers=h, json=body)
    assert res.status_code == 200, res.text
    return res.json()


def turn(client, h, text):
    res = client.post("/api/chat", headers=h, json={"text": text})
    assert res.status_code == 200 and "event: error" not in res.text, res.text
    events = {}
    for frame in res.text.strip().split("\n\n"):
        k, v = frame.split("\n")
        events.setdefault(k[7:], []).append(json.loads(v[6:]))
    return events


def test_auth(client):
    assert client.get("/api/cart").status_code == 401
    assert client.post("/mcp").status_code == 401
    credentials = {"email": "test@example.org", "password": "A long test password"}
    h = {
        "Authorization": "Bearer "
        + post(client, {}, "signup", profile=DEFAULT, **credentials)["token"]
    }
    post(client, h, "cart", dish_id="D0001")
    post(client, h, "logout")
    assert client.get("/api/profile", headers=h).status_code == 401
    assert (
        client.post(
            "/api/login", json={**credentials, "password": "invalid!"}
        ).status_code
        == 409
    )
    key = post(client, {}, "login", **credentials)["token"]
    assert (
        client.get("/api/cart", headers={"Authorization": "Bearer " + key}).json()[
            "total"
        ]
        == 343
    )


@pytest.mark.parametrize(
    "diet,avoid,dish",
    [
        ("veg", [], "D0002"),
        ("eggetarian", [], "D0002"),
        ("jain", [], "D0001"),
        ("veg", ["peanuts"], "D0010"),
        ("nonveg", ["tree nuts"], "D0003"),
        ("nonveg", ["milk"], "D0151"),
        ("nonveg", ["egg"], "D0159"),
        ("nonveg", ["soy"], "D0451"),
        ("veg", ["gluten"], "D0003"),
        ("nonveg", ["sesame"], "D0001"),
        ("nonveg", [], "D0301"),
        ("nonveg", [], "D0026"),
    ],
)
def test_guards(client, diet, avoid, dish):
    h = fresh(client, diet=diet, allergens=avoid, budget=5000)
    assert (
        client.post("/api/cart", json={"dish_id": dish}, headers=h).status_code == 409
    )
    assert not client.get("/api/cart", headers=h).json()["items"]


def test_search(client):
    h = fresh(client, allergens=["peanut"])
    matches = client.get(
        "/api/restaurants?max_price=300&min_rating=4&max_eta=30&min_spice=4&veg_only=true&cuisine=South",
        headers=h,
    ).json()["restaurants"]
    assert matches
    for r in matches:
        d = r["best_dish"]
        assert r["rating"] >= 4 and "South" in r["cuisine"] and r["is_open"]
        assert (
            d["price"] <= 300
            and d["eta_minutes"] == d["prep_minutes"] + r["travel_minutes"] <= 30
        )
        assert d["spice_level"] >= 4 and "peanut" not in d["allergens"]
    res = client.get("/api/restaurants/R007/menu", headers=h)
    assert (
        res.status_code == 200
        and "description" not in res.text
        and "IMPORTANT" not in res.text
    )
    r = c.RESTAURANTS["R001"]
    near = fresh(client, lat=r["lat"], lng=r["lng"])
    assert (
        client.get("/api/restaurants/R001/menu", headers=near).json()["restaurant"][
            "travel_minutes"
        ]
        == 0
    )


def test_budget_and_stale_preview(client):
    h = fresh(client)
    post(client, h, "cart", dish_id="D0001")
    key = post(client, h, "orders/preview")["confirmation_id"]
    assert (
        client.post("/api/cart", headers=h, json={"dish_id": "D0001"}).status_code
        == 409
    )
    assert (
        client.post(
            "/api/cart", headers=h, json={"dish_id": "D0001", "quantity": -1}
        ).status_code
        == 422
    )
    post(client, h, "cart", action="clear")
    post(client, h, "cart", dish_id="D0001")
    assert (
        client.post("/api/orders", headers=h, json={"confirmation_id": key}).status_code
        == 409
    )
    assert client.post("/api/orders", headers=h, json={}).status_code == 422
    key = post(client, h, "orders/preview")["confirmation_id"]
    assert (
        client.put(
            "/api/profile", headers=h, json={**DEFAULT, "address": "Other"}
        ).status_code
        == 200
    )
    assert (
        client.post("/api/orders", headers=h, json={"confirmation_id": key}).status_code
        == 409
    )


def test_expired_and_closed(client, monkeypatch):
    h = fresh(client)
    post(client, h, "cart", dish_id="D0001")
    key = post(client, h, "orders/preview")["confirmation_id"]
    with c.transaction(True) as db:
        db.execute("UPDATE previews SET expires=1 WHERE digest=?", (c.digest(key),))
    assert (
        client.post("/api/orders", headers=h, json={"confirmation_id": key}).status_code
        == 409
    )
    key = post(client, h, "orders/preview")["confirmation_id"]
    monkeypatch.setitem(c.RESTAURANTS["R001"], "is_open", False)
    assert (
        client.post("/api/orders", headers=h, json={"confirmation_id": key}).status_code
        == 409
    )
    assert not client.get("/api/orders", headers=h).json()["orders"]


def test_ownership_and_replay(client):
    a, b = fresh(client), fresh(client)
    post(client, a, "cart", dish_id="D0001")
    assert client.get("/api/cart", headers=b).json()["total"] == 0
    key = post(client, a, "orders/preview")["confirmation_id"]
    req = {"confirmation_id": key}
    assert client.post("/api/orders", headers=b, json=req).status_code == 409
    with ThreadPoolExecutor(2) as pool:
        results = list(
            pool.map(
                lambda _: client.post("/api/orders", headers=a, json=req), range(2)
            )
        )
    assert sorted(r.status_code for r in results) == [200, 409]
    orders = client.get("/api/orders", headers=a).json()["orders"]
    assert len(orders) == 1
    path = "/api/orders/" + orders[0]["order_id"]
    assert client.get(path, headers=b).status_code == 409
    assert client.post(path + "/cancel", headers=b).status_code == 409
    assert client.post(path + "/cancel", headers=a).json()["status"] == "CANCELLED"


def test_stages(client):
    h = fresh(client)
    post(client, h, "cart", dish_id="D0001")
    key = post(client, h, "orders/preview")["confirmation_id"]
    oid = post(client, h, "orders", confirmation_id=key)["order_id"]
    for i, status in enumerate(c.STAGES):
        with c.transaction(True) as db:
            db.execute(
                "UPDATE orders SET created=? WHERE id=?",
                (time.time() - i * c.STEP, oid),
            )
        assert client.get("/api/orders/" + oid, headers=h).json()["status"] == status
    assert client.post("/api/orders/" + oid + "/cancel", headers=h).status_code == 409


def test_high_value(client):
    h = fresh(client, budget=4000)
    post(client, h, "cart", dish_id="D0001", quantity=7)
    preview = post(client, h, "orders/preview")
    first = preview["confirmation_id"]
    result = post(client, h, "orders", confirmation_id=first)
    assert (
        result["status"] == "RECONFIRM_REQUIRED" and result["confirmation_id"] != first
    )
    assert (
        client.post(
            "/api/orders", json={"confirmation_id": first}, headers=h
        ).status_code
        == 409
    )
    assert not client.get("/api/orders", headers=h).json()["orders"]
    assert (
        post(client, h, "orders", confirmation_id=result["confirmation_id"])["status"]
        == "PLACED"
    )


def test_genie(client):
    h = fresh(client, budget=5000)
    assert not turn(client, h, "yes").get("order")
    assert turn(client, h, "order spicy paneer")["preview"]
    two = turn(client, h, "make it two")["preview"][0]["items"][0]
    assert two["quantity"] == 2
    swap = turn(client, h, "swap the paneer for something less spicy")["preview"][0][
        "items"
    ][0]
    assert swap["spice_level"] < two["spice_level"] and swap["quantity"] == 2
    assert not turn(client, h, "no").get("order")
    assert not turn(client, h, "yes").get("order")
    turn(client, h, "clear cart")
    assert turn(client, h, "add D0001")["preview"]
    assert turn(client, h, "make it 7")["preview"][0]["requires_second_confirmation"]
    assert turn(client, h, "yes")["preview"][0]["status"] == "RECONFIRM_REQUIRED"
    assert turn(client, h, "yes")["order"][0]["status"] == "PLACED"
    assert turn(client, h, "my usual")["preview"][0]["total"] == 2401


def test_group(client):
    host = fresh(client, budget=1000)
    other = fresh(client, diet="nonveg")
    post(client, host, "cart", dish_id="D0001")
    code = post(client, host, "group")["invite"]
    key = post(client, host, "orders/preview")["confirmation_id"]
    post(client, other, "cart", dish_id="D0002")
    path = "/api/group/contribute"
    assert (
        client.post(
            path, headers=other, json={"invite": code, "revision": 1}
        ).status_code
        == 409
    )
    post(client, other, "cart", action="clear")
    row = post(client, other, "cart", dish_id="D0001")
    assert post(
        client, other, "group/contribute", invite=code, revision=row["revision"]
    ) == {"added": 1}
    assert client.get("/api/cart", headers=host).json()["total"] == 686
    assert client.get("/api/cart", headers=other).json()["total"] == 0
    assert (
        client.post(
            "/api/orders", headers=host, json={"confirmation_id": key}
        ).status_code
        == 409
    )
    assert (
        client.post(
            path, headers=other, json={"invite": code, "revision": 4}
        ).status_code
        == 409
    )


def test_suggestion_and_follow_up(client):
    h = fresh(client, budget=1000, diet="nonveg")
    options = turn(
        client, h, "suggest something spicy under 300, vegetarian, no dairy"
    )["options"][0]
    assert options
    picked = turn(client, h, "the first one")["preview"][0]
    assert picked["items"][0]["id"] == options[0]["id"]
    assert picked["total"] <= 300 and "dairy" not in picked["items"][0]["allergens"]
    assert not turn(client, h, "add paneer").get("preview")
    assert not turn(client, h, "yes").get("order")


def test_hinglish(client):
    h = fresh(client)
    picked = turn(client, h, "300 ke andar kuch teekha, bina peanuts")["preview"][0]
    assert picked["total"] <= 300 and picked["items"][0]["spice_level"] >= 4
    assert turn(client, h, "haan")["order"]
    assert not turn(client, h, "do not cancel my order").get("order")
    assert (
        client.get("/api/orders", headers=h).json()["orders"][0]["status"]
        != "CANCELLED"
    )
