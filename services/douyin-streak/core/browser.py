"""共享的 Playwright 浏览器启动器（加密凭证内存注入 + 可选代理 + 低内存回收池）。"""

from __future__ import annotations

import logging
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from playwright.sync_api import sync_playwright

from .accounts import acquire_browser_slot, release_browser_slot
from .config import get_valid_state_path, load_global_settings, parse_playwright_proxy
from .state_vault import load_decrypted_state

logger = logging.getLogger("douyin-cloud-streak")

_CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)

_COMMON_ARGS = [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--disable-extensions",
    "--disable-software-rasterizer",
    "--renderer-process-limit=2",
    "--mute-audio",
    "--disable-blink-features=AutomationControlled",
]

_POOL_LOCK = threading.Lock()
_BROWSER_POOL: dict[str, dict] = {}
_PW = None
_PW_LOCK = threading.Lock()
POOL_IDLE_TIMEOUT = 60.0  # 空闲 60 秒即回收 Chromium，及时释放主站内存


def _ensure_playwright():
    global _PW
    if _PW is not None:
        return _PW
    with _PW_LOCK:
        if _PW is None:
            _PW = sync_playwright().start()
    return _PW


def _reclaim(entry: dict) -> None:
    browser = entry.get("browser")
    if browser:
        try:
            browser.close()
        except Exception:
            pass


def _reap_idle(now: float) -> None:
    for key in list(_BROWSER_POOL.keys()):
        e = _BROWSER_POOL.get(key)
        if not e:
            continue
        if e.get("refs", 0) == 0 and now - e.get("last_used", 0) > POOL_IDLE_TIMEOUT:
            _BROWSER_POOL.pop(key, None)
            _reclaim(e)


def _new_pool_entry(proxy_cfg: dict | None = None) -> dict:
    pw = _ensure_playwright()
    launch_kwargs: dict = {"headless": True, "args": _COMMON_ARGS}
    if proxy_cfg:
        launch_kwargs["proxy"] = proxy_cfg
    browser = pw.chromium.launch(**launch_kwargs)
    return {
        "browser": browser,
        "refs": 0,
        "last_used": time.time(),
    }


def shutdown_pool() -> None:
    with _POOL_LOCK:
        entries = list(_BROWSER_POOL.values())
        _BROWSER_POOL.clear()
    for e in entries:
        _reclaim(e)
    global _PW
    pw = _PW
    _PW = None
    if pw:
        try:
            pw.stop()
        except Exception:
            pass


def clear_idle_browsers() -> None:
    """在工作线程内立即清理全部空闲浏览器（例如管理员修改出口代理后调用）。"""
    with _POOL_LOCK:
        for key in list(_BROWSER_POOL.keys()):
            e = _BROWSER_POOL.get(key)
            if e and e.get("refs", 0) == 0:
                _BROWSER_POOL.pop(key, None)
                _reclaim(e)


def _apply_stealth(page) -> None:
    try:
        from playwright_stealth import Stealth
        Stealth(navigator_languages_override=("zh-CN", "zh", "en")).apply_stealth_sync(page)
    except Exception:
        try:
            from playwright_stealth import Stealth
            Stealth().apply_stealth_sync(page)
        except Exception:
            try:
                from playwright_stealth import stealth_sync
                stealth_sync(page)
            except Exception:
                pass


@contextmanager
def open_browser(state_path: Path | str | None = None, headless: bool = True, **ctx_kwargs):
    valid_state = Path(state_path) if state_path else get_valid_state_path()
    state_file = str(valid_state) if valid_state and valid_state.exists() else None
    proxy_url = load_global_settings().get("proxy_url") or ""
    proxy_cfg = parse_playwright_proxy(proxy_url)
    key = f"{state_file or '__no_state__'}|proxy={proxy_url}"

    acquire_browser_slot()
    entry = None
    try:
        with _POOL_LOCK:
            _reap_idle(time.time())
            entry = _BROWSER_POOL.get(key)
            if entry and entry.get("browser") and entry["browser"].is_connected():
                entry["refs"] += 1
            else:
                if entry:
                    _BROWSER_POOL.pop(key, None)
                    _reclaim(entry)
                entry = _new_pool_entry(proxy_cfg)
                entry["refs"] = 1
                _BROWSER_POOL[key] = entry
        browser = entry["browser"]
        p = _ensure_playwright()

        chrome_major = (browser.version or "").split(".")[0] or "124"
        defaults = {
            "viewport": {"width": 1366, "height": 768},
            "user_agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                f"(KHTML, like Gecko) Chrome/{chrome_major}.0.0.0 Safari/537.36"
            ),
            "locale": "zh-CN",
            "timezone_id": "Asia/Shanghai",
        }
        defaults.update(ctx_kwargs)
        defaults.pop("ignore_https_errors", None)

        context = browser.new_context(**defaults)
        if state_file:
            # 仅在内存中解密 Cookie 注入上下文，绝不落盘明文
            state_obj = load_decrypted_state(Path(state_file))
            cookies = (state_obj or {}).get("cookies") or []
            if cookies:
                try:
                    context.add_cookies(cookies)
                except Exception:
                    pass
        page = context.new_page()
        _apply_stealth(page)

        yield p, browser, context, page
    finally:
        with _POOL_LOCK:
            if entry and entry.get("refs", 0) > 0:
                entry["refs"] -= 1
                entry["last_used"] = time.time()
        release_browser_slot()
