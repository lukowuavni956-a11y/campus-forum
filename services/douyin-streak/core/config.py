"""配置读写与全站运行策略管理。

- 单账号配置：保存在 data/accounts/{id}/config.json；
- 全站策略：保存在 data/global_settings.json（全局开关、单用户好友上限、可选代理）；
- 强制合规约束：永久关闭通道 B（allow_first_message=False）与 creator 周采集（schedule_harvest_day="off"）。
"""

from __future__ import annotations

import ipaddress
import json
import os
import threading
from pathlib import Path
from urllib.parse import urlparse

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
ACCOUNTS_DIR = DATA_DIR / "accounts"
CONFIG_PATH = DATA_DIR / "config.json"
STATE_PATH = DATA_DIR / "state.json"
ROOT_STATE_PATH = BASE_DIR / "state.json"
GLOBAL_SETTINGS_PATH = DATA_DIR / "global_settings.json"

DEFAULT_ACCOUNT_ID = "default"

DEFAULT_GLOBAL_SETTINGS = {
    "global_enabled": True,
    "proxy_url": "",
    "max_friends_per_user": 10,
}


def account_dir(account_id: str | None = None) -> Path:
    aid = account_id or DEFAULT_ACCOUNT_ID
    if aid == DEFAULT_ACCOUNT_ID:
        return DATA_DIR
    return ACCOUNTS_DIR / aid


def account_config_path(account_id: str | None = None) -> Path:
    return account_dir(account_id) / "config.json"


def account_state_path(account_id: str | None = None) -> Path:
    return account_dir(account_id) / "state.json"


def get_valid_state_path(account_id: str | None = None) -> Path | None:
    aid = account_id or DEFAULT_ACCOUNT_ID
    sp = account_state_path(aid)
    if sp.exists() and sp.stat().st_size > 40:
        return sp
    return None


DEFAULT_CONFIG = {
    "schedule_time": "21:00",   # 每天发送时间 HH:MM（Asia/Shanghai）
    "jitter_minutes": 25,       # 随机错峰抖动窗口（分钟）
    "send_gap_min": 6,          # 相邻两个好友之间的最小间隔（秒）
    "send_gap_max": 12,         # 相邻两个好友之间的最大间隔（秒）
    "max_friends_per_run": 10,  # 每次最多发送的好友数（受全局上限约束）
    "friends": [],              # 好友列表：聊天列表里显示的备注 / 昵称
    "messages": ["🔥"],
    "creator_user_detail_path": "aweme/v1/creator/im/user_detail/",
    "creator_max_scrolls": 40,
    "auto_run_enabled": True,
    "allow_first_message": False,     # 永久强制关闭高危陌生人首条消息通道
    "first_message_daily_limit": 0,
    "schedule_harvest_day": "off",    # 永久关闭无必要的 creator 后台采集
}

_lock = threading.Lock()
_global_lock = threading.Lock()


def load_global_settings() -> dict:
    cfg = dict(DEFAULT_GLOBAL_SETTINGS)
    env_proxy = (os.environ.get("DOUYIN_PROXY_URL") or "").strip()
    if env_proxy:
        cfg["proxy_url"] = env_proxy
    if GLOBAL_SETTINGS_PATH.exists():
        try:
            data = json.loads(GLOBAL_SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                cfg.update(data)
        except Exception:
            pass
    cfg["global_enabled"] = bool(cfg.get("global_enabled", True))
    cfg["proxy_url"] = str(cfg.get("proxy_url") or "").strip()
    try:
        cfg["max_friends_per_user"] = max(1, min(30, int(cfg.get("max_friends_per_user", 10))))
    except Exception:
        cfg["max_friends_per_user"] = 10
    return cfg


def _validate_proxy_url(raw_proxy: str) -> None:
    """严格校验代理 URL，防止配置回环、私网或云元数据地址导致 SSRF。"""
    parsed = urlparse(raw_proxy)
    if parsed.scheme not in ("http", "https", "socks5", "socks5h") or not parsed.hostname:
        raise ValueError("代理地址格式无效，仅支持 http://、https://、socks5://")
    host = parsed.hostname.strip().lower().rstrip(".")
    blocked_hosts = {
        "localhost",
        "localhost.localdomain",
        "metadata.google.internal",
        "metadata",
        "169.254.169.254",
    }
    if host in blocked_hosts or host.endswith(".local") or host.endswith(".internal"):
        raise ValueError("安全策略禁止将本机或内网/云元数据地址设为代理")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            raise ValueError("安全策略禁止将私有网段、回环地址或链路本地 IP 设为代理")
    except ValueError as e:
        if "安全策略" in str(e):
            raise


def save_global_settings(patch: dict) -> dict:
    with _global_lock:
        cur = load_global_settings()
        if "global_enabled" in patch and patch["global_enabled"] is not None:
            cur["global_enabled"] = bool(patch["global_enabled"])
        if "proxy_url" in patch and patch["proxy_url"] is not None:
            raw_proxy = str(patch["proxy_url"]).strip()
            if raw_proxy:
                _validate_proxy_url(raw_proxy)
            cur["proxy_url"] = raw_proxy
        if "max_friends_per_user" in patch and patch["max_friends_per_user"] is not None:
            try:
                cur["max_friends_per_user"] = max(1, min(30, int(patch["max_friends_per_user"])))
            except (TypeError, ValueError):
                raise ValueError("max_friends_per_user 必须为 1~30 的整数")
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = GLOBAL_SETTINGS_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(tmp, 0o600)
        except Exception:
            pass
        tmp.replace(GLOBAL_SETTINGS_PATH)
        try:
            os.chmod(GLOBAL_SETTINGS_PATH, 0o600)
        except Exception:
            pass
        return cur


def parse_playwright_proxy(proxy_url: str | None = None) -> dict | None:
    """将 http(s)/socks5 代理 URL 转为 Playwright proxy 配置字典。"""
    raw = (proxy_url if proxy_url is not None else load_global_settings().get("proxy_url") or "").strip()
    if not raw:
        return None
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https", "socks5", "socks5h") or not parsed.hostname:
        return None
    scheme = "socks5" if parsed.scheme == "socks5h" else parsed.scheme
    port_part = f":{parsed.port}" if parsed.port else ""
    cfg: dict[str, str] = {"server": f"{scheme}://{parsed.hostname}{port_part}"}
    if parsed.username:
        cfg["username"] = parsed.username
    if parsed.password:
        cfg["password"] = parsed.password
    return cfg


def load_config(account_id: str | None = None) -> dict:
    aid = account_id or DEFAULT_ACCOUNT_ID
    cfg = dict(DEFAULT_CONFIG)
    cpath = account_config_path(aid)
    if cpath.exists():
        try:
            data = json.loads(cpath.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                cfg.update(data)
        except Exception:
            pass
    # 强制合规与上限保护
    max_cap = load_global_settings()["max_friends_per_user"]
    cfg["allow_first_message"] = False
    cfg["first_message_daily_limit"] = 0
    cfg["schedule_harvest_day"] = "off"
    cur_max = int(cfg.get("max_friends_per_run") or max_cap)
    cfg["max_friends_per_run"] = max(1, min(max_cap, cur_max)) if cur_max > 0 else max_cap
    return cfg


def save_config(cfg: dict | None, account_id: str | None = None) -> dict:
    aid = account_id or DEFAULT_ACCOUNT_ID
    merged = load_config(aid)
    if cfg:
        merged.update(cfg)

    max_cap = load_global_settings()["max_friends_per_user"]
    merged["friends"] = [str(x).strip() for x in merged.get("friends", []) if str(x).strip()][:max_cap]
    merged["messages"] = [str(x).strip()[:200] for x in merged.get("messages", []) if str(x).strip()][:10]
    if not merged["messages"]:
        merged["messages"] = ["🔥"]

    schedule = str(merged.get("schedule_time", "21:00")).strip()
    try:
        parts = schedule.split(":")
        if len(parts) not in (2, 3):
            raise ValueError
        hh_i, mm_i = int(parts[0]), int(parts[1])
        if not (0 <= hh_i <= 23 and 0 <= mm_i <= 59):
            raise ValueError
        merged["schedule_time"] = f"{hh_i:02d}:{mm_i:02d}"
    except Exception:
        raise ValueError("schedule_time 必须是 HH:MM 格式")

    for key in ("jitter_minutes", "send_gap_min", "send_gap_max", "max_friends_per_run", "creator_max_scrolls"):
        try:
            merged[key] = max(0, int(merged.get(key, DEFAULT_CONFIG[key])))
        except (TypeError, ValueError):
            raise ValueError(f"{key} 必须是整数")

    merged["jitter_minutes"] = max(0, min(60, merged["jitter_minutes"]))
    merged["send_gap_min"] = max(5, min(30, merged["send_gap_min"]))
    merged["send_gap_max"] = max(merged["send_gap_min"], min(60, merged["send_gap_max"]))
    merged["max_friends_per_run"] = max(1, min(max_cap, merged["max_friends_per_run"] or max_cap))
    merged["auto_run_enabled"] = bool(merged.get("auto_run_enabled"))
    # 永久强制关闭高危通道
    merged["allow_first_message"] = False
    merged["first_message_daily_limit"] = 0
    merged["schedule_harvest_day"] = "off"

    with _lock:
        d = account_dir(aid)
        d.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(d, 0o700)
        except Exception:
            pass
        cpath = account_config_path(aid)
        tmp_path = cpath.with_suffix(".tmp")
        tmp_path.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(tmp_path, 0o600)
        except Exception:
            pass
        tmp_path.replace(cpath)
        try:
            os.chmod(cpath, 0o600)
        except Exception:
            pass
    return merged
