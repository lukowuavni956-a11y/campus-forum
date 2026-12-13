"""多租户账号管理：确定性 UID 绑定目录、全局并发控制与彻底销毁清理。"""

from __future__ import annotations

import json
import os
import re
import shutil
import threading
import uuid
from datetime import datetime
from pathlib import Path

from .config import ACCOUNTS_DIR, DATA_DIR, account_dir, account_state_path
from .state_vault import has_valid_state_file

REGISTRY_PATH = DATA_DIR / "accounts" / "accounts.json"

# 在主站服务器上默认上限为 2 个并发 Chromium（约 <= 850MB 内存）
MAX_CONCURRENT_BROWSERS = max(1, min(5, int(os.environ.get("MAX_CONCURRENT_BROWSERS", "2"))))

_SAFE_ACCOUNT_ID_RE = re.compile(r"^(?:u_[0-9A-Za-z_-]{4,24}|acc_[0-9a-f]{8})$")

_lock = threading.Lock()
_current_account: threading.local = threading.local()


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _default_account(account_id: str) -> dict:
    return {
        "id": account_id,
        "name": "校园用户",
        "enabled": True,
        "device": "",
        "created_at": _now(),
        "updated_at": _now(),
    }


def _load_registry() -> dict[str, dict]:
    if not REGISTRY_PATH.exists():
        return {}
    try:
        data = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(data, list):
        return {}
    out: dict[str, dict] = {}
    for item in data:
        if isinstance(item, dict) and item.get("id"):
            out[str(item["id"])] = item
    return out


def _save_registry(reg: dict[str, dict]) -> None:
    REGISTRY_PATH.parent.mkdir(parents=True, exist_ok=True)
    entries = sorted(reg.values(), key=lambda a: a.get("created_at", ""))
    tmp = REGISTRY_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(entries, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(REGISTRY_PATH)


def list_accounts() -> list[dict]:
    """返回全部已注册的租户账号（多租户模式不再隐式暴露无主 default 账号）。"""
    reg = _load_registry()
    out: list[dict] = []
    for aid in sorted(reg.keys()):
        meta = reg[aid]
        d = account_dir(aid)
        entry = {
            **meta,
            "is_default": False,
            "dir": str(d),
            "state_file_exists": has_valid_state_file(account_state_path(aid)),
            "config_file_exists": (d / "config.json").exists(),
        }
        out.append(entry)
    return out


def get_account(account_id: str) -> dict | None:
    reg = _load_registry()
    meta = reg.get(account_id)
    if meta is None:
        return None
    return {**meta, "is_default": False, "dir": str(account_dir(account_id))}


def account_exists(account_id: str) -> bool:
    return account_id in _load_registry()


def ensure_account(account_id: str, name: str = "", device: str = "") -> tuple[dict, bool]:
    """幂等确保确定性租户账号（如 u_<forum_uid>）存在，返回 (account, created)。"""
    aid = (account_id or "").strip()
    if not _SAFE_ACCOUNT_ID_RE.match(aid):
        raise ValueError("非法的账号标识格式")
    with _lock:
        reg = _load_registry()
        if aid in reg:
            meta = reg[aid]
            if name and meta.get("name") != name.strip():
                meta["name"] = name.strip()[:48]
                meta["updated_at"] = _now()
                reg[aid] = meta
                _save_registry(reg)
            d = account_dir(aid)
            d.mkdir(parents=True, exist_ok=True)
            return {**meta, "is_default": False, "dir": str(d)}, False

        meta = _default_account(aid)
        meta["name"] = (name or "").strip()[:48] or aid
        meta["device"] = (device or "").strip()[:48]
        reg[aid] = meta
        _save_registry(reg)

    d = account_dir(aid)
    d.mkdir(parents=True, exist_ok=True)
    (d / "logs").mkdir(parents=True, exist_ok=True)
    return {**meta, "is_default": False, "dir": str(d)}, True


def create_account(name: str = "", device: str = "") -> dict:
    with _lock:
        reg = _load_registry()
        while True:
            aid = f"acc_{uuid.uuid4().hex[:8]}"
            if aid not in reg:
                break
        meta = _default_account(aid)
        meta["name"] = (name or "").strip()[:48] or f"账号 {aid[4:8]}"
        meta["device"] = (device or "").strip()[:48]
        reg[aid] = meta
        _save_registry(reg)
    d = account_dir(aid)
    d.mkdir(parents=True, exist_ok=True)
    (d / "logs").mkdir(parents=True, exist_ok=True)
    return {**meta, "is_default": False, "dir": str(d)}


def update_account(
    account_id: str,
    name: str | None = None,
    device: str | None = None,
    enabled: bool | None = None,
) -> dict | None:
    with _lock:
        reg = _load_registry()
        if account_id not in reg:
            return None
        meta = reg[account_id]
        if name is not None:
            meta["name"] = (name or "").strip()[:48] or meta["name"]
        if device is not None:
            meta["device"] = (device or "").strip()[:48]
        if enabled is not None:
            meta["enabled"] = bool(enabled)
        meta["updated_at"] = _now()
        reg[account_id] = meta
        _save_registry(reg)
    return get_account(account_id)


def remove_account(account_id: str) -> bool:
    """彻底解绑并物理删除账号数据目录（绝不留存 Cookie 归档）。"""
    if not account_id or account_id == "default":
        return False
    with _lock:
        reg = _load_registry()
        existed = account_id in reg
        if existed:
            del reg[account_id]
            _save_registry(reg)

    d = account_dir(account_id)
    if d.exists() and d.resolve() != DATA_DIR.resolve():
        shutil.rmtree(d, ignore_errors=True)
    return existed


def set_current_account(account_id: str) -> None:
    _current_account.id = account_id


def current_account() -> str:
    return getattr(_current_account, "id", "default") or "default"


def acquire_browser_slot() -> None:
    _BROWSER_SLOT.acquire()


def release_browser_slot() -> None:
    _BROWSER_SLOT.release()


def browser_slots_available() -> int:
    return int(_BROWSER_SLOT._value)  # noqa: SLF001


_BROWSER_SLOT = threading.BoundedSemaphore(MAX_CONCURRENT_BROWSERS)
