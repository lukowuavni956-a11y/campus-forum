"""运行状态与日志。运行结果持久化到账号目录 runtime.json，日志同时写文件与内存环形缓冲。"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
from collections import deque
from pathlib import Path

from .config import DATA_DIR, account_dir, DEFAULT_ACCOUNT_ID

LOG_DIR = DATA_DIR / "logs"


def runtime_path(account_id: str | None = None) -> Path:
    return account_dir(account_id) / "runtime.json"


_lock = threading.Lock()
_ring: deque[str] = deque(maxlen=600)


def _default() -> dict:
    return {"session_status": "unknown", "running": False, "last_run": None, "history": []}


def load_runtime(account_id: str | None = None) -> dict:
    rt = _default()
    rp = runtime_path(account_id)
    if rp.exists():
        try:
            data = json.loads(rp.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                rt.update(data)
        except Exception:
            pass
    return rt


def _save(rt: dict, account_id: str | None = None) -> None:
    with _lock:
        d = account_dir(account_id)
        d.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(d, 0o700)
        except Exception:
            pass
        # 清理历史大体积冗余 contacts 数组（全量好友仅保留在 ledger.json），避免每次写状态反复落盘 600KB+
        if "contacts" in rt:
            rt = {k: v for k, v in rt.items() if k != "contacts"}
        rp = runtime_path(account_id)
        tmp = rp.with_suffix(".tmp")
        tmp.write_text(json.dumps(rt, ensure_ascii=False), encoding="utf-8")
        try:
            os.chmod(tmp, 0o600)
        except Exception:
            pass
        tmp.replace(rp)
        try:
            os.chmod(rp, 0o600)
        except Exception:
            pass


def set_running(value: bool, account_id: str | None = None) -> None:
    rt = load_runtime(account_id)
    rt["running"] = bool(value)
    _save(rt, account_id)


def record_run(result: dict, account_id: str | None = None) -> None:
    rt = load_runtime(account_id)
    # 历史摘要仅保存计数与结果状态，不冗余存好友名单，降低文件体积与隐私暴露面
    compact = {
        "at": result.get("at"),
        "dry_run": bool(result.get("dry_run")),
        "ok_count": len(result.get("ok") or []),
        "failed_count": len(result.get("failed") or []),
        "skipped_count": len(result.get("skipped") or []),
        "logged_out": bool(result.get("logged_out")),
        "rate_limited": bool(result.get("rate_limited")),
    }
    rt["last_run"] = compact
    history = rt.get("history", [])
    history.insert(0, compact)
    rt["history"] = history[:20]

    if result.get("logged_out"):
        rt["session_status"] = "expired"
    else:
        rt["session_status"] = "ok"
    _save(rt, account_id)


def record_contacts(data: dict, account_id: str | None = None) -> None:
    rt = load_runtime(account_id)
    rt.pop("contacts", None)
    rt["contacts_count"] = len(data.get("names") or [])
    rt["contacts_at"] = data.get("at")
    rt["contacts_error"] = data.get("error")
    _save(rt, account_id)


def update_runtime(account_id: str | None = None, **fields) -> None:
    rt = load_runtime(account_id)
    rt.update(fields)
    _save(rt, account_id)


def record_harvest(harvest_last: dict | None, account_id: str | None = None) -> None:
    """持久化最近一次 creator 采集摘要，服务重启后不丢（台账数据本身持久化不受影响）。"""
    rt = load_runtime(account_id)
    if harvest_last is None:
        rt.pop("harvest_last", None)
    else:
        rt["harvest_last"] = harvest_last
    _save(rt, account_id)


def load_harvest_last(account_id: str | None = None) -> dict | None:
    """读取持久化的采集摘要；无记录返回 None。"""
    return load_runtime(account_id).get("harvest_last")


_SENSITIVE_LOG_PATTERNS = (
    (re.compile(r"火花样本（前\s*5\s*条[^）]*）：.*"), "火花样本已脱敏隐藏"),
    (re.compile(r"火花样本（前\s*5\s*条[^）]*）:.*"), "火花样本已脱敏隐藏"),
    (re.compile(r"已发送给\s+.*"), "已向目标好友发送续火花消息（昵称与正文已脱敏）"),
    (re.compile(r"发送给\s+.+?\s+失败：.*"), "向目标好友发送失败（昵称已脱敏）"),
    (re.compile(r"((?:https?|socks5h?)://)([^/\s:@]+):([^/\s@]+)@", re.IGNORECASE), r"\1***:***@"),
    (
        re.compile(
            r"((?:sessionid(?:_ss)?|sid_tt|sid_guard|uid_tt(?:_ss)?|auth_token|x-auth-token|x-streak-internal-secret|streak_state_key)\s*[=:]\s*)([^\s,;\"']+)",
            re.IGNORECASE,
        ),
        r"\1***",
    ),
    (re.compile(r"(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)"), r"\1****\2"),
)


def _scrub_log_line(line: str) -> str:
    out = line
    for pat, repl in _SENSITIVE_LOG_PATTERNS:
        out = pat.sub(repl, out)
    return out


class SensitiveLogFilter(logging.Filter):
    """在日志写入磁盘文件、标准输出与内存环形缓冲前统一脱敏敏感字段。"""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
            record.msg = _scrub_log_line(msg)
            record.args = ()
        except Exception:
            pass
        return True


class RingHandler(logging.Handler):
    def emit(self, record: logging.LogRecord) -> None:
        try:
            _ring.append(self.format(record))
        except Exception:
            pass


def setup_logging() -> logging.Logger:
    logger = logging.getLogger("douyin-cloud-streak")
    if logger.handlers:
        return logger
    logger.setLevel(logging.INFO)
    fmt = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s")
    sensitive_filter = SensitiveLogFilter()

    LOG_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(LOG_DIR, 0o700)
    except Exception:
        pass
    log_file = LOG_DIR / "app.log"
    if not log_file.exists():
        log_file.touch(mode=0o600, exist_ok=True)
    try:
        os.chmod(log_file, 0o600)
    except Exception:
        pass

    fh = logging.FileHandler(log_file, encoding="utf-8")
    fh.setFormatter(fmt)
    fh.addFilter(sensitive_filter)
    try:
        os.chmod(log_file, 0o600)
    except Exception:
        pass
    logger.addHandler(fh)

    sh = logging.StreamHandler()
    sh.setFormatter(fmt)
    sh.addFilter(sensitive_filter)
    logger.addHandler(sh)

    rh = RingHandler()
    rh.setFormatter(fmt)
    rh.addFilter(sensitive_filter)
    logger.addHandler(rh)
    return logger


def recent_logs(n: int = 300) -> list[str]:
    return [_scrub_log_line(line) for line in list(_ring)[-n:]]
