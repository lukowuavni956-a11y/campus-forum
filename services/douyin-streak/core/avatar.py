"""抖音好友头像缓存目录辅助模块（已禁用未校验外链抓取以消除 SSRF 与大包内存风险）。"""

from __future__ import annotations

import hashlib
import logging
from pathlib import Path

from .config import DATA_DIR, DEFAULT_ACCOUNT_ID

logger = logging.getLogger("douyin-cloud-streak")


def avatar_dir(account_id: str | None = None) -> Path:
    return DATA_DIR / "avatars" / (account_id or DEFAULT_ACCOUNT_ID)


def _public_url(account_id: str, fname: str) -> str:
    return f"/avatars/{account_id}/{fname}"


def _cache_key(url: str) -> str:
    path = url.split("?")[0] or url
    return hashlib.md5(path.encode("utf-8")).hexdigest()[:16]


def fetch_and_save_avatar(url: str, account_id: str | None = None) -> str | None:
    """安全加固：服务端不再主动请求外部头像 URL（前端接口亦不暴露头像字段），固定返回 None。"""
    _ = (url, account_id)
    return None
