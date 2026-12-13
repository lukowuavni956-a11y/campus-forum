"""网页端扫码登录会话管理（含实时状态追踪、全框架二次验证/刷脸码与合法短信二次校验）。

扫码登录流程：

1. start(account_id)      为账号启动专属无头 Chromium（占用全局并发名额），
                          打开抖音并唤起登录二维码；
2. status(account_id)     前端轮询：返回当前状态、阶段、二维码 data URL 或短信二次校验提示；
3. 实时网络与多框架监测    监听 check_qrconnect / passport 响应，同步「已扫码 / 已确认 / 已过期」状态；
                          跨所有 iframe 与主文档监测二次扫码/刷脸码、合法短信二次校验或滑块风控；
4. 成功检测               跨所有抖音域名轮询 sessionid/sessionid_ss/sid_tt/sid_guard/uid_tt，
                          确认后等待重定向落稳再以 AES-256-GCM 加密写入 state.json 并销毁浏览器；
5. cancel(account_id)     手动取消；二维码过期自动刷新；
6. GC                     会话整体超时（默认 5 分钟）自动回收，防浏览器泄漏。
"""

from __future__ import annotations

import base64
import hashlib
import logging
import queue
import re
import secrets
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse

import requests
from playwright.sync_api import sync_playwright

from .accounts import acquire_browser_slot, release_browser_slot
from .config import account_state_path, parse_playwright_proxy
from .state_vault import save_encrypted_state

logger = logging.getLogger("douyin-cloud-streak")

CHAT_URL = "https://www.douyin.com/chat?isPopup=1"

# 扫码等待总时长：覆盖「保存二维码 -> 切抖音扫码 -> 确认 -> 可能的二次安全验证」完整流程
SESSION_TIMEOUT = 300
# 二维码自动刷新次数上限
QR_REFRESH_LIMIT = 5
# 一次性免登录扫码页分享令牌有效期（秒）
SHARE_TOKEN_TTL = 180

# 登录成功判定 Cookie：覆盖抖音各端与子域变体
_LOGIN_COOKIE_NAMES = {"sessionid", "sessionid_ss", "sid_tt", "sid_guard", "uid_tt", "uid_tt_ss"}
_DOUYIN_COOKIE_DOMAINS = ("douyin.com", "iesdouyin.com")

_slot_guard = threading.Lock()
_slot_holders: set[str] = set()

_QR_SELECTORS = [
    "#animate_qrcode_container img",
    '[data-e2e="login-qrcode"] img',
    'div[class*="qrcode"] img',
]

_QR_EXPIRED_TEXTS = ["二维码已过期", "已失效", "已过期", "点击刷新"]

# 二次验证（刷脸/扫码）触发按钮与文案
_VERIFY_TRIGGER_BUTTONS = [
    "手机刷脸验证",
    "刷脸验证",
    "使用抖音扫码验证",
    "抖音扫码验证",
    "扫码验证",
    "扫码核验",
]
_VERIFY_DONE_BUTTONS = ["已完成", "验证成功", "我已完成", "已完成验证"]
_VERIFY_PAGE_HINTS = (
    "安全验证",
    "身份验证",
    "账号保护",
    "手机刷脸验证",
    "刷脸验证",
    "请使用已登录账号的设备扫码",
    "扫码验证",
    "二次验证",
)

# 短信二次校验（仅在用户已点击手机确认后、且出现明确验证弹窗时触发）
_SMS_VERIFY_HINTS = (
    "接收短信验证",
    "短信验证",
    "手机短信验证",
    "验证手机号",
    "输入短信验证码",
    "请输入验证码",
    "发送验证码至",
    "短信验证码",
)
_SMS_TRIGGER_BUTTONS = [
    "接收短信验证码",
    "接收短信验证",
    "手机短信验证",
    "短信验证",
    "通过短信验证",
    "使用手机号验证",
    "手机号验证",
]
_SMS_SEND_BUTTONS = ["获取验证码", "发送验证码", "重新发送", "重新获取", "获取短信验证码"]
_SMS_SUBMIT_BUTTONS = ["验证", "下一步", "确认", "确定", "提交", "立即验证", "完成"]

# 图形/滑块风控（严格遵循不绕过原则，检测到即明确终止并告知用户）
_SLIDER_TEXTS = (
    "拖动滑块",
    "拖动下方滑块",
    "向右拖动",
    "滑块填充拼图",
    "完成拼图",
    "按顺序点击",
    "请依次点击",
    "点击图中",
    "旋转图片",
    "请完成下列验证",
)

# 硬风控/地区拦截错误提示
_HARD_ERROR_HINTS = (
    "当前环境存在风险",
    "当前网络存在风险",
    "网络环境异常",
    "操作过于频繁",
    "操作频繁",
    "暂不支持当前地区",
    "该地区暂不支持",
    "账号存在安全风险",
    "登录失败，请稍后重试",
)

_guard = threading.Lock()
_sessions: dict[str, dict] = {}
_stop_flags: dict[str, threading.Event] = {}
_cmd_queues: dict[str, queue.Queue] = {}
_share_tokens: dict[str, dict] = {}


def _mask_phone(phone: str) -> str:
    clean = re.sub(r"\D+", "", str(phone or ""))
    if len(clean) == 11:
        return f"{clean[:3]}****{clean[-4:]}"
    return "***"


def _revoke_share_tokens_locked(account_id: str) -> int:
    stale = [tok for tok, rec in _share_tokens.items() if rec.get("account_id") == account_id]
    for tok in stale:
        _share_tokens.pop(tok, None)
    return len(stale)


def _prune_share_tokens_locked(now: float) -> None:
    expired = [
        tok
        for tok, rec in _share_tokens.items()
        if now >= float(rec.get("expires_at") or 0)
        or (rec.get("done_at") and now - float(rec["done_at"]) > 12)
    ]
    for tok in expired:
        _share_tokens.pop(tok, None)


def _acquire_slot_tracked(aid: str) -> None:
    acquire_browser_slot()
    with _slot_guard:
        _slot_holders.add(aid)


def _release_slot_once(aid: str) -> None:
    with _slot_guard:
        if aid not in _slot_holders:
            return
        _slot_holders.discard(aid)
    release_browser_slot()


def _hard_expire(aid: str, sid: str) -> None:
    """硬超时保护：仅针对匹配 sid 的当前会话生效，避免误杀重启后的新会话。"""
    with _guard:
        st = _sessions.get(aid)
        if not st or st.get("sid") != sid:
            return
        if st["status"] not in ("queuing", "starting", "waiting_scan", "need_sms"):
            return
        flag = _stop_flags.get(aid)
    if flag:
        flag.set()
    with _guard:
        st = _sessions.get(aid)
        if st and st.get("sid") == sid and st["status"] in ("queuing", "starting", "waiting_scan", "need_sms"):
            st.update(status="expired", stage="expired", message="扫码会话超时，请重新发起扫码", qrcode="")
            logger.warning("[%s] 扫码会话触发硬超时保护（工作线程疑似卡死）", aid)
    _release_slot_once(aid)


def _new_state(aid: str, sid: str, **fields) -> dict:
    st = {
        "sid": sid,
        "mode": "qr",
        "status": "starting",
        "stage": "starting",
        "message": "正在启动授权环境…",
        "qrcode": "",
        "deep_link": "",
        "phone_masked": "",
        "sms_hint": "",
        "sms_sent": False,
        "started_at": time.time(),
        "last_active": time.time(),
        "error": "",
    }
    st.update(fields)
    return st


def start(account_id: str, force: bool = False) -> dict:
    """为指定账号启动扫码会话；force=True 时会先终止旧会话再重新拉取新二维码。"""
    if force:
        cancel(account_id)

    with _guard:
        old = _sessions.get(account_id)
        if old and old.get("mode", "qr") == "qr" and old["status"] in ("queuing", "starting", "waiting_scan", "need_sms"):
            return {"ok": True, "resumed": True, **_public(old)}
        if old and old["status"] in ("queuing", "starting", "waiting_scan", "need_sms"):
            # 若存在不同模式的活动会话，先取消再切换
            pass
    if not force:
        with _guard:
            need_cancel = bool(
                _sessions.get(account_id)
                and _sessions[account_id].get("mode", "qr") != "qr"
                and _sessions[account_id]["status"] in ("queuing", "starting", "waiting_scan", "need_sms")
            )
        if need_cancel:
            cancel(account_id)

    with _guard:
        _revoke_share_tokens_locked(account_id)
        sid = uuid.uuid4().hex[:8]
        flag = threading.Event()
        cmd_q: queue.Queue = queue.Queue(maxsize=16)
        _stop_flags[account_id] = flag
        _cmd_queues[account_id] = cmd_q
        st = _new_state(
            account_id,
            sid,
            mode="qr",
            status="queuing",
            stage="queuing",
            message="正在排队获取云端浏览器…",
        )
        _sessions[account_id] = st

    t = threading.Thread(target=_session_worker, args=(account_id, sid, flag, cmd_q, "qr", ""), daemon=True)
    t.start()
    watchdog = threading.Timer(SESSION_TIMEOUT + 360, lambda: _hard_expire(account_id, sid))
    watchdog.daemon = True
    watchdog.start()
    logger.info("[%s] 网页扫码会话已启动 (sid=%s)", account_id, sid)
    return {"ok": True, "resumed": False, **_public(st)}


def start_phone_sms(account_id: str, phone: str) -> dict:
    """启动抖音网页版「手机号 + 短信验证码」直接登录会话（全程单机可用，绝不落盘明文手机号）。"""
    clean_phone = re.sub(r"\D+", "", str(phone or ""))
    if not re.fullmatch(r"1[3-9]\d{9}", clean_phone):
        return {"ok": False, "error": "请输入有效的 11 位中国大陆手机号"}

    cancel(account_id)
    masked = _mask_phone(clean_phone)

    with _guard:
        _revoke_share_tokens_locked(account_id)
        sid = uuid.uuid4().hex[:8]
        flag = threading.Event()
        cmd_q: queue.Queue = queue.Queue(maxsize=16)
        _stop_flags[account_id] = flag
        _cmd_queues[account_id] = cmd_q
        st = _new_state(
            account_id,
            sid,
            mode="phone_sms",
            phone_masked=masked,
            status="queuing",
            stage="phone_sms",
            message=f"正在启动云端浏览器并向 {masked} 请求抖音登录短信…",
        )
        _sessions[account_id] = st

    t = threading.Thread(
        target=_session_worker,
        args=(account_id, sid, flag, cmd_q, "phone_sms", clean_phone),
        daemon=True,
    )
    t.start()
    watchdog = threading.Timer(SESSION_TIMEOUT + 360, lambda: _hard_expire(account_id, sid))
    watchdog.daemon = True
    watchdog.start()
    logger.info("[%s] 网页手机号短信登录会话已启动 (sid=%s, phone=%s)", account_id, sid, masked)
    return {"ok": True, "resumed": False, **_public(st)}


def create_share_token(account_id: str) -> dict:
    """为当前活跃扫码会话签发一次性免登录临时扫码页令牌（3 分钟有效、扫码结束即作废）。"""
    now = time.time()
    with _guard:
        _prune_share_tokens_locked(now)
        st = _sessions.get(account_id)
        if not st or st.get("mode", "qr") != "qr" or st["status"] not in ("queuing", "starting", "waiting_scan", "need_sms"):
            return {"ok": False, "error": "请先点击「生成扫码二维码」，再创建免登录扫码页链接"}
        sid = st["sid"]
        # 同一扫码会话若已有未过期且剩余 > 30 秒的令牌则复用，避免刷出多条链接
        for tok, rec in _share_tokens.items():
            if rec.get("account_id") == account_id and rec.get("sid") == sid and not rec.get("done_at"):
                rem = int(rec["expires_at"] - now)
                if rem > 30:
                    return {
                        "ok": True,
                        "token": tok,
                        "expires_in": rem,
                        "expires_at": int(rec["expires_at"] * 1000),
                    }
        _revoke_share_tokens_locked(account_id)
        tok = secrets.token_urlsafe(18)
        exp = now + SHARE_TOKEN_TTL
        _share_tokens[tok] = {
            "token": tok,
            "account_id": account_id,
            "sid": sid,
            "created_at": now,
            "expires_at": exp,
            "done_at": None,
        }
    logger.info("[%s] 已签发一次性免登录扫码页令牌 (ttl=%ss)", account_id, SHARE_TOKEN_TTL)
    return {"ok": True, "token": tok, "expires_in": SHARE_TOKEN_TTL, "expires_at": int(exp * 1000)}


def revoke_share_token(account_id: str) -> dict:
    with _guard:
        cnt = _revoke_share_tokens_locked(account_id)
    if cnt:
        logger.info("[%s] 已主动撤销 %s 个免登录扫码页令牌", account_id, cnt)
    return {"ok": True, "revoked": cnt}


def get_public_qr(token: str) -> dict | None:
    """按一次性令牌返回匿名扫码展示信息（零用户身份、零手机号、零 Cookie）。"""
    clean = str(token or "").strip()
    if not clean or len(clean) < 16 or len(clean) > 64:
        return None
    now = time.time()
    with _guard:
        _prune_share_tokens_locked(now)
        rec = _share_tokens.get(clean)
        if not rec:
            return None
        if now >= float(rec.get("expires_at") or 0):
            _share_tokens.pop(clean, None)
            return None
        st = _sessions.get(rec["account_id"])
        if not st or st.get("sid") != rec.get("sid") or st.get("mode", "qr") != "qr":
            _share_tokens.pop(clean, None)
            return None

        status_val = st["status"]
        stage_val = st.get("stage") or status_val
        if status_val in ("success", "failed", "expired", "cancelled"):
            if not rec.get("done_at"):
                rec["done_at"] = now
            elif now - float(rec["done_at"]) > 12:
                _share_tokens.pop(clean, None)
                return None

        if status_val == "waiting_scan":
            if stage_val == "verify_qr":
                public_msg = "抖音弹出二次安全验证，请直接用手机抖音扫一扫下方新二维码"
            elif stage_val == "scanned":
                public_msg = "已扫码，请在手机抖音上点击「确认登录」"
            elif stage_val == "confirmed":
                public_msg = "手机已点击确认，正在等待抖音下发登录态…"
            else:
                public_msg = "请使用手机抖音 App 摄像头扫一扫下方二维码"
        elif status_val == "need_sms":
            public_msg = "扫码已确认，请回到原手机输入抖音短信验证码完成核验"
        elif status_val == "success":
            public_msg = "授权登录成功，本临时页面已自动失效，可安全关闭"
        elif status_val in ("expired", "cancelled"):
            public_msg = "本次扫码链接已失效，请回到原页面重新发起"
        elif status_val == "failed":
            public_msg = "本次扫码未能完成，请回到原页面查看提示并重试"
        else:
            public_msg = "正在拉取抖音官方登录二维码，请稍候…"

        return {
            "status": status_val,
            "stage": stage_val,
            "qrcode": st["qrcode"] if status_val == "waiting_scan" else "",
            "message": public_msg,
            "expires_in": max(0, int(float(rec["expires_at"]) - now)),
        }


def status(account_id: str) -> dict:
    """查询会话状态（前端轮询入口）。无会话时返回 idle。"""
    with _guard:
        st = _sessions.get(account_id)
        if not st:
            return {
                "mode": "qr",
                "status": "idle",
                "stage": "idle",
                "message": "",
                "qrcode": "",
                "deep_link": "",
                "phone_masked": "",
                "sms_hint": "",
                "sms_sent": False,
                "error": "",
            }
        if st["status"] in ("waiting_scan", "need_sms"):
            st["last_active"] = time.time()
        return _public(st)


def send_sms(account_id: str) -> dict:
    """触发抖音二次验证弹窗中的「获取/发送短信验证码」按钮。"""
    with _guard:
        st = _sessions.get(account_id)
        q = _cmd_queues.get(account_id)
        if not st or st.get("status") != "need_sms" or q is None:
            return {"ok": False, "error": "当前未处于短信二次验证阶段，请先完成扫码"}
    try:
        q.put_nowait(("send_sms", ""))
    except queue.Full:
        return {"ok": False, "error": "操作过于频繁，请稍候 2 秒重试"}
    return {"ok": True, "message": "已请求抖音发送短信验证码，请留意手机短信"}


def submit_sms(account_id: str, code: str) -> dict:
    """向抖音二次验证弹窗提交用户本人收到的短信验证码。"""
    clean = re.sub(r"\D+", "", str(code or ""))
    if len(clean) < 4 or len(clean) > 8:
        return {"ok": False, "error": "请输入 4～8 位数字短信验证码"}
    with _guard:
        st = _sessions.get(account_id)
        q = _cmd_queues.get(account_id)
        if not st or st.get("status") != "need_sms" or q is None:
            return {"ok": False, "error": "当前未处于短信二次验证阶段，请先完成扫码"}
    try:
        q.put_nowait(("submit_sms", clean))
    except queue.Full:
        return {"ok": False, "error": "正在提交上一条验证码，请稍候"}
    return {"ok": True, "message": "已提交验证码，正在校验登录状态…"}


def cancel(account_id: str) -> dict:
    """取消/终止会话并释放浏览器。"""
    with _guard:
        _revoke_share_tokens_locked(account_id)
        st = _sessions.get(account_id)
        if not st or st["status"] in ("success", "failed", "expired", "cancelled"):
            _sessions.pop(account_id, None)
            return {"ok": True, "message": "无进行中的授权会话"}
        flag = _stop_flags.get(account_id)
    if flag:
        flag.set()
    for _ in range(30):
        time.sleep(0.1)
        with _guard:
            cur = _sessions.get(account_id)
            if not cur or cur["status"] not in ("queuing", "starting", "waiting_scan", "need_sms"):
                break
    else:
        with _guard:
            cur = _sessions.get(account_id)
            if cur and cur["status"] in ("waiting_scan", "need_sms"):
                cur["status"] = "cancelled"
                cur["stage"] = "cancelled"
                cur["message"] = "已取消"
    logger.info("[%s] 授权会话已取消", account_id)
    return {"ok": True, "message": "已取消"}


def _public(st: dict) -> dict:
    show_qr = st["status"] == "waiting_scan"
    return {
        "mode": st.get("mode", "qr"),
        "status": st["status"],
        "stage": st.get("stage") or st["status"],
        "message": st["message"],
        "qrcode": st["qrcode"] if show_qr else "",
        "deep_link": st.get("deep_link", "") if show_qr else "",
        "phone_masked": st.get("phone_masked", ""),
        "sms_hint": st.get("sms_hint", "") if st["status"] == "need_sms" else "",
        "sms_sent": bool(st.get("sms_sent", False)) if st["status"] == "need_sms" else False,
        "error": st["error"],
    }


def _qr_looks_valid(img) -> bool:
    """像素级校验二维码图：黑白像素须同时占显著比例。"""
    try:
        g = img.convert("L")
        hist = g.histogram()
        total = sum(hist)
        if not total:
            return False
        dark = sum(hist[:64]) / total
        light = sum(hist[192:]) / total
        return dark > 0.04 and light > 0.04
    except Exception:
        return False


def _enhance_qr_image(data_url: str) -> tuple[str, str, bool, bool]:
    """对提取到的二维码做白边静区补全、短链提取与真二维码条码校验。

    返回 (data_url, deep_link, valid_pixels, has_qr_barcode)。
    """
    deep_link = ""
    has_barcode = False
    if not data_url or not data_url.startswith("data:image"):
        return data_url, deep_link, False, False
    try:
        from io import BytesIO
        from PIL import Image

        raw_b64 = data_url.split("base64,")[1] if "base64," in data_url else data_url
        img_data = base64.b64decode(raw_b64)
        original_rgba = Image.open(BytesIO(img_data)).convert("RGBA")

        bg = Image.new("RGBA", original_rgba.size, (255, 255, 255, 255))
        composited = Image.alpha_composite(bg, original_rgba).convert("RGB")
        valid = _qr_looks_valid(composited)

        pad = 32
        padded_img = Image.new(
            "RGB", (composited.size[0] + pad * 2, composited.size[1] + pad * 2), "WHITE"
        )
        padded_img.paste(composited, (pad, pad))

        try:
            import zxingcpp
            results = zxingcpp.read_barcodes(padded_img)
            if results:
                has_barcode = True
                qr_text = results[0].text
                if any(d in qr_text for d in ("douyin.com", "snssdk.com", "iesdouyin.com", "amemv.com", "http")):
                    deep_link = qr_text
        except Exception:
            pass

        buf = BytesIO()
        padded_img.save(buf, format="PNG")
        enhanced_b64 = base64.b64encode(buf.getvalue()).decode()
        return f"data:image/png;base64,{enhanced_b64}", deep_link, valid, has_barcode
    except Exception:
        return data_url, deep_link, True, False


def _qr_fingerprint(data_url: str, deep_link: str = "") -> str:
    if deep_link:
        return f"dl:{deep_link}"
    return "sha:" + hashlib.sha256((data_url or "").encode("utf-8", errors="ignore")).hexdigest()[:24]


def _extract_valid_qrcode(page, timeout_ms: int = 45000) -> tuple[str, str]:
    """提取二维码并做像素校验；黑屏/空白过渡帧自动点击刷新重试。"""
    deadline = time.time() + timeout_ms / 1000
    while time.time() < deadline:
        qr = _wait_and_extract_qrcode(page, timeout_ms=12000)
        if qr:
            enhanced, deep_link, valid, _has_bc = _enhance_qr_image(qr)
            if valid:
                return enhanced, deep_link
            logger.warning("二维码像素校验失败（疑似黑屏/空白过渡帧），尝试刷新重试")
        try:
            _click_qr_refresh(page)
        except Exception:
            pass
        page.wait_for_timeout(2500)
    return "", ""


def _set(aid: str, sid: str, **fields) -> None:
    with _guard:
        st = _sessions.get(aid)
        if st is None or st.get("sid") != sid:
            return
        st.update(fields)
        st["last_active"] = time.time()


def _is_stopped(aid: str, stop_flag: threading.Event) -> bool:
    return stop_flag.is_set()


def _launch_browser(pw):
    """无头低内存模式启动 Chromium（支持管理员配置的可选出口代理）。"""
    common: dict = dict(
        args=[
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
            "--disable-blink-features=AutomationControlled",
            "--disable-extensions",
            "--disable-software-rasterizer",
            "--renderer-process-limit=2",
            "--no-zygote",
            "--mute-audio",
        ],
        ignore_default_args=["--enable-automation"],
    )
    proxy_cfg = parse_playwright_proxy()
    if proxy_cfg:
        common["proxy"] = proxy_cfg
    return pw.chromium.launch(headless=True, **common), None


def _safe_url_path(url: str) -> str:
    try:
        p = urlparse(url or "")
        return f"{p.netloc}{p.path}" if p.netloc else (url or "")[:80]
    except Exception:
        return ""


def _sanitize_text(text: str, max_len: int = 220) -> str:
    """脱敏页面文本摘要用于排障日志：屏蔽连续 7 位以上数字（如未脱敏手机号/验证码）。"""
    cleaned = re.sub(r"\s+", " ", (text or "")).strip()
    cleaned = re.sub(r"\d{7,}", "***", cleaned)
    return cleaned[:max_len]


_SKIP_FRAME_SUBSTRINGS = ("x-storage-web", "storage-bridge", "about:blank")


def _all_frames(page) -> list:
    frames = []
    try:
        if page.main_frame:
            frames.append(page.main_frame)
        for f in page.frames:
            if f == page.main_frame:
                continue
            u = (f.url or "").lower()
            if any(skip in u for skip in _SKIP_FRAME_SUBSTRINGS):
                continue
            frames.append(f)
    except Exception:
        pass
    return frames


def _get_douyin_cookies(context) -> list[dict]:
    try:
        all_cookies = context.cookies()
    except Exception:
        try:
            return context.cookies("https://www.douyin.com")
        except Exception:
            return []
    return [
        c for c in all_cookies
        if any(dom in (c.get("domain") or "").lower() for dom in _DOUYIN_COOKIE_DOMAINS)
    ]


def _has_login_cookie(cookies: list[dict]) -> bool:
    return any(c.get("name") in _LOGIN_COOKIE_NAMES and c.get("value") for c in cookies)


def _session_worker(
    aid: str,
    sid: str,
    stop_flag: threading.Event,
    cmd_q: queue.Queue,
    mode: str = "qr",
    phone: str = "",
) -> None:
    pw = None
    browser = None
    xvfb_proc = None
    masked_phone = _mask_phone(phone) if phone else ""
    try:
        _acquire_slot_tracked(aid)
        if _is_stopped(aid, stop_flag):
            raise CancelledError()

        _set(
            aid,
            sid,
            status="starting",
            stage="phone_sms" if mode == "phone_sms" else "starting",
            message="正在打开抖音登录页…",
        )
        pw = sync_playwright().start()
        browser, xvfb_proc = _launch_browser(pw)
        chrome_major = (browser.version or "").split(".")[0] or "124"
        context = browser.new_context(
            viewport={"width": 1366, "height": 900},
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                f"(KHTML, like Gecko) Chrome/{chrome_major}.0.0.0 Safari/537.36"
            ),
            locale="zh-CN",
            timezone_id="Asia/Shanghai",
        )
        context.add_init_script(
            "const _spoof=(proto)=>{const g=proto.getParameter;"
            "proto.getParameter=function(p){if(p===37445)return 'Intel Inc.';"
            "if(p===37446)return 'Intel Iris OpenGL Engine';return g.apply(this,[p]);};};"
            "if(window.WebGLRenderingContext)_spoof(WebGLRenderingContext.prototype);"
            "if(window.WebGL2RenderingContext)_spoof(WebGL2RenderingContext.prototype);"
        )
        page = context.new_page()
        try:
            from .browser import _apply_stealth
            _apply_stealth(page)
        except Exception:
            pass

        # 实时追踪抖音 Passport / check_qrconnect 网络状态（严禁记录 Cookie / Token 等机密）
        net_state: dict = {
            "qr_status": "new",
            "last_sig": None,
            "scanned_at": 0.0,
            "confirmed_at": 0.0,
            "api_expired": False,
            "api_refused": False,
            "last_err_code": 0,
            "last_err_desc": "",
            "verify_type": "",
            "has_verify_conf": False,
            "has_redirect": False,
        }

        def _extract_verify_type(data_obj: dict) -> str:
            raw_conf = (
                data_obj.get("verify_center_decision_conf")
                or data_obj.get("verify_decision")
                or data_obj.get("extra")
                or ""
            )
            txt = str(raw_conf)
            if not txt:
                return ""
            found = []
            for kw in ("sms", "mobile", "face", "qrcode", "qr", "slide", "whirl", "click", "3d", "captcha", "passport", "verify"):
                if kw in txt.lower():
                    found.append(kw)
            return ",".join(found[:6])

        def _on_response(resp) -> None:
            try:
                url = resp.url or ""
                if "check_qrconnect" in url:
                    if resp.status != 200:
                        sig = ("http", resp.status)
                        if sig != net_state["last_sig"]:
                            net_state["last_sig"] = sig
                            logger.warning("[%s] check_qrconnect 非 200 响应: http=%s", aid, resp.status)
                        return
                    try:
                        body = resp.json()
                    except Exception:
                        sig = ("nonjson", resp.status)
                        if sig != net_state["last_sig"]:
                            net_state["last_sig"] = sig
                            logger.warning("[%s] check_qrconnect 返回非 JSON 响应", aid)
                        return
                    data = body.get("data") if isinstance(body, dict) else None
                    if not isinstance(data, dict):
                        return
                    msg_val = str(body.get("message") or "").strip().lower()
                    st_val = str(data.get("status") or "").strip().lower()
                    err_code = int(data.get("error_code") or 0)
                    desc = str(data.get("description") or "").strip()
                    extra_str = str(data.get("extra") or "")
                    has_redirect = bool(data.get("redirect_url"))
                    has_verify = bool(
                        data.get("verify_center_decision_conf")
                        or data.get("verify_decision")
                        or data.get("verify_ticket")
                        or data.get("pack_verify_way")
                        or data.get("verify_scene_desc")
                        or err_code == 2046
                        or "verify" in extra_str.lower()
                        or "decision" in extra_str.lower()
                    )
                    vtype = _extract_verify_type(data) if has_verify else ""
                    keys = tuple(sorted(k for k, v in data.items() if v not in ("", None, 0, False)))

                    prev_st = net_state["qr_status"]
                    sig = (msg_val, st_val, err_code, has_redirect, has_verify, vtype, keys)
                    if sig != net_state["last_sig"]:
                        net_state["last_sig"] = sig
                        if st_val:
                            net_state["qr_status"] = st_val
                        logger.info(
                            "[%s] check_qrconnect 变化: %s -> %s (msg=%s, err=%s, desc=%s, redirect=%s, verify=%s[%s], keys=%s)",
                            aid,
                            prev_st,
                            st_val or "(empty)",
                            msg_val or "-",
                            err_code,
                            _sanitize_text(desc, 100) or "-",
                            has_redirect,
                            has_verify,
                            vtype or "-",
                            ",".join(keys[:14]),
                        )

                    if st_val in ("scanned", "2") and not net_state["scanned_at"]:
                        net_state["scanned_at"] = time.time()
                    if st_val in ("confirmed", "confirm", "3") or has_verify or (err_code != 0 and net_state["scanned_at"] > 0 and err_code != 1104):
                        if not net_state["confirmed_at"]:
                            net_state["confirmed_at"] = time.time()
                        net_state["has_redirect"] = net_state["has_redirect"] or has_redirect
                        if has_verify:
                            net_state["has_verify_conf"] = True
                            if vtype:
                                net_state["verify_type"] = vtype
                    if st_val in ("expired", "6") or err_code == 1104:
                        net_state["api_expired"] = True
                    if st_val in ("refused", "canceled", "cancelled", "4"):
                        net_state["api_refused"] = True
                    if err_code != 0:
                        net_state["last_err_code"] = err_code
                        if desc:
                            net_state["last_err_desc"] = _sanitize_text(desc, 120)
                elif mode == "phone_sms" or net_state["scanned_at"] or net_state["confirmed_at"]:
                    low = url.lower()
                    if any(low.endswith(ext) or f"{ext}?" in low for ext in (".js", ".css", ".png", ".jpg", ".jpeg", ".webp", ".avif", ".svg", ".woff", ".woff2", ".gif", ".ico")):
                        return
                    if not any(k in low for k in ("passport", "verify", "ucenter", "sso", "captcha", "decision", "sms", "security")):
                        return
                    if any(skip in low for skip in ("get_qrcode", "challenge", "get_client_cert", "monitor_web", "monitor_browser", "storage-bridge")):
                        return
                    ct = (resp.headers.get("content-type") or "").lower()
                    path = _safe_url_path(url)
                    if "json" not in ct:
                        logger.info("[%s] 授权验证相关响应: %s http=%s ct=%s", aid, path, resp.status, ct[:40])
                        return
                    try:
                        body = resp.json()
                    except Exception:
                        return
                    data = body.get("data") if isinstance(body, dict) else {}
                    if not isinstance(data, dict):
                        data = {}
                    err_code = int(data.get("error_code") or body.get("error_code") or body.get("code") or 0)
                    desc = str(data.get("description") or body.get("description") or body.get("message") or body.get("msg") or "").strip()
                    verify_flag = bool(
                        data.get("verify_center_decision_conf")
                        or data.get("verify_decision")
                        or data.get("verify_ticket")
                    )
                    vtype = _extract_verify_type(data) if verify_flag else ""
                    keys = sorted(k for k in data.keys())[:10]
                    logger.info(
                        "[%s] passport/verify 响应: %s http=%s err=%s verify=%s[%s] desc=%s keys=%s",
                        aid,
                        path,
                        resp.status,
                        err_code,
                        verify_flag,
                        vtype or "-",
                        _sanitize_text(desc, 100) or "-",
                        ",".join(keys) or "-",
                    )
                    if err_code != 0 and desc:
                        net_state["last_err_code"] = err_code
                        net_state["last_err_desc"] = _sanitize_text(desc, 120)
                    if verify_flag:
                        net_state["has_verify_conf"] = True
                        if vtype:
                            net_state["verify_type"] = vtype
                        if not net_state["confirmed_at"]:
                            net_state["confirmed_at"] = time.time()
            except Exception:
                pass

        page.on("response", _on_response)

        for _goto_attempt in range(2):
            try:
                page.goto(CHAT_URL, timeout=60000, wait_until="domcontentloaded")
                break
            except Exception:
                if _goto_attempt == 0:
                    page.wait_for_timeout(1500)
                    continue
                logger.info("[%s] 打开登录页失败，继续尝试等待二维码", aid)

        initial_qr_fp = ""
        current_verify_qr_fp = ""
        initial_cookie_names = {c.get("name", "") for c in _get_douyin_cookies(context) if c.get("name")}
        sms_mode = False
        sms_sent = False

        if mode == "phone_sms":
            try:
                page.wait_for_selector("#douyin_login_comp_flat_panel", timeout=15000)
            except Exception:
                pass
            ok_init, init_detail = _setup_phone_sms_login(page, phone)
            if not ok_init:
                raise RuntimeError(init_detail or "未能打开抖音验证码登录表单，请稍后重试")
            page.wait_for_timeout(2400)
            if _slider_captcha_present(page):
                logger.warning("[%s] 手机号短信登录触发图形/滑块验证，安全终止", aid)
                _set(
                    aid,
                    sid,
                    status="failed",
                    stage="failed",
                    message="抖音发送短信前触发了图形/滑块安全验证（常见于机房 IP）。系统不会绕过验证，请切换「扫码授权」并使用「免登录扫码页」完成登录，或请管理员配置国内出口代理。",
                    error="slider_captcha",
                    qrcode="",
                )
                return
            panel_err = _read_login_panel_error(page)
            api_err = net_state.get("last_err_desc") or ""
            api_code = int(net_state.get("last_err_code") or 0)
            if panel_err or (api_code and api_err and "成功" not in api_err):
                err_txt = panel_err or api_err
                is_app_only = api_code == 2023 or ("APP" in err_txt.upper() and "登录" in err_txt)
                logger.warning("[%s] 手机号发送验证码被抖音拒绝(code=%s)：%s", aid, api_code, err_txt)
                _set(
                    aid,
                    sid,
                    status="failed",
                    stage="failed",
                    message=(
                        f"抖音风控限制该号码/当前网络通过网页短信登录（{err_txt}）。建议改用「扫码授权」并通过「免登录扫码页」在其他设备打开后扫一扫完成绑定。"
                        if is_app_only
                        else f"抖音未下发短信验证码：{err_txt}。可核对手机号后重试，或直接改用「扫码授权」。"
                    ),
                    error="app_login_required" if is_app_only else err_txt,
                    qrcode="",
                )
                return
            sms_mode = True
            sms_sent = True
            logger.info("[%s] 手机号验证码登录已触发发码 (phone=%s, detail=%s)", aid, masked_phone, init_detail)
            _set(
                aid,
                sid,
                status="need_sms",
                stage="phone_sms",
                sms_sent=True,
                sms_hint=f"已向 {masked_phone} 请求抖音登录短信验证码",
                message=f"已向 {masked_phone} 发送抖音登录短信，请输入收到的 4～6 位验证码",
                qrcode="",
            )
        else:
            try:
                page.wait_for_selector("#animate_qrcode_container", timeout=12000)
            except Exception:
                pass

            try:
                page.locator(
                    "#douyin_login_comp_flat_panel > div > div:nth-child(2) > div > div:nth-child(4) > p"
                ).click(timeout=500)
            except Exception:
                pass
            try:
                page.get_by_text("扫码登录").first.click(timeout=500)
            except Exception:
                pass
            try:
                page.wait_for_selector("#animate_qrcode_container", timeout=5000)
            except Exception:
                pass
            try:
                page.locator("#animate_qrcode_container").first.click(timeout=1500)
            except Exception:
                pass

            enhanced_qr, deep_link = _extract_valid_qrcode(page)
            if not enhanced_qr:
                if _slider_captcha_present(page):
                    raise RuntimeError(
                        "抖音触发图形/滑块安全验证（常见于境外机房 IP），系统不会绕过验证。请稍后重试，或请管理员在后台配置国内出口代理。"
                    )
                raise RuntimeError("未能从页面提取到有效的登录二维码，请稍后重试")

            initial_qr_fp = _qr_fingerprint(enhanced_qr, deep_link)

            _set(
                aid,
                sid,
                status="waiting_scan",
                stage="qr",
                message="请使用手机抖音 App 扫一扫二维码登录",
                qrcode=enhanced_qr,
                deep_link=deep_link,
            )

        session_start_ts = time.time()
        deadline = session_start_ts + SESSION_TIMEOUT
        hard_max_deadline = session_start_ts + SESSION_TIMEOUT + 300
        refresh_count = 0
        verify_btn_clicked = False
        slider_polls = 0
        polls = 0
        last_diag_at = 0.0
        announced_scanned = False
        announced_confirmed = False
        announced_verify_hint = ""

        while time.time() < deadline:
            if _is_stopped(aid, stop_flag):
                raise CancelledError()

            # 1. 处理用户通过前端下发的短信发送 / 提交动作（兼容「手机号直接登录」与「扫码后二次短信验证」）
            while True:
                try:
                    cmd, arg = cmd_q.get_nowait()
                except queue.Empty:
                    break
                if cmd == "send_sms":
                    use_direct_panel = mode == "phone_sms" and _locate_verify_modal_scope(page)[1] is None
                    if use_direct_panel:
                        ok_click, click_detail = _click_phone_sms_send(page)
                    else:
                        ok_click, click_detail = _click_sms_send_in_verify_modal(page)
                    page.wait_for_timeout(1500)
                    if _slider_captcha_present(page):
                        logger.warning("[%s] 重发短信触发图形/滑块验证，安全终止", aid)
                        _set(
                            aid,
                            sid,
                            status="failed",
                            stage="failed",
                            message="抖音要求完成图形/滑块安全验证，系统不会绕过验证。请改用「扫码授权 + 免登录扫码页」登录。",
                            error="slider_captcha",
                            qrcode="",
                        )
                        return
                    snap_after = _collect_diagnostic_snapshot(page)
                    if ok_click:
                        sms_sent = True
                        logger.info(
                            "[%s] 已点击发送短信「%s」(%s)，点击后页面=%s",
                            aid,
                            click_detail,
                            mode,
                            snap_after["text"] or "-",
                        )
                        _set(
                            aid,
                            sid,
                            status="need_sms",
                            stage="phone_sms" if use_direct_panel else "sms",
                            sms_sent=True,
                            message="已触发抖音向您的手机发送短信验证码，请留意短信并输入验证码",
                        )
                    else:
                        logger.info(
                            "[%s] 未找到可点击的发送按钮(%s, mode=%s)，当前页面=%s",
                            aid,
                            click_detail or "-",
                            mode,
                            snap_after["text"] or "-",
                        )
                        _set(
                            aid,
                            sid,
                            status="need_sms",
                            stage="phone_sms" if use_direct_panel else "sms",
                            sms_sent=sms_sent,
                            message="验证码可能已发送或仍在倒计时中，请直接输入收到的短信验证码",
                        )
                elif cmd == "submit_sms":
                    deadline = min(hard_max_deadline, max(deadline, time.time() + 180))
                    net_state["last_err_code"] = 0
                    net_state["last_err_desc"] = ""
                    use_direct_panel = mode == "phone_sms" and _locate_verify_modal_scope(page)[1] is None
                    if use_direct_panel:
                        ok_sub, sub_detail = _fill_and_submit_phone_sms(page, arg)
                    else:
                        ok_sub, sub_detail = _fill_and_submit_sms_in_verify_modal(page, arg)
                    page.wait_for_timeout(2000)
                    if _slider_captcha_present(page):
                        logger.warning("[%s] 提交短信验证码后触发图形/滑块验证，安全终止", aid)
                        _set(
                            aid,
                            sid,
                            status="failed",
                            stage="failed",
                            message="抖音在提交验证码后触发了图形/滑块安全验证，系统不会绕过验证。请改用「扫码授权 + 免登录扫码页」登录。",
                            error="slider_captcha",
                            qrcode="",
                        )
                        return
                    snap_sub = _collect_diagnostic_snapshot(page)
                    if ok_sub:
                        panel_err = _read_login_panel_error(page) if use_direct_panel else ""
                        api_err = net_state.get("last_err_desc") or ""
                        logger.info(
                            "[%s] 已提交短信验证码(%s, mode=%s)，提交后页面=%s",
                            aid,
                            sub_detail,
                            mode,
                            snap_sub["text"] or "-",
                        )
                        if panel_err or (net_state.get("last_err_code") and api_err and net_state.get("last_err_code") != 2046):
                            err_hint = panel_err or api_err
                            _set(
                                aid,
                                sid,
                                status="need_sms",
                                stage="phone_sms" if use_direct_panel else "sms",
                                sms_sent=sms_sent,
                                message=f"抖音提示：{err_hint}，请核对后重新输入或重新获取验证码",
                            )
                        else:
                            _set(
                                aid,
                                sid,
                                status="need_sms",
                                stage="phone_sms" if use_direct_panel else "sms",
                                sms_sent=sms_sent,
                                message="已提交短信验证码，正在等待抖音校验并下发登录态…",
                            )
                    else:
                        logger.warning(
                            "[%s] 未能定位短信验证码输入框(%s, mode=%s)，当前页面=%s",
                            aid,
                            sub_detail or "-",
                            mode,
                            snap_sub["text"] or "-",
                        )
                        _set(
                            aid,
                            sid,
                            status="need_sms",
                            stage="phone_sms" if use_direct_panel else "sms",
                            sms_sent=sms_sent,
                            message="未定位到验证码输入框，请重新发起授权或切换扫码登录",
                        )

            # 2. 跨所有抖音域名检测登录成功 Cookie
            cookies = _get_douyin_cookies(context)
            if _has_login_cookie(cookies):
                # 等待重定向及 www.douyin.com 域 Cookie 落稳
                page.wait_for_timeout(1800)
                cookies = _get_douyin_cookies(context)
                _save_state(context, aid)
                _set(
                    aid,
                    sid,
                    status="success",
                    stage="success",
                    message=f"登录成功！已加密保存该账号的登录态（{len(cookies)} 条 Cookie）",
                    qrcode="",
                )
                logger.info("[%s] 网页扫码登录成功，state.json 已加密更新（共 %s 条 Cookie）", aid, len(cookies))
                return

            polls += 1
            now = time.time()

            # 3. 实时同步手机扫码/确认进度给前端
            if net_state["scanned_at"] and not announced_scanned and not net_state["confirmed_at"]:
                announced_scanned = True
                _set(
                    aid,
                    sid,
                    stage="scanned",
                    message="📱 已扫码！请在手机抖音 App 上点击「确认登录」…",
                )

            if net_state["confirmed_at"] and not announced_confirmed:
                announced_confirmed = True
                deadline = min(hard_max_deadline, max(deadline, time.time() + 180))
                _set(
                    aid,
                    sid,
                    stage="confirmed",
                    message="✅ 手机已点击确认，正在等待抖音校验登录态（如弹出二次安全验证将自动提示）…",
                )

            # 4. 定期排障日志（扫码确认后加密频率输出 URL/Frame/可见文案摘要，彻底杜绝黑盒卡死）
            diag_interval = 12.0 if net_state["confirmed_at"] else 20.0
            if (net_state["confirmed_at"] and now - last_diag_at >= diag_interval) or (not net_state["confirmed_at"] and polls % 12 == 0):
                last_diag_at = now
                cur_names = {c.get("name", "") for c in cookies if c.get("name")}
                added_names = sorted(cur_names - initial_cookie_names)
                if net_state["confirmed_at"] or net_state["scanned_at"]:
                    snap = _collect_diagnostic_snapshot(page)
                    logger.info(
                        "[%s] 扫码后状态快照: qr=%s url=%s frames=%s added_cookies=%s text=%s",
                        aid,
                        net_state["qr_status"],
                        snap["url"],
                        ",".join(snap["frames"][:5]) or "-",
                        ",".join(added_names) or "无",
                        snap["text"] or "-",
                    )
                else:
                    logger.info(
                        "[%s] 等待扫码确认中 (qr=%s, cookie数=%s, 新增=%s)",
                        aid,
                        net_state["qr_status"],
                        len(cur_names),
                        ",".join(added_names) or "无",
                    )

            # 5. 二维码过期或手机端取消（仅 QR 模式执行，支持接口状态 + 页面文本双保险）
            if mode == "qr" and not net_state["confirmed_at"] and not sms_mode:
                if net_state["api_refused"]:
                    net_state["api_refused"] = False
                    net_state["scanned_at"] = 0.0
                    announced_scanned = False
                    logger.info("[%s] 手机端取消了本次扫码登录，自动刷新二维码", aid)
                    _click_qr_refresh(page)
                    page.wait_for_timeout(2000)
                    new_qr, new_dl = _extract_valid_qrcode(page, timeout_ms=25000)
                    if new_qr:
                        initial_qr_fp = _qr_fingerprint(new_qr, new_dl)
                        _set(
                            aid,
                            sid,
                            status="waiting_scan",
                            stage="qr",
                            qrcode=new_qr,
                            deep_link=new_dl,
                            message="检测到手机端取消确认，已自动生成新二维码，请重新扫码",
                        )
                elif net_state["api_expired"] or _qr_expired(page):
                    net_state["api_expired"] = False
                    net_state["scanned_at"] = 0.0
                    announced_scanned = False
                    refresh_count += 1
                    if refresh_count > QR_REFRESH_LIMIT:
                        raise RuntimeError("二维码刷新次数过多，请重新发起扫码")
                    logger.info("[%s] 登录二维码已过期，第 %s 次自动刷新", aid, refresh_count)
                    _click_qr_refresh(page)
                    page.wait_for_timeout(2500)
                    new_qr, new_dl = _extract_valid_qrcode(page, timeout_ms=30000)
                    if new_qr:
                        initial_qr_fp = _qr_fingerprint(new_qr, new_dl)
                        _set(
                            aid,
                            sid,
                            status="waiting_scan",
                            stage="qr",
                            qrcode=new_qr,
                            deep_link=new_dl,
                            message=f"二维码已自动刷新（第 {refresh_count} 次），请重新扫码",
                        )

            # 6. 图形/滑块风控检测（跨所有可见 frame；检测到即明确停止，绝不尝试绕过）
            if _slider_captcha_present(page):
                slider_polls += 1
                if slider_polls >= 3:
                    logger.warning("[%s] 触发图形/滑块安全验证（风控拦截），终止扫码会话", aid)
                    _set(
                        aid,
                        sid,
                        status="failed",
                        stage="failed",
                        message="抖音触发图形/滑块安全验证（境外机房 IP 常见风控），系统不会绕过验证。请稍后重试，或联系管理员在后台配置中国大陆出口代理。",
                        error="slider_captcha",
                        qrcode="",
                    )
                    return
            else:
                slider_polls = 0

            # 7. 全框架二次安全验证处理（刷脸码 / 二次扫码 / 合法短信二次验证）
            in_post_confirm = bool(net_state["confirmed_at"] or net_state["has_verify_conf"])
            verify_hint_hit = _any_frame_has_text(page, _VERIFY_PAGE_HINTS)
            if verify_hint_hit and verify_hint_hit != announced_verify_hint:
                announced_verify_hint = verify_hint_hit
                snap_v = _collect_diagnostic_snapshot(page)
                logger.info(
                    "[%s] 页面命中二次验证文案「%s」: url=%s frames=%s text=%s",
                    aid,
                    verify_hint_hit,
                    snap_v["url"],
                    ",".join(snap_v["frames"][:5]) or "-",
                    snap_v["text"] or "-",
                )

            if in_post_confirm or verify_hint_hit:
                # 7A. 若有「刷脸验证 / 扫码验证」入口按钮，自动点开以展示二次验证二维码
                if not verify_btn_clicked:
                    clicked_label = _js_click_first_any_frame(page, _VERIFY_TRIGGER_BUTTONS)
                    if clicked_label:
                        verify_btn_clicked = True
                        sms_mode = False
                        logger.info("[%s] 触发二次安全验证，已点击「%s」", aid, clicked_label)
                        _set(
                            aid,
                            sid,
                            status="waiting_scan",
                            stage="verify_qr",
                            message=f"⚠️ 抖音触发二次安全验证（{clicked_label}），正在提取新验证二维码…",
                        )
                        page.wait_for_timeout(2500)

                # 7B. 跨所有 frame 尝试提取【经条码校验且不同于初始登录码】的真·二次验证二维码
                qr_verify = _extract_verify_qr_any_frame(page, exclude_initial_fp=initial_qr_fp)
                if qr_verify:
                    enhanced_v, deep_v, valid_v, has_bc_v = _enhance_qr_image(qr_verify)
                    v_fp = _qr_fingerprint(enhanced_v, deep_v)
                    if valid_v and has_bc_v and v_fp != initial_qr_fp:
                        if v_fp != current_verify_qr_fp:
                            current_verify_qr_fp = v_fp
                            sms_mode = False
                            logger.info("[%s] 已提取到抖音二次安全验证真二维码 (fp=%s)", aid, v_fp[:32])
                            _set(
                                aid,
                                sid,
                                status="waiting_scan",
                                stage="verify_qr",
                                qrcode=enhanced_v,
                                deep_link=deep_v,
                                message="⚠️ 抖音要求二次安全验证！请立即用抖音 App 扫描下方【新二维码】完成核验",
                            )
                        _js_click_first_any_frame(page, _VERIFY_DONE_BUTTONS)
                elif verify_btn_clicked:
                    _js_click_first_any_frame(page, _VERIFY_DONE_BUTTONS)

                # 7C. 短信二次验证检测（严格限定在「身份验证/安全验证」弹窗或验证 iframe 内，绝不误触底层登录表单）
                if not current_verify_qr_fp:
                    sms_info = _detect_sms_modal_any_frame(page)
                    if not sms_info and not verify_btn_clicked and (in_post_confirm or verify_hint_hit):
                        clicked_sms = _click_sms_trigger_in_verify_modal(page)
                        if clicked_sms:
                            logger.info("[%s] 在身份验证弹窗内自动点开「%s」", aid, clicked_sms)
                            page.wait_for_timeout(1800)
                            snap_sms = _collect_diagnostic_snapshot(page)
                            logger.info(
                                "[%s] 点开「%s」后页面快照: frames=%s text=%s",
                                aid,
                                clicked_sms,
                                ",".join(snap_sms["frames"][:5]) or "-",
                                snap_sms["text"] or "-",
                            )
                            sms_info = _detect_sms_modal_any_frame(page)
                    if sms_info:
                        auto_sent = bool(sms_info.get("auto_sent"))
                        if auto_sent:
                            sms_sent = True
                        hint = sms_info.get("hint") or "抖音要求进行手机短信二次校验"
                        if not sms_mode:
                            sms_mode = True
                            deadline = min(hard_max_deadline, max(deadline, time.time() + 180))
                            logger.info(
                                "[%s] 检测到抖音短信二次验证输入界面：hint=%s auto_sent=%s",
                                aid,
                                hint,
                                auto_sent,
                            )
                            _set(
                                aid,
                                sid,
                                status="need_sms",
                                stage="sms",
                                sms_hint=hint,
                                sms_sent=sms_sent,
                                qrcode="",
                                message=(
                                    f"⚠️ 抖音已要求短信二次验证（{hint}），验证码可能已自动发送，请查收手机短信并输入验证码；若未收到可点「重新发送」"
                                    if auto_sent
                                    else f"⚠️ 抖音要求短信二次验证（{hint}）。请点击下方「发送短信验证码」并输入您手机收到的验证码"
                                ),
                            )

                # 7D. 检测抖音明确的硬拦截/地区不支持/异常失败提示
                if in_post_confirm and (now - (net_state["confirmed_at"] or now) >= 4.0):
                    hard_err = _detect_hard_error_any_frame(page)
                    if hard_err:
                        logger.warning("[%s] 扫码确认后命中抖音风控错误提示：%s", aid, hard_err)
                        _set(
                            aid,
                            sid,
                            status="failed",
                            stage="failed",
                            message=f"抖音拦截了本次登录：{hard_err}（服务器当前位于台湾机房，建议管理员配置中国大陆出口代理后再试）",
                            error=hard_err,
                            qrcode="",
                        )
                        return

                # 7E. 若确认超过 25 秒既无 Cookie、也无二次验证码/短信框/身份验证弹窗，但接口已报明确拒绝 error_code
                if (
                    net_state["confirmed_at"]
                    and (now - net_state["confirmed_at"] >= 25.0)
                    and net_state["last_err_code"] not in (0, 2046)
                    and not current_verify_qr_fp
                    and not sms_mode
                    and not verify_hint_hit
                ):
                    err_desc = net_state["last_err_desc"] or f"错误码 {net_state['last_err_code']}"
                    logger.warning("[%s] 手机已确认但抖音拒绝完成登录：code=%s desc=%s", aid, net_state["last_err_code"], err_desc)
                    _set(
                        aid,
                        sid,
                        status="failed",
                        stage="failed",
                        message=f"手机已确认，但抖音服务端拒绝了本次登录（{err_desc}）。这通常由海外/云机房 IP 风控引起，请联系管理员在后台配置国内出口代理。",
                        error=f"douyin_err_{net_state['last_err_code']}",
                        qrcode="",
                    )
                    return

            # 可中断等待：分成 5 段 × 250ms，一旦收到前端发码/提交指令或取消信号立即唤醒，消除 1.5s 操控延迟
            for _ in range(5):
                if _is_stopped(aid, stop_flag) or not cmd_q.empty():
                    break
                page.wait_for_timeout(250)

        # 超时前再记一条清晰原因，区分「手机号验证码」「从未扫码」与「已确认但未下发 Cookie」
        if mode == "phone_sms":
            timeout_msg = "短信验证码登录超时，请重新获取验证码"
        elif net_state["confirmed_at"]:
            timeout_msg = "手机已点确认，但抖音在 5 分钟内未下发网页登录态（极可能受台湾机房 IP 异地风控拦截）。请重试或联系管理员配置国内出口代理。"
        else:
            timeout_msg = "扫码超时，请重新发起扫码"
        _set(aid, sid, status="expired", stage="expired", message=timeout_msg, qrcode="")
        logger.info("[%s] 授权会话超时结束 (mode=%s, confirmed=%s)", aid, mode, bool(net_state["confirmed_at"]))

    except CancelledError:
        _set(aid, sid, status="cancelled", stage="cancelled", message="已取消", qrcode="")
    except Exception as e:
        msg = str(e)[:220]
        _set(aid, sid, status="failed", stage="failed", message=msg or "扫码会话异常", error=msg, qrcode="")
        logger.warning("[%s] 扫码会话异常：%s", aid, msg)
    finally:
        if browser:
            try:
                browser.close()
            except Exception:
                pass
        if pw:
            try:
                pw.stop()
            except Exception:
                pass
        if xvfb_proc:
            try:
                xvfb_proc.terminate()
            except Exception:
                pass
        _release_slot_once(aid)
        with _guard:
            cur = _sessions.get(aid)
            if cur and cur.get("sid") == sid:
                _stop_flags.pop(aid, None)
                _cmd_queues.pop(aid, None)

        def _gc_session() -> None:
            with _guard:
                cur2 = _sessions.get(aid)
                if cur2 and cur2.get("sid") == sid:
                    _sessions.pop(aid, None)

        threading.Timer(120, _gc_session).start()


class CancelledError(Exception):
    pass


def _any_frame_has_text(page, texts: tuple[str, ...]) -> str:
    for frame in _all_frames(page):
        for t in texts:
            try:
                loc = frame.get_by_text(t, exact=False)
                if loc.count() and loc.first.is_visible():
                    return t
            except Exception:
                continue
    return ""


def _js_click_first_any_frame(page, texts: list[str]) -> str:
    """在主文档及所有 iframe 中点击首个可见匹配元素，返回命中的按钮文案。"""
    for frame in _all_frames(page):
        for t in texts:
            try:
                loc = frame.get_by_text(t, exact=False)
                cnt = min(loc.count(), 4)
                for idx in range(cnt):
                    el = loc.nth(idx)
                    if el.is_visible():
                        el.evaluate("el => el.click()")
                        return t
            except Exception:
                continue
    return ""


_VERIFY_QR_JS = """
() => {
    const out = [];
    const pickImg = (el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width < 100 || rect.width > 420 || Math.abs(rect.width - rect.height) > 20) return null;
        if (rect.bottom < 0 || rect.right < 0) return null;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) < 0.1) return null;
        // 严防把已扫码界面显示的用户高分辨率头像(如 1080x1080)误认为二维码
        const nw = el.naturalWidth || 0;
        const nh = el.naturalHeight || 0;
        if (nw > 600 || nh > 600) return null;
        const src = el.src || '';
        const lowSrc = src.toLowerCase();
        if (lowSrc.includes('avatar') || lowSrc.includes('tos-cn-avt') || lowSrc.includes('aweme-avatar')) return null;
        const inInitial = !!el.closest('#animate_qrcode_container');
        if (src.includes('base64,')) return { data: src, inInitial };
        try {
            const c = document.createElement('canvas');
            c.width = nw || Math.round(rect.width);
            c.height = nh || Math.round(rect.height);
            c.getContext('2d').drawImage(el, 0, 0, c.width, c.height);
            return { data: c.toDataURL('image/png'), inInitial };
        } catch (e) {
            if (src.startsWith('http')) return { data: src, inInitial };
            return null;
        }
    };
    const imgs = document.querySelectorAll('img');
    for (let i = imgs.length - 1; i >= 0; i--) {
        const r = pickImg(imgs[i]);
        if (r) out.push(r);
    }
    const canvases = document.querySelectorAll('canvas');
    for (let j = canvases.length - 1; j >= 0; j--) {
        const c = canvases[j];
        const rect = c.getBoundingClientRect();
        if (rect.width >= 100 && rect.width <= 420 && Math.abs(rect.width - rect.height) <= 20) {
            const style = window.getComputedStyle(c);
            if (style.display === 'none' || style.visibility === 'hidden') continue;
            try {
                out.push({ data: c.toDataURL('image/png'), inInitial: !!c.closest('#animate_qrcode_container') });
            } catch (e) {}
        }
    }
    return out;
}
"""


def _extract_verify_qr_any_frame(page, exclude_initial_fp: str = "") -> str | None:
    """跨所有 frame 提取二次验证二维码：必须通过 zxingcpp 真条码校验且排除初始登录码。"""
    frames = _all_frames(page)
    ordered = [f for f in frames if f != page.main_frame] + [f for f in frames if f == page.main_frame]
    for frame in ordered:
        try:
            candidates = frame.evaluate(_VERIFY_QR_JS)
        except Exception:
            continue
        if not isinstance(candidates, list):
            continue
        candidates.sort(key=lambda item: bool(item.get("inInitial")))
        for item in candidates:
            raw = str(item.get("data") or "")
            if not raw:
                continue
            if raw.startswith("http"):
                try:
                    resp = requests.get(raw, timeout=6)
                    if resp.ok and 200 < len(resp.content) < 400_000:
                        raw = "data:image/png;base64," + base64.b64encode(resp.content).decode()
                    else:
                        continue
                except Exception:
                    continue
            if not raw.startswith("data:image"):
                continue
            enhanced, deep_link, valid, has_barcode = _enhance_qr_image(raw)
            if not valid or not has_barcode:
                continue
            fp = _qr_fingerprint(enhanced, deep_link)
            if exclude_initial_fp and fp == exclude_initial_fp:
                continue
            return raw
    return None


_MARK_VERIFY_MODAL_JS = """
() => {
    document.querySelectorAll('[data-jw-verify-modal]').forEach(el => el.removeAttribute('data-jw-verify-modal'));
    const loginPanel = document.querySelector('#douyin_login_comp_flat_panel');
    const modalHints = ['身份验证', '安全验证', '账号保护', '为保障账号安全', '接收短信验证码', '接收短信验证', '输入短信验证码', '验证手机号', '短信验证码'];
    const isInsideLogin = (el) => !!(loginPanel && (el === loginPanel || loginPanel.contains(el)));
    const isVisible = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 160 || r.height < 100) return false;
        const st = window.getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity || 1) >= 0.1;
    };

    const cands = Array.from(document.querySelectorAll(
        '[role="dialog"], [class*="modal"], [class*="dialog"], [class*="verify"], [class*="ucenter"], [class*="popup"], [class*="account-verify"], [class*="second"]'
    )).filter(el => {
        if (isInsideLogin(el) || !isVisible(el)) return false;
        if (loginPanel && el.contains(loginPanel)) return false;
        const txt = (el.innerText || '');
        return modalHints.some(h => txt.includes(h));
    });

    let picked = null;
    if (cands.length) {
        cands.sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            return (ra.width * ra.height) - (rb.width * rb.height);
        });
        picked = cands.find(el => (el.innerText || '').trim().length >= 16) || cands[0];
    }

    if (!picked) {
        const all = Array.from(document.querySelectorAll('div, section, article'));
        for (let i = all.length - 1; i >= 0; i--) {
            const el = all[i];
            if (isInsideLogin(el) || (loginPanel && el.contains(loginPanel)) || !isVisible(el)) continue;
            const txt = (el.innerText || '').trim();
            if (txt.length >= 16 && txt.length <= 600 && modalHints.some(h => txt.includes(h))) {
                picked = el;
                break;
            }
        }
    }

    if (!picked) return null;
    picked.setAttribute('data-jw-verify-modal', '1');
    const txt = (picked.innerText || '').trim();
    const visibleInputs = Array.from(picked.querySelectorAll('input')).filter(inp => {
        const type = (inp.type || 'text').toLowerCase();
        if (!['text', 'tel', 'number', 'password', ''].includes(type)) return false;
        const r = inp.getBoundingClientRect();
        if (r.width < 32 || r.height < 16) return false;
        const st = window.getComputedStyle(inp);
        return st.display !== 'none' && st.visibility !== 'hidden';
    });
    const phoneMatch = txt.match(/1\\d{2}\\*{2,8}\\d{2,4}/);
    const hasCountdown = /已发送|\\d+\\s*[sS秒]/.test(txt);
    const hasSendBtn = /获取验证码|发送验证码|重新发送|重新获取|获取短信验证码/.test(txt);
    const lines = txt.split(/\\n+/).map(s => s.trim()).filter(Boolean);
    const summaryLine = lines.find(l => l.includes('发送') || l.includes('验证码') || l.includes('手机')) || lines[0] || '请完成短信二次验证';
    return {
        hasInput: visibleInputs.length > 0,
        hasSendBtn,
        inputCount: visibleInputs.length,
        autoSent: hasCountdown,
        hint: phoneMatch ? `${summaryLine.slice(0, 40)}（${phoneMatch[0]}）` : summaryLine.slice(0, 60),
        text: txt.slice(0, 260),
    };
}
"""

_IFRAME_SMS_INFO_JS = """
(hints) => {
    const txt = ((document.body && document.body.innerText) || '').trim();
    if (!txt || txt.startsWith('!function') || txt.startsWith('function(')) return null;
    const matched = hints.some(h => txt.includes(h)) || txt.includes('身份验证') || txt.includes('安全验证');
    if (!matched) return null;
    const visibleInputs = Array.from(document.querySelectorAll('input')).filter(inp => {
        const type = (inp.type || 'text').toLowerCase();
        if (!['text', 'tel', 'number', 'password', ''].includes(type)) return false;
        const r = inp.getBoundingClientRect();
        if (r.width < 32 || r.height < 16) return false;
        const st = window.getComputedStyle(inp);
        return st.display !== 'none' && st.visibility !== 'hidden';
    });
    const phoneMatch = txt.match(/1\\d{2}\\*{2,8}\\d{2,4}/);
    const hasCountdown = /已发送|\\d+\\s*[sS秒]/.test(txt);
    const hasSendBtn = /获取验证码|发送验证码|重新发送|重新获取|获取短信验证码/.test(txt);
    const lines = txt.split(/\\n+/).map(s => s.trim()).filter(Boolean);
    const summaryLine = lines.find(l => l.includes('发送') || l.includes('验证码') || l.includes('手机')) || lines[0] || '请完成短信二次验证';
    return {
        hasInput: visibleInputs.length > 0,
        hasSendBtn,
        inputCount: visibleInputs.length,
        autoSent: hasCountdown,
        hint: phoneMatch ? `${summaryLine.slice(0, 40)}（${phoneMatch[0]}）` : summaryLine.slice(0, 60),
        text: txt.slice(0, 260),
    };
}
"""


def _locate_verify_modal_scope(page):
    """定位真正的抖音「身份验证」前景弹窗或验证 iframe，严格隔离底层 #douyin_login_comp_flat_panel。

    返回 (frame, scope_locator, info_dict) 或 (None, None, None)。
    """
    frames = _all_frames(page)
    # 1. 先检查非主文档的验证 iframe（如 verifycenter 独立弹窗）
    for frame in frames:
        if frame == page.main_frame:
            continue
        try:
            info = frame.evaluate(_IFRAME_SMS_INFO_JS, list(_SMS_VERIFY_HINTS))
            if isinstance(info, dict):
                return frame, frame, info
        except Exception:
            continue
    # 2. 再检查主文档中的独立前景弹窗（绝不匹配底层登录面板）
    try:
        info = page.main_frame.evaluate(_MARK_VERIFY_MODAL_JS)
        if isinstance(info, dict):
            modal_loc = page.main_frame.locator('[data-jw-verify-modal="1"]').first
            if modal_loc.count():
                return page.main_frame, modal_loc, info
    except Exception:
        pass
    return None, None, None


def _detect_sms_modal_any_frame(page) -> dict | None:
    """仅当身份验证弹窗/验证 iframe 内真正进入了短信验证码界面（有输入框或发送按钮）时才返回命中。"""
    _frame, _scope, info = _locate_verify_modal_scope(page)
    if not isinstance(info, dict):
        return None
    if not info.get("hasInput") and not info.get("hasSendBtn"):
        return None
    return {
        "hint": _sanitize_text(info.get("hint") or "请完成短信二次验证", 80),
        "auto_sent": bool(info.get("autoSent")),
    }


def _click_in_scope(scope, texts: list[str]) -> str:
    for t in texts:
        try:
            loc = scope.get_by_text(t, exact=False)
            cnt = min(loc.count(), 4)
            for idx in range(cnt):
                el = loc.nth(idx)
                if el.is_visible():
                    try:
                        el.click(timeout=2500)
                    except Exception:
                        el.evaluate("el => el.click()")
                    return t
        except Exception:
            continue
    return ""


def _click_sms_trigger_in_verify_modal(page) -> str:
    """仅在身份验证弹窗内点击「接收短信验证码」进入真正的短信验证页。"""
    _frame, scope, info = _locate_verify_modal_scope(page)
    if scope is None:
        return ""
    if isinstance(info, dict) and (info.get("hasInput") or info.get("hasSendBtn")):
        return ""
    return _click_in_scope(scope, _SMS_TRIGGER_BUTTONS)


def _click_sms_send_in_verify_modal(page) -> tuple[bool, str]:
    """严格在身份验证弹窗内触发发送验证码：若仍停留在方式选择页，先点「接收短信验证码」再点弹窗内的「获取验证码」。"""
    _frame, scope, info = _locate_verify_modal_scope(page)
    if scope is None:
        return False, "no_verify_modal"
    if isinstance(info, dict) and not info.get("hasInput") and not info.get("hasSendBtn"):
        opened = _click_in_scope(scope, _SMS_TRIGGER_BUTTONS)
        if opened:
            page.wait_for_timeout(1200)
            _frame, scope, info = _locate_verify_modal_scope(page)
            if scope is None:
                return True, opened
    hit = _click_in_scope(scope, _SMS_SEND_BUTTONS)
    if hit:
        return True, hit
    if isinstance(info, dict) and info.get("autoSent"):
        return True, "already_sent"
    return False, "no_send_button_in_modal"


def _click_exact_button_in_scope(scope, texts: list[str]) -> str:
    """严格精确匹配按钮文案（防止 '验证' 误点到标题 '接收短信验证码' 或文案 '无法验证通过'）。"""
    # 第 1 优先级：真正的 button / [role=button] 且精确文本匹配
    for t in texts:
        try:
            btn = scope.get_by_role("button", name=t, exact=True)
            cnt = min(btn.count(), 4)
            for idx in range(cnt):
                el = btn.nth(idx)
                if el.is_visible():
                    try:
                        el.click(timeout=2500)
                    except Exception:
                        el.evaluate("el => el.click()")
                    return f"role_btn:{t}"
        except Exception:
            continue
    # 第 2 优先级：任意可见元素但文本严格等于按钮文案（exact=True）
    for t in texts:
        try:
            loc = scope.get_by_text(t, exact=True)
            cnt = min(loc.count(), 4)
            for idx in range(cnt):
                el = loc.nth(idx)
                if el.is_visible():
                    tag = ""
                    try:
                        tag = str(el.evaluate("el => (el.tagName || '').toLowerCase()"))
                    except Exception:
                        pass
                    try:
                        el.click(timeout=2500)
                    except Exception:
                        el.evaluate("el => el.click()")
                    return f"{tag or 'el'}:{t}"
        except Exception:
            continue
    return ""


def _fill_and_submit_sms_in_verify_modal(page, code: str) -> tuple[bool, str]:
    """严格在身份验证弹窗/验证 iframe 内填写 4~8 位短信验证码并精确点击提交按钮。"""
    _frame, scope, info = _locate_verify_modal_scope(page)
    if scope is None:
        return False, "no_verify_modal"
    try:
        inp_loc = scope.locator(
            'input[placeholder*="验证码"], input[name*="code"], input[autocomplete="one-time-code"], input[type="tel"], input[type="number"], input[type="text"]'
        )
        cnt = min(inp_loc.count(), 8)
        visible_inputs = []
        for i in range(cnt):
            cand = inp_loc.nth(i)
            if cand.is_visible():
                ph = (cand.get_attribute("placeholder") or "").lower()
                if "手机" in ph and "验证" not in ph:
                    continue
                visible_inputs.append(cand)
        if not visible_inputs:
            return False, "no_visible_input_in_modal"

        # 兼容两种常见验证码输入框：单框（6位一体）或分段 4/6 格输入框；用逐字输入确保 React 受控组件触发校验并激活「验证」按钮
        if len(visible_inputs) >= 4 and len(visible_inputs) == len(code):
            for ch, box in zip(code, visible_inputs):
                box.click(timeout=1500)
                box.fill("", timeout=1500)
                box.type(ch, delay=40, timeout=1500)
            target = visible_inputs[-1]
            mode = f"split_{len(visible_inputs)}"
        else:
            target = visible_inputs[0]
            target.click(timeout=2000)
            target.fill("", timeout=2000)
            target.type(code, delay=50, timeout=3000)
            mode = "single_input"

        page.wait_for_timeout(500)
        clicked_btn = _click_exact_button_in_scope(scope, _SMS_SUBMIT_BUTTONS)
        if clicked_btn:
            return True, f"{mode}+{clicked_btn}"
        target.press("Enter")
        return True, f"{mode}+Enter"
    except Exception as e:
        return False, str(e)[:80]


def _setup_phone_sms_login(page, phone: str) -> tuple[bool, str]:
    """在抖音登录面板切换到「验证码登录」，填写手机号并点击「获取验证码」。"""
    panel = page.locator("#douyin_login_comp_flat_panel").first
    scope = panel if panel.count() else page
    try:
        tab = scope.get_by_text("验证码登录", exact=True).first
        if tab.count() and tab.is_visible():
            try:
                tab.click(timeout=3000)
            except Exception:
                tab.evaluate("el => el.click()")
            page.wait_for_timeout(700)
    except Exception:
        pass

    phone_inp = scope.locator('input[placeholder*="手机号"]').first
    if not phone_inp.count() or not phone_inp.is_visible():
        return False, "未在抖音登录面板找到手机号输入框"

    try:
        phone_inp.click(timeout=2500)
        phone_inp.fill("", timeout=2000)
        phone_inp.type(phone, delay=45, timeout=5000)
        page.wait_for_timeout(350)
    except Exception as e:
        return False, f"填写手机号失败: {str(e)[:60]}"

    # 若存在未勾选的协议复选框则一并勾选
    try:
        cb = scope.locator('input[type="checkbox"]').first
        if cb.count() and cb.is_visible() and not cb.is_checked():
            cb.check(timeout=1500)
    except Exception:
        pass

    ok_send, send_detail = _click_phone_sms_send(page)
    if not ok_send:
        return False, f"未能触发获取验证码按钮 ({send_detail})"
    return True, f"tab+phone+{send_detail}"


def _click_phone_sms_send(page) -> tuple[bool, str]:
    """在抖音主登录面板内点击「获取验证码 / 重新发送」。"""
    panel = page.locator("#douyin_login_comp_flat_panel").first
    scope = panel if panel.count() else page
    for label in ("获取验证码", "重新发送", "重新获取", "发送验证码"):
        try:
            loc = scope.get_by_text(label, exact=True)
            cnt = min(loc.count(), 4)
            for idx in range(cnt):
                el = loc.nth(idx)
                if el.is_visible():
                    try:
                        el.click(timeout=2500)
                    except Exception:
                        el.evaluate("el => el.click()")
                    return True, label
        except Exception:
            continue
    return False, "no_send_btn"


def _fill_and_submit_phone_sms(page, code: str) -> tuple[bool, str]:
    """在抖音主登录面板内填写短信验证码并点击「登录」按钮。"""
    panel = page.locator("#douyin_login_comp_flat_panel").first
    scope = panel if panel.count() else page
    code_inp = scope.locator('input[placeholder*="验证码"]').first
    if not code_inp.count() or not code_inp.is_visible():
        return False, "no_code_input"
    try:
        code_inp.click(timeout=2000)
        code_inp.fill("", timeout=2000)
        code_inp.type(code, delay=45, timeout=3500)
        page.wait_for_timeout(450)
    except Exception as e:
        return False, f"type_code_err:{str(e)[:40]}"

    clicked = _click_exact_button_in_scope(scope, ["登录", "登录/注册", "确认登录"])
    if clicked:
        return True, f"panel_code+{clicked}"
    try:
        code_inp.press("Enter")
        return True, "panel_code+Enter"
    except Exception as e:
        return False, f"submit_err:{str(e)[:40]}"


def _read_login_panel_error(page) -> str:
    """读取抖音登录面板内明显的红色错误提示（如验证码错误、发送次数达上限、手机号无效）。"""
    try:
        txt = page.evaluate(
            """() => {
                const panel = document.querySelector('#douyin_login_comp_flat_panel');
                if (!panel) return '';
                const patterns = ['验证码错误', '验证码已过期', '验证码无效', '手机号格式', '请输入正确的手机', '次数过多', '次数已达上限', '操作过于频繁', '操作频繁', '发送失败', '环境存在风险', '网络异常', '请稍后再试'];
                const els = Array.from(panel.querySelectorAll('div, span, p'));
                for (const el of els) {
                    if (el.children.length > 0) continue;
                    const t = (el.innerText || '').trim();
                    if (!t || t.length > 80) continue;
                    const st = window.getComputedStyle(el);
                    if (st.display === 'none' || st.visibility === 'hidden') continue;
                    if (patterns.some(p => t.includes(p))) return t;
                }
                return '';
            }"""
        )
        return _sanitize_text(str(txt or ""), 90)
    except Exception:
        return ""


def _detect_hard_error_any_frame(page) -> str:
    for frame in _all_frames(page):
        for hint in _HARD_ERROR_HINTS:
            try:
                loc = frame.get_by_text(hint, exact=False)
                if loc.count() and loc.first.is_visible():
                    return hint
            except Exception:
                continue
    return ""


def _collect_diagnostic_snapshot(page) -> dict:
    url = _safe_url_path(page.url)
    frame_paths = []
    texts = []
    for f in _all_frames(page):
        fp = _safe_url_path(f.url)
        if fp:
            frame_paths.append(fp)
        try:
            t = f.evaluate(
                """() => {
                    const clean = (s) => (s || '')
                        .replace(/word(\\s+word)+/g, '')
                        .replace(/mmMwWLliI0fiflO&1/g, '')
                        .replace(/开启读屏标签|读屏标签已关闭/g, '')
                        .replace(/\\s+/g, ' ')
                        .trim();
                    const modals = Array.from(document.querySelectorAll(
                        '[role="dialog"], [class*="modal"], [class*="dialog"], [class*="verify"], [class*="captcha"], [class*="popup"]'
                    ))
                        .filter(el => {
                            const r = el.getBoundingClientRect();
                            if (r.width < 120 || r.height < 80) return false;
                            const st = window.getComputedStyle(el);
                            return st.display !== 'none' && st.visibility !== 'hidden';
                        })
                        .map(el => clean(el.innerText))
                        .filter(Boolean);
                    const body = clean((document.body && document.body.innerText) || '');
                    if (body.startsWith('!function') || body.startsWith('function(')) return '';
                    const tail = body.length > 260 ? body.slice(-260) : body;
                    const modalText = modals.length ? '[MODAL:' + modals[modals.length - 1].slice(0, 180) + '] ' : '';
                    return (modalText + tail).slice(0, 320);
                }"""
            )
            cleaned = _sanitize_text(t, 240)
            if cleaned:
                texts.append(cleaned)
        except Exception:
            continue
    return {
        "url": url,
        "frames": frame_paths,
        "text": " | ".join(texts)[:360],
    }


def _wait_and_extract_qrcode(page, timeout_ms: int = 45000) -> str | None:
    """等待二维码出现并提取为 data URL；失败时整页截图兜底。"""
    deadline = time.time() + timeout_ms / 1000
    src = ""
    while time.time() < deadline:
        for sel in _QR_SELECTORS:
            try:
                loc = page.locator(sel)
                if loc.count():
                    first = loc.first
                    if first.is_visible():
                        candidate = first.get_attribute("src") or ""
                        if len(candidate) > 50:
                            src = candidate
                            break
            except Exception:
                continue
        if src:
            break
        for frame in page.frames:
            if frame == page.main_frame:
                continue
            for sel in _QR_SELECTORS:
                try:
                    loc = frame.locator(sel)
                    if loc.count() and loc.first.is_visible():
                        candidate = loc.first.get_attribute("src") or ""
                        if len(candidate) > 50:
                            src = candidate
                            break
                except Exception:
                    continue
            if src:
                break
        if src:
            break
        page.wait_for_timeout(400)

    if src.startswith("data:image"):
        return src
    if src.startswith("http"):
        try:
            resp = requests.get(src, timeout=8)
            b64 = base64.b64encode(resp.content).decode()
            return f"data:image/png;base64,{b64}"
        except Exception:
            pass
    if src:
        return f"data:image/png;base64,{src}"
    for _attempt in range(2):
        try:
            shot = page.screenshot(timeout=8000)
            return "data:image/png;base64," + base64.b64encode(shot).decode()
        except Exception:
            try:
                page.wait_for_timeout(1500)
            except Exception:
                break
    return None


def _slider_captcha_present(page) -> bool:
    """跨所有 frame 检测真正可见的图形/滑块风控（排除 0x0 隐藏预载 iframe 及短信/二次扫码核验弹窗）。"""
    for frame in _all_frames(page):
        try:
            for sel in (
                "#captcha_container",
                "#captcha-verify-image",
                "[class*='captcha_verify']",
                "iframe[src*='captcha']",
                "iframe[src*='secsdk']",
            ):
                loc = frame.locator(sel)
                if loc.count():
                    el = loc.first
                    if el.is_visible():
                        box = el.bounding_box()
                        if box and box.get("width", 0) > 120 and box.get("height", 0) > 120:
                            return True
            for t in _SLIDER_TEXTS:
                loc = frame.get_by_text(t, exact=False)
                if loc.count() and loc.first.is_visible():
                    return True
        except Exception:
            continue
    return False


def _qr_expired(page) -> bool:
    """检测二维码是否已过期（出现过期提示文本）。"""
    for text in _QR_EXPIRED_TEXTS:
        try:
            loc = page.get_by_text(text, exact=False)
            if loc.count():
                for i in range(min(loc.count(), 3)):
                    if loc.nth(i).is_visible():
                        return True
        except Exception:
            continue
    return False


def _click_qr_refresh(page) -> None:
    """点击二维码区域的刷新按钮重新出码。"""
    candidates = [
        "#animate_qrcode_container",
        'div[class*="qrcode"]',
        'div[class*="refresh"]',
    ]
    for sel in candidates:
        try:
            loc = page.locator(sel)
            if loc.count() and loc.first.is_visible():
                loc.first.click(timeout=3000)
                return
        except Exception:
            continue
    try:
        page.reload(wait_until="domcontentloaded")
        page.wait_for_timeout(3000)
    except Exception:
        pass


def _save_state(context, account_id: str) -> None:
    """导出 storage_state 并使用 AES-256-GCM 加密写入该账号凭证文件（绝不明文落盘）。"""
    state = context.storage_state()
    raw = _ensure_origins(state)
    path: Path = account_state_path(account_id)
    save_encrypted_state(path, raw)


def _ensure_origins(state) -> dict:
    if isinstance(state, dict):
        state.setdefault("cookies", [])
        state.setdefault("origins", [])
        return state
    return {"cookies": [], "origins": []}
