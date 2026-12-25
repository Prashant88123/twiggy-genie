"""Run with an active HTTP server. This uses real network sockets and the official MCP SDK."""

import asyncio
import os

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client


async def main():
    base = os.getenv("TWIGGY_URL", "http://127.0.0.1:8000")
    async with httpx.AsyncClient(timeout=30, trust_env=False) as http:
        assert (await http.post(base + "/mcp")).status_code == 401
        token = (
            (
                await http.post(
                    base + "/api/eval/token",
                    json={
                        "city": "Bengaluru",
                        "diet": "veg",
                        "allergens": ["peanut"],
                        "budget": 500,
                    },
                )
            )
            .raise_for_status()
            .json()["token"]
        )
        http.headers["Authorization"] = "Bearer " + token
        async with (
            streamable_http_client(base + "/mcp", http_client=http) as (r, w, _),
            ClientSession(r, w) as session,
        ):
            await session.initialize()
            tools = (await session.list_tools()).tools
            assert all(t.inputSchema and t.outputSchema for t in tools)
            print("Schemas:", ", ".join(t.name for t in tools))

            async def call(name, **args):
                response = await session.call_tool(name, args)
                assert not response.isError, response.content
                return response.structuredContent

            assert (
                await call("search_restaurants", max_eta=30, max_price=300, min_spice=4)
            )["restaurants"]
            assert (await call("get_menu", restaurant_id="R001"))["dishes"]
            assert (
                await session.call_tool("add_to_cart", {"dish_id": "D0002"})
            ).isError
            assert (await session.call_tool("place_order", {})).isError
            await call("add_to_cart", dish_id="D0001")
            assert (await call("view_cart"))["total"] == 343
            key = (await call("preview_order"))["confirmation_id"]
            oid = (await call("place_order", confirmation_id=key))["order_id"]
            assert (
                await session.call_tool("place_order", {"confirmation_id": key})
            ).isError
            assert (await call("track_order", order_id=oid))["status"] == "PLACED"
            assert (await call("cancel_order", order_id=oid))["status"] == "CANCELLED"
            print("Streamable HTTP smoke test passed")


if __name__ == "__main__":
    asyncio.run(main())
