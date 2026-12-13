"""AES-256-GCM 凭证加密库：确保抖音 Cookie 登录态（state.json）永不明文落盘。

设计要点：
- 密钥来源：环境变量 STREAK_STATE_KEY（建议 64 位 hex，或任意高熵字符串经 SHA-256 派生为 32 字节密钥）；
- 落盘格式：JWENC1:<base64(12 字节随机 nonce + ciphertext + 16 字节 GCM tag)>，权限 0600；
- 运行时仅在内存中解密并注入 Playwright context.add_cookies(...)，不生成任何明文临时文件；
- 解绑/清理账号时直接物理删除目录，绝不归档残留 Cookie。
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

_PREFIX = "JWENC1:"
_CACHED_KEY: bytes | None = None


def _derive_key() -> bytes:
    global _CACHED_KEY
    if _CACHED_KEY is not None:
        return _CACHED_KEY

    raw = (os.environ.get("STREAK_STATE_KEY") or "").strip()
    if not raw:
        # 若未显式配置，回退至同环境变量文件里的 AUTH_TOKEN 做域分离派生，并提醒配置独立密钥
        fallback = (os.environ.get("AUTH_TOKEN") or "").strip()
        if not fallback:
            raise RuntimeError("缺少 STREAK_STATE_KEY 环境变量，拒绝以明文存储抖音登录凭证")
        _CACHED_KEY = hashlib.sha256(f"jw-streak-state-vault:{fallback}".encode("utf-8")).digest()
        return _CACHED_KEY

    # 支持 64 位 hex 直接解码为 32 字节密钥，或任意长字符串经 SHA-256 派生
    if len(raw) == 64:
        try:
            _CACHED_KEY = bytes.fromhex(raw)
            return _CACHED_KEY
        except ValueError:
            pass
    _CACHED_KEY = hashlib.sha256(raw.encode("utf-8")).digest()
    return _CACHED_KEY


def save_encrypted_state(path: Path, state_obj: dict) -> None:
    """将 Playwright storage_state 字典加密后原子写入磁盘（0600）。"""
    key = _derive_key()
    plaintext = json.dumps(state_obj, ensure_ascii=False).encode("utf-8")
    nonce = secrets.token_bytes(12)
    ct = AESGCM(key).encrypt(nonce, plaintext, b"jw-douyin-streak-v1")
    encoded = _PREFIX + base64.b64encode(nonce + ct).decode("ascii")

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(encoded, encoding="utf-8")
    try:
        os.chmod(tmp_path, 0o600)
    except Exception:
        pass
    tmp_path.replace(path)
    try:
        os.chmod(path, 0o600)
    except Exception:
        pass


def load_decrypted_state(path: Path | None) -> dict | None:
    """在内存中读取并解密登录态，失败返回 None。"""
    if path is None or not path.exists():
        return None
    try:
        raw = path.read_text(encoding="utf-8").strip()
    except Exception:
        return None
    if not raw:
        return None

    if raw.startswith(_PREFIX):
        try:
            blob = base64.b64decode(raw[len(_PREFIX):].encode("ascii"))
            if len(blob) < 29:
                return None
            nonce, ct = blob[:12], blob[12:]
            key = _derive_key()
            pt = AESGCM(key).decrypt(nonce, ct, b"jw-douyin-streak-v1")
            data = json.loads(pt.decode("utf-8"))
            return data if isinstance(data, dict) else None
        except Exception:
            return None

    # 兼容历史未加密 JSON：读取后立即原地升级为密文
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            try:
                save_encrypted_state(path, data)
            except Exception:
                pass
            return data
    except Exception:
        return None
    return None


def has_valid_state_file(path: Path | None) -> bool:
    if path is None or not path.exists():
        return False
    try:
        return path.stat().st_size > 40
    except Exception:
        return False
