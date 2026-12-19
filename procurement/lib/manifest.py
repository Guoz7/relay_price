"""Deterministic hashing, artifact manifest generation, and secret-leak scanning."""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(DEFAULT_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(DEFAULT_REPO_ROOT))

from tools.probes import REDACTED, collect_secrets  # noqa: E402

_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("api_key_sk", re.compile(r"\bsk-[A-Za-z0-9_-]{16,}")),
    ("api_key_prefixed", re.compile(r"\b(?:rk|pk|ak)-[A-Za-z0-9_-]{16,}")),
    ("api_key_google_aiza", re.compile(r"\bAIza[0-9A-Za-z_-]{20,}")),
    ("query_api_key", re.compile(r"[?&](?:key|api_key)=[A-Za-z0-9_-]{16,}", re.I)),
    ("bearer_token", re.compile(r"\bBearer\s+[A-Za-z0-9._-]{16,}", re.I)),
    ("jwt_token", re.compile(r"\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{10,}")),
    ("private_key_header", re.compile(r"-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----")),
)

_BINARY_EXTS = frozenset({
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".bmp",
    ".gz", ".zip", ".tar", ".bz2", ".xz", ".7z",
    ".sqlite", ".db", ".bin", ".exe", ".dll", ".pyd", ".pyc",
})

_PLACEHOLDER_RE = re.compile(r"^(?:\$\{[A-Za-z0-9_.-]+\}|<[A-Za-z0-9_.-]+>|\[REDACTED(?::[^\]]+)?\])$")


def sha256_file(path: Path) -> str:
    """Return lowercase hex SHA-256 digest of a file."""
    h = hashlib.sha256()
    with Path(path).open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def sha256_json(obj: Any) -> str:
    """Return deterministic SHA-256 hex digest of a JSON-serializable object."""
    canonical = json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _mask_preview(raw: str) -> str:
    s = raw.strip()
    if len(s) <= 8:
        return "***"
    return f"{s[:4]}***{s[-2:]}"


def _is_safe_placeholder(val: str) -> bool:
    s = val.strip()
    if not s:
        return True
    if s == REDACTED or _PLACEHOLDER_RE.match(s):
        return True
    if set(s) <= {"*", "x", "X", "."}:
        return True
    return False


def scan_dir_for_secret_leaks(
    run_dir: Path,
    extra_secrets: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Scan all text/JSON/MD/YAML artifacts under `run_dir` for leaked keys or tokens."""
    root = Path(run_dir)
    if not root.exists():
        return []

    findings: list[dict[str, Any]] = []
    normalized_extras = sorted(
        {str(s).strip() for s in (extra_secrets or set()) if isinstance(s, str) and len(s.strip()) >= 6},
        key=len,
        reverse=True,
    )

    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        if rel == "manifest.json":
            continue
        if path.suffix.lower() in _BINARY_EXTS:
            continue

        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        except OSError:
            continue

        seen_hits: set[tuple[int, str, str]] = set()

        for line_no, line in enumerate(text.splitlines(), start=1):
            for kind, pat in _SECRET_PATTERNS:
                for m in pat.finditer(line):
                    matched = m.group(0)
                    preview = _mask_preview(matched)
                    key = (line_no, kind, preview)
                    if key not in seen_hits:
                        seen_hits.add(key)
                        findings.append(
                            {
                                "file": rel,
                                "line": line_no,
                                "kind": kind,
                                "preview": preview,
                            }
                        )
            for sec in normalized_extras:
                if sec in line:
                    preview = _mask_preview(sec)
                    key = (line_no, "configured_secret", preview)
                    if key not in seen_hits:
                        seen_hits.add(key)
                        findings.append(
                            {
                                "file": rel,
                                "line": line_no,
                                "kind": "configured_secret",
                                "preview": preview,
                            }
                        )

        if path.suffix.lower() == ".json":
            try:
                parsed = json.loads(text)
            except ValueError:
                parsed = None
            if parsed is not None:
                for sec in sorted(collect_secrets(parsed)):
                    if _is_safe_placeholder(sec):
                        continue
                    preview = _mask_preview(sec)
                    key = (0, "structured_secret_field", preview)
                    if key not in seen_hits:
                        seen_hits.add(key)
                        findings.append(
                            {
                                "file": rel,
                                "line": 0,
                                "kind": "structured_secret_field",
                                "preview": preview,
                            }
                        )

    return findings


def _resolve_git_sha(repo_root: Path) -> str:
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_root), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode == 0:
            sha = proc.stdout.strip()
            if sha:
                return sha
    except Exception:
        pass
    return "unknown"


def build_manifest(
    run_dir: Path,
    run_id: str,
    data_version: str,
    rfq_hash: str,
    repo_root: Path = DEFAULT_REPO_ROOT,
    extra_secrets: set[str] | None = None,
) -> dict[str, Any]:
    """Build and write `run_dir / 'manifest.json'` with artifact hashes and leak check."""
    root = Path(run_dir)
    root.mkdir(parents=True, exist_ok=True)

    artifacts: dict[str, str] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        if rel == "manifest.json":
            continue
        artifacts[rel] = sha256_file(path)

    findings = scan_dir_for_secret_leaks(root, extra_secrets=extra_secrets)

    manifest = {
        "schema_version": "1.1",
        "run_id": str(run_id),
        "data_version": str(data_version),
        "git_sha": _resolve_git_sha(Path(repo_root)),
        "rfq_content_hash": str(rfq_hash),
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "artifacts": artifacts,
        "key_leak_check": {
            "passed": len(findings) == 0,
            "findings": findings,
        },
    }

    manifest_path = root / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return manifest
