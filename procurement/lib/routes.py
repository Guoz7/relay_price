"""Shared route identity. Unknown coordinates never match, including each other."""
from __future__ import annotations

from hashlib import sha256
import json

FIELDS = ("domain", "group", "model", "protocol", "price_version")


def route_key(row: dict) -> tuple[str, ...]:
    values = [str(row.get(k) or "").strip() for k in FIELDS]
    values[0] = values[0].lower()
    values[1] = values[1] or "unknown_group"
    values[3] = values[3].lower()
    values[3] = {"openai": "chat", "openai-response": "responses"}.get(values[3], values[3])
    return tuple(values)


def identity(row: dict) -> dict:
    return dict(zip(FIELDS, route_key(row)))


def complete(key: tuple) -> bool:
    return all(v and v.lower() not in ("unknown", "unknown_group") for v in key) and key[3] in {
        "chat", "responses", "anthropic", "gemini"
    }


def route_id(row: dict) -> str:
    return sha256(json.dumps(route_key(row), separators=(",", ":")).encode()).hexdigest()
