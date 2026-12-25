"""Fetch the pinned challenge archive without republishing the challenge data."""

import hashlib
import io
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
URL = "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip"
SHA = "c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f"
DATA = ROOT / "data"


def seed():
    if all(
        (DATA / name).is_file()
        for name in ("restaurants.json", "dishes.json", "intents.json")
    ):
        return
    local = ROOT / "data.zip"
    blob = (
        local.read_bytes()
        if local.exists()
        else urllib.request.urlopen(URL, timeout=45).read()
    )
    if hashlib.sha256(blob).hexdigest() != SHA:
        raise ValueError("Unexpected archive checksum")
    DATA.mkdir(exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        for name in (
            "restaurants.json",
            "dishes.json",
            "intents.json",
            "README.md",
            "restaurants.csv",
            "dishes.csv",
        ):
            (DATA / name).write_bytes(archive.read("twiggy_genie_v1/" + name))


if __name__ == "__main__":
    seed()
