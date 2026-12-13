"""Campus Forum · 抖音自动续火花内部微服务引擎（基于 Yuriz132/douyin-cloud-streak MIT 协议改造加固）。

安全加固点：
1. 彻底剥离公网前端与明文 Token 注入，仅提供内网 REST API；
2. 强制非空 AUTH_TOKEN（恒定时间比对），禁止空令牌启动；
3. 抖音登录态 Cookie 使用 AES-256-GCM 加密落盘，解绑立即物理粉碎；
4. 永久关闭通道 B（陌生人首条消息）与无必要的 creator 采集，仅续已有火花好友；
5. 全局紧急开关 + 可选出口代理 + 单用户好友上限 + 内存/并发硬控；
6. 任务执行完成或登录态失效时，通过签名内网回调通知 Campus Forum记录日志并推送站内提醒。
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import sys
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

os.environ["TZ"] = "Asia/Shanghai"
try:
    time.tzset()
except AttributeError:
    pass
_BJT = timezone(timedelta(hours=8))
logging.Formatter.converter = staticmethod(
    lambda ts: datetime.fromtimestamp(ts, _BJT).timetuple()
)

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

import requests
import uvicorn
from fastapi import Body, FastAPI, Header, HTTPException
from pydantic import BaseModel

from core import accounts, automation, browser as browser_mod, ledger, login_session, scheduler
from core.config import (
    DATA_DIR,
    DEFAULT_ACCOUNT_ID,
    account_state_path,
    get_valid_state_path,
    load_config,
    load_global_settings,
    save_config,
    save_global_settings,
)
from core.executor import executor
from core.runtime import (
    load_runtime,
    recent_logs,
    record_contacts,
    record_run,
    set_running,
    setup_logging,
    update_runtime,
)

BASE_DIR = Path(__file__).resolve().parent


def _load_env() -> None:
    env_path = BASE_DIR / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip())


_load_env()

AUTH_TOKEN = os.environ.get("AUTH_TOKEN", "").strip()
FORUM_CALLBACK_URL = os.environ.get("JW_FORUM_CALLBACK_URL", "").strip()

logger = setup_logging()
account_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()
contacts_fetching: set[str] = set()
_ip_info_cache: dict = {"data": None, "ts": 0.0}


def _lock_for(account_id: str) -> threading.Lock:
    with _locks_guard:
        lock = account_locks.get(account_id)
        if lock is None:
            lock = threading.Lock()
            account_locks[account_id] = lock
        return lock


def _check_auth(token: str) -> None:
    if not AUTH_TOKEN:
        raise HTTPException(status_code=503, detail="服务端未配置 AUTH_TOKEN")
    if not token or not hmac.compare_digest(token.strip(), AUTH_TOKEN):
        raise HTTPException(status_code=401, detail="内部鉴权失败")


def _resolve_account(account_id: str | None) -> str:
    aid = (account_id or "").strip()
    if not aid or not accounts.account_exists(aid):
        raise HTTPException(status_code=404, detail=f"账号未开通或不存在：{aid}")
    return aid


def _acquire_lock(account_id: str, blocking: bool = True) -> bool:
    return _lock_for(account_id).acquire(blocking=blocking)


def _release_lock(account_id: str) -> None:
    try:
        _lock_for(account_id).release()
    except Exception:
        pass


def _notify_forum_event(payload: dict) -> None:
    """将定时运行结果或 Cookie 过期事件回调至 Campus Forum（失败不影响主流程）。"""
    if not FORUM_CALLBACK_URL or not AUTH_TOKEN:
        return
    try:
        requests.post(
            FORUM_CALLBACK_URL,
            json=payload,
            headers={"X-Streak-Internal-Secret": AUTH_TOKEN},
            timeout=6,
        )
    except Exception as e:
        logger.debug("回调论坛事件失败（忽略）: %s", e)


def _staggered_default_schedule(account_id: str) -> str:
    """按账号 ID 确定性分散到 20:00~22:25，避免全校同学挤在 21:00 同一分钟并发。"""
    digest = hashlib.sha256(account_id.encode("utf-8")).digest()
    offset_minutes = int.from_bytes(digest[:2], "big") % 145  # 0..144 min
    total_min = 20 * 60 + offset_minutes
    hh, mm = divmod(total_min, 60)
    return f"{hh:02d}:{mm:02d}"


def _enforce_global_enabled() -> None:
    if not load_global_settings().get("global_enabled", True):
        raise HTTPException(status_code=503, detail="管理员已临时暂停全站自动续火花服务")


def _start_run(
    account_id: str,
    dry: bool,
    only_names: list[str] | None = None,
    trigger: str = "manual",
) -> None:
    _enforce_global_enabled()
    aid = _resolve_account(account_id)
    if not _acquire_lock(aid, blocking=False):
        raise HTTPException(status_code=409, detail="当前账号已有任务在运行中，请稍候")

    def worker() -> None:
        try:
            set_running(True, aid)
            try:
                result = automation.run_send(dry_run=dry, only_names=only_names, account_id=aid)
                record_run(result, aid)
                ok_cnt = len(result.get("ok", []))
                fail_cnt = len(result.get("failed", []))
                skip_cnt = len(result.get("skipped", []))
                logged_out = bool(result.get("logged_out"))
                logger.info(
                    "[%s] 发送完成 trigger=%s dry=%s ok=%s fail=%s skip=%s logged_out=%s",
                    aid, trigger, dry, ok_cnt, fail_cnt, skip_cnt, logged_out,
                )
                if not dry and result.get("failed") and not logged_out:
                    _schedule_retry(aid, result)
                elif not dry:
                    scheduler.cancel_retry(aid)

                _notify_forum_event({
                    "event": "session_expired" if logged_out else "run_finished",
                    "account_id": aid,
                    "trigger": trigger,
                    "dry": dry,
                    "ok_count": ok_cnt,
                    "failed_count": fail_cnt,
                    "skipped_count": skip_cnt,
                    "logged_out": logged_out,
                    "summary": result,
                    "at": int(time.time() * 1000),
                })
            finally:
                set_running(False, aid)
        finally:
            _release_lock(aid)

    executor.submit(worker)


def _schedule_retry(account_id: str, result: dict) -> None:
    failed_names = [
        f["name"]
        for f in result.get("failed", [])
        if isinstance(f, dict) and isinstance(f.get("name"), str) and f["name"] != "_system"
    ]
    if not failed_names:
        return
    rt = load_runtime(account_id)
    today = datetime.now().date().isoformat()
    if rt.get("retry_date") != today:
        update_runtime(account_id, retry_date=today)
        scheduler.schedule_retry(
            lambda: _start_run(account_id, False, failed_names, trigger="retry"),
            account_id=account_id,
        )


def _start_fetch_contacts(account_id: str) -> None:
    _enforce_global_enabled()
    aid = _resolve_account(account_id)
    if not _acquire_lock(aid, blocking=False):
        raise HTTPException(status_code=409, detail="当前账号已有任务在运行中，请稍候")

    def worker() -> None:
        try:
            contacts_fetching.add(aid)
            try:
                data = automation.fetch_chat_contacts(aid)
                record_contacts(data, aid)
                if data.get("names"):
                    stats = ledger.merge_consumer_contacts(data["names"], aid)
                    logger.info(
                        "[%s] 联系人台账已同步：新增 %s，更新 %s，共 %s",
                        aid, stats["added"], stats["updated"], stats["total"],
                    )
            finally:
                contacts_fetching.discard(aid)
        finally:
            _release_lock(aid)

    executor.submit(worker)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if not AUTH_TOKEN:
        raise RuntimeError("拒绝启动：必须配置强随机 AUTH_TOKEN 环境变量")
    for acc in accounts.list_accounts():
        set_running(False, acc["id"])

    def _on_scheduled_outcome(account_id: str, ok: bool, detail: str) -> None:
        update_runtime(
            account_id,
            last_scheduled={
                "at": datetime.now().astimezone().isoformat(timespec="seconds"),
                "ok": ok,
                "detail": detail,
            },
        )

    scheduler.configure(
        lambda account_id=None: _start_run(account_id or DEFAULT_ACCOUNT_ID, False, trigger="scheduled"),
        harvest_func=None,
        on_scheduled_outcome=_on_scheduled_outcome,
    )
    logger.info(
        "JW 自动续火花微服务已启动（并发浏览器上限=%s，全局总开关=%s）",
        accounts.MAX_CONCURRENT_BROWSERS,
        load_global_settings().get("global_enabled"),
    )
    try:
        yield
    finally:
        scheduler.shutdown()
        try:
            executor.submit_and_wait(browser_mod.shutdown_pool, timeout=15)
        except Exception:
            pass
        executor.shutdown()


app = FastAPI(title="JW Douyin Streak Worker", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


class EnsureAccountBody(BaseModel):
    account_id: str
    name: str = ""
    device: str = ""


class AccountUpdateBody(BaseModel):
    name: str | None = None
    device: str | None = None
    enabled: bool | None = None


class SelectionBody(BaseModel):
    selected_names: list[str] = []


class CustomMessageBody(BaseModel):
    display_name: str
    message: str = ""


class RunBody(BaseModel):
    dry: bool = False
    dry_run: bool = False


class GlobalSettingsBody(BaseModel):
    global_enabled: bool | None = None
    proxy_url: str | None = None
    max_friends_per_user: int | None = None


def _account_summary(a: dict) -> dict:
    aid = a["id"]
    rt = load_runtime(aid)
    cfg = load_config(aid)
    entries = ledger.load_ledger(aid)
    last_run = rt.get("last_run") if isinstance(rt.get("last_run"), dict) else {}
    last_ok = last_run.get("ok_count") if isinstance(last_run.get("ok_count"), int) else len(last_run.get("ok", []))
    last_failed = last_run.get("failed_count") if isinstance(last_run.get("failed_count"), int) else len(last_run.get("failed", []))
    return {
        "id": aid,
        "name": a.get("name") or aid,
        "enabled": bool(a.get("enabled", True)),
        "state_file_exists": get_valid_state_path(aid) is not None,
        "session_status": rt.get("session_status", "unknown"),
        "running": bool(rt.get("running", False)),
        "auto_run_enabled": bool(cfg.get("auto_run_enabled", True)),
        "schedule_time": cfg.get("schedule_time", "21:00"),
        "next_run": scheduler.next_run_time(aid),
        "selected_count": sum(1 for e in entries if e.get("selected")),
        "total_contacts": len(entries),
        "last_run_at": last_run.get("at"),
        "last_run_ok": last_ok,
        "last_run_failed": last_failed,
        "created_at": a.get("created_at"),
        "updated_at": a.get("updated_at"),
    }


@app.get("/api/health")
def health() -> dict:
    gs = load_global_settings()
    return {
        "ok": True,
        "service": "jw-douyin-streak",
        "global_enabled": gs["global_enabled"],
        "max_concurrent": accounts.MAX_CONCURRENT_BROWSERS,
        "browser_slots_available": accounts.browser_slots_available(),
    }


@app.get("/api/ip-info")
def api_ip_info(token: str = Header(default="", alias="X-Auth-Token")) -> dict:
    _check_auth(token)
    now = time.time()
    proxy_url = load_global_settings().get("proxy_url") or ""
    cache_key = proxy_url
    if _ip_info_cache["data"] and _ip_info_cache.get("key") == cache_key and now - _ip_info_cache["ts"] < 1800:
        return _ip_info_cache["data"]

    proxies = {"http": proxy_url, "https": proxy_url} if proxy_url else None
    info = {"ok": False, "ip": "", "country": "", "region": "", "city": "", "isp": "", "using_proxy": bool(proxy_url)}
    try:
        r = requests.get(
            "http://ip-api.com/json/?lang=zh-CN&fields=status,country,regionName,city,isp,query",
            proxies=proxies,
            timeout=8,
        )
        d = r.json()
        if d.get("status") == "success":
            info.update({
                "ok": True,
                "ip": d.get("query", ""),
                "country": (d.get("country") or "").replace("中華人民共和國", "中国"),
                "region": d.get("regionName", ""),
                "city": d.get("city", ""),
                "isp": d.get("isp", ""),
            })
            _ip_info_cache.update({"data": info, "ts": now, "key": cache_key})
    except Exception as e:
        info["error"] = str(e)[:120]
    return info


@app.post("/api/accounts/ensure")
def api_account_ensure(
    body: EnsureAccountBody,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    try:
        acc, created = accounts.ensure_account(body.account_id, name=body.name, device=body.device)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if created:
        save_config(
            {
                "schedule_time": _staggered_default_schedule(acc["id"]),
                "jitter_minutes": 25,
                "messages": ["🔥"],
                "auto_run_enabled": True,
            },
            acc["id"],
        )
    scheduler.apply_schedule(acc["id"])
    return {"ok": True, "created": created, "account": _account_summary(acc)}


@app.put("/api/accounts/{account_id}")
def api_account_update(
    account_id: str,
    body: AccountUpdateBody,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    acc = accounts.update_account(aid, name=body.name, device=body.device, enabled=body.enabled)
    if acc is None:
        raise HTTPException(status_code=404, detail="账号不存在")
    scheduler.apply_schedule(aid)
    return {"ok": True, "account": _account_summary(acc)}


@app.delete("/api/accounts/{account_id}")
def api_account_delete(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    if _lock_for(aid).locked():
        raise HTTPException(status_code=409, detail="该账号正在执行任务，请稍后再试")
    login_session.cancel(aid)
    ok = accounts.remove_account(aid)
    scheduler.apply_schedule(aid)
    if not ok:
        raise HTTPException(status_code=404, detail="账号不存在")
    logger.info("[%s] 已彻底解绑并销毁加密凭证与联系人台账", aid)
    return {"ok": True}


@app.get("/api/account/bundle")
def api_account_bundle(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    """聚合单账号状态、配置与台账（将原本 4 次跨进程请求合并为 1 次，显著降低 /streak 页面首屏与轮询延迟）。"""
    _check_auth(token)
    aid = _resolve_account(account_id)
    gs = load_global_settings()
    rt = load_runtime(aid)
    valid_state = get_valid_state_path(aid)
    cfg = load_config(aid)
    entries = ledger.load_ledger(aid)
    contacts = []
    for e in entries:
        name = e.get("display_name") or e.get("nickname") or ""
        if not name:
            continue
        spark = int(e.get("streak_days") or e.get("spark_days") or 0)
        contacts.append({
            "display_name": name,
            "avatar": "",
            "custom_message": e.get("custom_message") or "",
            "streak_days": spark,
            "selected": bool(e.get("selected", False)),
            "last_status": e.get("last_status") or ("success" if e.get("last_sent_at") else "pending"),
            "last_sent_at": e.get("last_sent_at"),
        })
    selected_count = sum(1 for c in contacts if c["selected"])
    return {
        "ok": True,
        "health": {
            "ok": True,
            "service": "jw-douyin-streak",
            "global_enabled": gs["global_enabled"],
            "max_concurrent": accounts.MAX_CONCURRENT_BROWSERS,
            "browser_slots_available": accounts.browser_slots_available(),
        },
        "status": {
            "account_id": aid,
            "global_enabled": gs["global_enabled"],
            "max_friends_per_user": gs["max_friends_per_user"],
            "state_file_exists": valid_state is not None,
            "session_status": rt.get("session_status", "unknown"),
            "running": bool(rt.get("running", False)),
            "fetching": aid in contacts_fetching,
            "last_run": rt.get("last_run"),
            "last_scheduled": rt.get("last_scheduled"),
            "history": (rt.get("history") or [])[:14],
            "next_run": scheduler.next_run_time(aid),
            "max_concurrent": accounts.MAX_CONCURRENT_BROWSERS,
            "browser_slots_available": accounts.browser_slots_available(),
        },
        "config": cfg,
        "ledger": {
            "contacts": contacts,
            "selected_count": selected_count,
            "max_friends_per_user": gs["max_friends_per_user"],
            "contacts_at": rt.get("contacts_at"),
            "contacts_error": rt.get("contacts_error"),
            "fetching": aid in contacts_fetching,
            "account_id": aid,
        },
    }


@app.get("/api/status")
def api_status(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    rt = load_runtime(aid)
    gs = load_global_settings()
    valid_state = get_valid_state_path(aid)
    return {
        "account_id": aid,
        "global_enabled": gs["global_enabled"],
        "max_friends_per_user": gs["max_friends_per_user"],
        "state_file_exists": valid_state is not None,
        "session_status": rt.get("session_status", "unknown"),
        "running": bool(rt.get("running", False)),
        "fetching": aid in contacts_fetching,
        "last_run": rt.get("last_run"),
        "last_scheduled": rt.get("last_scheduled"),
        "history": (rt.get("history") or [])[:14],
        "next_run": scheduler.next_run_time(aid),
        "max_concurrent": accounts.MAX_CONCURRENT_BROWSERS,
        "browser_slots_available": accounts.browser_slots_available(),
    }


@app.get("/api/config")
def api_config(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    return load_config(_resolve_account(account_id))


@app.put("/api/config")
@app.post("/api/config")
def api_config_save(
    account_id: str,
    body: dict = Body(...),
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    try:
        raw_cfg = body.get("config") if isinstance(body, dict) and isinstance(body.get("config"), dict) else body
        # 仅允许白名单用户配置项，防止越权篡改内部参数
        allowed_keys = {
            "schedule_time",
            "jitter_minutes",
            "messages",
            "auto_run_enabled",
            "send_gap_min",
            "send_gap_max",
        }
        filtered = {k: v for k, v in (raw_cfg or {}).items() if k in allowed_keys}
        cfg = save_config(filtered, aid)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    scheduler.apply_schedule(aid)
    return {"ok": True, "config": cfg, "next_run": scheduler.next_run_time(aid)}


@app.get("/api/ledger")
def api_ledger(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    rt = load_runtime(aid)
    gs = load_global_settings()
    entries = ledger.load_ledger(aid)
    contacts = []
    for e in entries:
        name = e.get("display_name") or e.get("nickname") or ""
        if not name:
            continue
        spark = int(e.get("streak_days") or e.get("spark_days") or 0)
        contacts.append({
            "display_name": name,
            "avatar": "",
            "custom_message": e.get("custom_message") or "",
            "streak_days": spark,
            "selected": bool(e.get("selected", False)),
            "last_status": e.get("last_status") or ("success" if e.get("last_sent_at") else "pending"),
            "last_sent_at": e.get("last_sent_at"),
        })
    return {
        "contacts": contacts,
        "selected_count": sum(1 for c in contacts if c["selected"]),
        "max_friends_per_user": gs["max_friends_per_user"],
        "contacts_at": rt.get("contacts_at"),
        "contacts_error": rt.get("contacts_error"),
        "fetching": aid in contacts_fetching,
        "account_id": aid,
    }


@app.post("/api/sync")
def api_sync(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    _start_fetch_contacts(_resolve_account(account_id))
    return {"ok": True, "started": True}


@app.post("/api/ledger/selection")
def api_ledger_selection(
    account_id: str,
    body: SelectionBody,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    max_cap = load_global_settings()["max_friends_per_user"]
    deduped = list(dict.fromkeys(str(n).strip() for n in (body.selected_names or []) if str(n).strip()))
    if len(deduped) > max_cap:
        raise HTTPException(status_code=400, detail=f"每人最多选择 {max_cap} 位续火花好友")

    selected_set = set(deduped)
    entries = ledger.load_ledger(aid)
    changes = []
    for e in entries:
        name = e.get("display_name") or e.get("nickname")
        if name:
            changes.append({"display_name": name, "selected": name in selected_set})
    stats = ledger.set_selected(changes, aid)
    return {"ok": True, **stats, "max_friends_per_user": max_cap}


@app.post("/api/ledger/custom-message")
def api_ledger_custom_message(
    account_id: str,
    body: CustomMessageBody,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    msg = (body.message or "").strip()[:200]
    ok = ledger.set_custom_message(body.display_name, msg, aid)
    if not ok:
        raise HTTPException(status_code=404, detail="未在联系人列表中找到该好友")
    return {"ok": True, "display_name": body.display_name, "custom_message": msg}


@app.post("/api/run")
def api_run(
    account_id: str,
    body: RunBody,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    targets = ledger.get_selected(aid)
    if not targets:
        raise HTTPException(status_code=400, detail="请先同步好友并至少勾选 1 位火花好友")
    max_cap = load_global_settings()["max_friends_per_user"]
    if len(targets) > max_cap:
        raise HTTPException(status_code=400, detail=f"当前勾选好友数超出上限（最多 {max_cap} 位），请精简后再试")
    _start_run(aid, bool(body.dry or body.dry_run), trigger="manual")
    return {"ok": True, "started": True}


@app.post("/api/reset-running")
def api_reset_running(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    contacts_fetching.discard(aid)
    set_running(False, aid)
    lock = _lock_for(aid)
    if lock.locked():
        try:
            lock.release()
        except Exception:
            pass
    return {"ok": True}


class SmsSubmitBody(BaseModel):
    code: str = ""


class PhoneSmsStartBody(BaseModel):
    phone: str = ""


@app.post("/api/login/start")
def api_login_start(
    account_id: str,
    force: bool = False,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    _enforce_global_enabled()
    aid = _resolve_account(account_id)
    if _lock_for(aid).locked():
        raise HTTPException(status_code=409, detail="当前账号正在执行任务，请稍候再扫码")
    return login_session.start(aid, force=force)


@app.post("/api/login/start_sms")
def api_login_start_sms(
    account_id: str,
    body: PhoneSmsStartBody,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    _enforce_global_enabled()
    aid = _resolve_account(account_id)
    if _lock_for(aid).locked():
        raise HTTPException(status_code=409, detail="当前账号正在执行任务，请稍候再登录")
    res = login_session.start_phone_sms(aid, body.phone)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error") or "无法发起短信登录")
    return res


@app.post("/api/login/share")
def api_login_share_create(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    _enforce_global_enabled()
    aid = _resolve_account(account_id)
    res = login_session.create_share_token(aid)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error") or "无法生成免登录扫码页链接")
    return res


@app.delete("/api/login/share")
def api_login_share_revoke(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    return login_session.revoke_share_token(aid)


@app.get("/api/public/qr/{share_token}")
def api_public_qr(
    share_token: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    data = login_session.get_public_qr(share_token)
    if data is None:
        raise HTTPException(status_code=404, detail="该临时扫码链接已过期或已失效")
    return {"ok": True, **data}


@app.post("/api/login/sms/send")
def api_login_sms_send(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    res = login_session.send_sms(aid)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error") or "无法发送验证码")
    return res


@app.post("/api/login/sms/submit")
def api_login_sms_submit(
    account_id: str,
    body: SmsSubmitBody,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    res = login_session.submit_sms(aid, body.code)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error") or "验证码提交失败")
    return res


@app.get("/api/login/status")
def api_login_status(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    st = login_session.status(aid)
    if st.get("status") == "success":
        update_runtime(aid, session_status="ok")
    return st


@app.post("/api/login/cancel")
def api_login_cancel(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    aid = _resolve_account(account_id)
    return login_session.cancel(aid)


@app.post("/api/login/check")
def api_login_check(
    account_id: str,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    _enforce_global_enabled()
    aid = _resolve_account(account_id)
    if not _acquire_lock(aid, blocking=False):
        raise HTTPException(status_code=409, detail="当前账号正在执行任务，请稍候")

    def _probe() -> dict:
        state = get_valid_state_path(aid)
        if not state:
            return {"logged_in": False, "status": "expired", "reason": "尚未完成扫码登录"}
        with browser_mod.open_browser(state_path=state) as (_p, _b, _ctx, page):
            if not automation._open_chat_page(page):
                return {"logged_in": False, "status": "expired", "reason": "私信页打开失败，登录态可能已失效"}
            time.sleep(3)
            automation._dismiss_dialogs(page)
            logged, why = automation.check_login(page)
        if logged:
            return {"logged_in": True, "status": "ok", "reason": "登录态有效"}
        return {"logged_in": False, "status": "expired", "reason": why}

    try:
        res = executor.submit_and_wait(_probe, timeout=120)
        update_runtime(aid, session_status=res.get("status", "unknown"))
        if res.get("status") == "expired":
            _notify_forum_event({
                "event": "session_expired",
                "account_id": aid,
                "logged_out": True,
                "reason": res.get("reason", ""),
                "at": int(time.time() * 1000),
            })
        return res
    except Exception as e:
        return {"logged_in": False, "status": "unknown", "reason": f"检测异常: {e}"}
    finally:
        _release_lock(aid)


@app.get("/api/admin/settings")
def api_admin_get_settings(token: str = Header(default="", alias="X-Auth-Token")) -> dict:
    _check_auth(token)
    return {"ok": True, "settings": load_global_settings()}


@app.put("/api/admin/settings")
def api_admin_put_settings(
    body: GlobalSettingsBody,
    token: str = Header(default="", alias="X-Auth-Token"),
) -> dict:
    _check_auth(token)
    prev_proxy = load_global_settings().get("proxy_url", "")
    try:
        updated = save_global_settings(body.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if updated.get("proxy_url", "") != prev_proxy:
        _ip_info_cache["data"] = None
        try:
            executor.submit(browser_mod.clear_idle_browsers)
        except Exception:
            pass
    return {"ok": True, "settings": updated}


@app.get("/api/admin/overview")
def api_admin_overview(token: str = Header(default="", alias="X-Auth-Token")) -> dict:
    """管理员总览接口：仅返回脱敏统计摘要与账号运行状态，绝不暴露任何用户的好友名单或消息内容。"""
    _check_auth(token)
    accts = [_account_summary(a) for a in accounts.list_accounts()]
    gs = load_global_settings()
    rss_mb = 0.0
    try:
        with open("/proc/self/status", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    rss_mb = round(int(line.split()[1]) / 1024.0, 1)
                    break
    except Exception:
        pass
    return {
        "ok": True,
        "settings": gs,
        "engine": {
            "max_concurrent": accounts.MAX_CONCURRENT_BROWSERS,
            "browser_slots_available": accounts.browser_slots_available(),
            "rss_mb": rss_mb,
            "active_fetching": len(contacts_fetching),
        },
        "accounts": accts,
        "logs_tail": recent_logs(80),
    }


if __name__ == "__main__":
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8100"))
    uvicorn.run(app, host=host, port=port, log_level="info")
