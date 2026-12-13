#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
主节点海外节点 (203.0.113.12) 自动签发与续期 Let's Encrypt IP SSL 证书 (ACME shortlived profile)，
并配置 Nginx :443 Stream 四层 SNI 无损分流：
  - SNI = addons.mozilla.org -> 127.0.0.1:10443 (软件版 Xray VLESS + Reality 零感知无损直通)
  - 默认 / 空 SNI -> 127.0.0.1:8443 (HTTPS 多标签轻量网页版 VPN Scramjet+Wisp & 双端安装包 2.2Gbps 高速直链)
"""
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import ipaddress
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils

DIRECTORY_URL = "https://acme-v02.api.letsencrypt.org/directory"
IP_STR = os.environ.get("WEBVPN_NODE_IP", "203.0.113.12")
WEBROOT_CHALLENGE_DIR = "/var/www/acme/.well-known/acme-challenge"
DOWNLOADS_DIR = "/var/www/campus-vpn-downloads"
SSL_DIR = "/etc/ssl/jw-webvpn"
NGINX_MAIN_CONF = "/etc/nginx/nginx.conf"
NGINX_STREAM_CONF = "/etc/nginx/stream-jw-webvpn.conf"
NGINX_SITE_AVAILABLE = "/etc/nginx/sites-available/jw-webvpn.conf"
NGINX_SITE_ENABLED = "/etc/nginx/sites-enabled/jw-webvpn.conf"
RENEW_THRESHOLD = timedelta(hours=48)

STREAM_CONF_READY = """# Campus VPN :443 四层 TCP SNI 无损分流（VLESS+Reality 与 HTTPS WebVPN 共存）
stream {
    map $ssl_preread_server_name $jw_443_backend {
        addons.mozilla.org 127.0.0.1:10443;
        www.mozilla.org    127.0.0.1:11443;
        default            127.0.0.1:8443;
    }

    server {
        listen 443 reuseport;
        listen [::]:443 reuseport;
        ssl_preread on;
        proxy_pass $jw_443_backend;
        proxy_connect_timeout 10s;
        proxy_timeout 3600s;
    }
}
"""

STREAM_CONF_BOOTSTRAP = """# 首次证书签发期间保持 :443 全量直通 Xray 10443，确保软件版 0 秒中断
stream {
    server {
        listen 443 reuseport;
        listen [::]:443 reuseport;
        proxy_pass 127.0.0.1:10443;
        proxy_connect_timeout 10s;
        proxy_timeout 3600s;
    }
}
"""

HTTP_BOOTSTRAP_SITE = f"""server {{
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name {IP_STR} _;
    server_tokens off;

    location ^~ /.well-known/acme-challenge/ {{
        default_type "text/plain";
        root /var/www/acme;
    }}

    location / {{
        return 200 "JW WebVPN ACME Ready\\n";
    }}
}}
"""

HTTPS_PRODUCTION_SITE = f"""map $http_upgrade $connection_upgrade {{
    default upgrade;
    ''      close;
}}

upstream jw_webvpn_upstream {{
    server 127.0.0.1:3080 max_fails=3 fail_timeout=5s;
    keepalive 64;
}}

server {{
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name {IP_STR} _;
    server_tokens off;

    location ^~ /.well-known/acme-challenge/ {{
        default_type "text/plain";
        root /var/www/acme;
    }}

    location / {{
        return 301 https://{IP_STR}$request_uri;
    }}
}}

server {{
    listen 127.0.0.1:8443 ssl http2;
    server_name {IP_STR} _;

    ssl_certificate     {SSL_DIR}/fullchain.pem;
    ssl_certificate_key {SSL_DIR}/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         HIGH:!aNULL:!MD5;
    ssl_prefer_server_ciphers on;
    ssl_session_cache   shared:WEBVPN_SSL:10m;
    ssl_session_timeout 10m;

    server_tokens off;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "no-referrer" always;
    add_header Content-Security-Policy "frame-ancestors 'self' https://203.0.113.11 https://campus.example.com https://*.campus.example.com;" always;

    gzip on;
    gzip_comp_level 5;
    gzip_min_length 1024;
    gzip_proxied any;
    gzip_vary on;
    gzip_types
        text/plain
        text/css
        text/javascript
        application/javascript
        application/json
        application/wasm
        image/svg+xml;

    # 双端客户端高速下载静态源 (2.2 Gbps 直连 + 断点续传)
    location ^~ /downloads/ {{
        alias {DOWNLOADS_DIR}/;
        sendfile on;
        tcp_nopush on;
        tcp_nodelay on;
        add_header Accept-Ranges "bytes" always;
        add_header Access-Control-Allow-Origin "*" always;
        add_header Content-Disposition "attachment";
        add_header X-Content-Type-Options "nosniff" always;
        access_log off;
    }}

    # Wisp WebSocket 多路复用代理隧道
    location ^~ /wisp/ {{
        proxy_pass http://jw_webvpn_upstream;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_cache off;
        proxy_connect_timeout 15s;
        proxy_send_timeout 3600s;
        proxy_read_timeout 3600s;
    }}

    # Scramjet 多标签前端与状态接口
    location / {{
        proxy_pass http://jw_webvpn_upstream;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_connect_timeout 15s;
        proxy_send_timeout 120s;
        proxy_read_timeout 120s;
    }}
}}
"""


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def load_or_create_ec_key(path: str) -> ec.EllipticCurvePrivateKey:
    if os.path.exists(path):
        with open(path, "rb") as f:
            return serialization.load_pem_private_key(f.read(), password=None)
    key = ec.generate_private_key(ec.SECP256R1())
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(
            key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.TraditionalOpenSSL,
                encryption_algorithm=serialization.NoEncryption(),
            )
        )
    os.chmod(path, 0o600)
    return key


def get_jwk_and_thumbprint(key: ec.EllipticCurvePrivateKey):
    nums = key.public_key().public_numbers()
    jwk = {
        "crv": "P-256",
        "kty": "EC",
        "x": b64url(nums.x.to_bytes(32, "big")),
        "y": b64url(nums.y.to_bytes(32, "big")),
    }
    canon = json.dumps(jwk, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return jwk, b64url(hashlib.sha256(canon).digest())


def sign_es256(key: ec.EllipticCurvePrivateKey, signing_input: bytes) -> bytes:
    der_sig = key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
    r, s = utils.decode_dss_signature(der_sig)
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def ensure_stream_included_in_nginx_main():
    if not os.path.exists(NGINX_MAIN_CONF):
        return
    with open(NGINX_MAIN_CONF, "r", encoding="utf-8") as f:
        txt = f.read()
    inc_line = f"include {NGINX_STREAM_CONF};"
    if inc_line not in txt:
        with open(NGINX_MAIN_CONF, "a", encoding="utf-8") as f:
            f.write(f"\n{inc_line}\n")


def apply_nginx_configs(stream_text: str, site_text: str):
    with open(NGINX_STREAM_CONF, "w", encoding="utf-8") as f:
        f.write(stream_text)
    ensure_stream_included_in_nginx_main()

    with open(NGINX_SITE_AVAILABLE, "w", encoding="utf-8") as f:
        f.write(site_text)
    default_enabled = "/etc/nginx/sites-enabled/default"
    if os.path.lexists(default_enabled):
        os.unlink(default_enabled)
    if not os.path.lexists(NGINX_SITE_ENABLED):
        os.symlink(NGINX_SITE_AVAILABLE, NGINX_SITE_ENABLED)

    subprocess.run(["nginx", "-t"], check=True)
    subprocess.run(["systemctl", "enable", "nginx"], check=False)
    subprocess.run(["systemctl", "reload-or-restart", "nginx"], check=True)


def get_cert_remaining_validity(fullchain_path: str):
    if not os.path.exists(fullchain_path):
        return None, None
    try:
        with open(fullchain_path, "rb") as f:
            cert = x509.load_pem_x509_certificate(f.read())
        not_after = getattr(cert, "not_valid_after_utc", None)
        if not_after is None:
            not_after = cert.not_valid_after.replace(tzinfo=timezone.utc)
        return not_after - datetime.now(timezone.utc), not_after
    except Exception:
        return None, None


class AcmeClient:
    def __init__(self, account_key: ec.EllipticCurvePrivateKey):
        self.key = account_key
        self.jwk, self.thumbprint = get_jwk_and_thumbprint(account_key)
        self.nonce = None
        self.kid = None
        with urllib.request.urlopen(DIRECTORY_URL, timeout=15) as resp:
            self.dir = json.loads(resp.read().decode("utf-8"))

    def _get_nonce(self) -> str:
        if self.nonce:
            n, self.nonce = self.nonce, None
            return n
        req = urllib.request.Request(self.dir["newNonce"], method="HEAD")
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.headers["Replay-Nonce"]

    def post(self, url: str, payload, use_jwk: bool = False):
        protected = {"alg": "ES256", "nonce": self._get_nonce(), "url": url}
        if use_jwk:
            protected["jwk"] = self.jwk
        else:
            protected["kid"] = self.kid

        protected_b64 = b64url(json.dumps(protected).encode("utf-8"))
        payload_b64 = "" if payload is None else b64url(json.dumps(payload).encode("utf-8"))
        sig_b64 = b64url(sign_es256(self.key, f"{protected_b64}.{payload_b64}".encode("ascii")))
        body = json.dumps(
            {"protected": protected_b64, "payload": payload_b64, "signature": sig_b64}
        ).encode("utf-8")

        req = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/jose+json", "User-Agent": "JW-WebVPN-ACME/1.0"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                self.nonce = resp.headers.get("Replay-Nonce")
                raw = resp.read()
                ctype = resp.headers.get("Content-Type", "")
                if "json" in ctype:
                    return json.loads(raw.decode("utf-8")), resp.headers
                return raw, resp.headers
        except urllib.error.HTTPError as e:
            self.nonce = e.headers.get("Replay-Nonce")
            err_body = e.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"ACME HTTP {e.code} on {url}: {err_body}")


def main():
    os.makedirs(WEBROOT_CHALLENGE_DIR, exist_ok=True)
    os.makedirs(DOWNLOADS_DIR, exist_ok=True)
    os.makedirs(SSL_DIR, exist_ok=True)

    fullchain_path = os.path.join(SSL_DIR, "fullchain.pem")
    privkey_path = os.path.join(SSL_DIR, "privkey.pem")
    force_renew = "--force" in sys.argv

    if not force_renew and os.path.exists(fullchain_path) and os.path.exists(privkey_path):
        remaining, not_after = get_cert_remaining_validity(fullchain_path)
        if remaining is not None and remaining > RENEW_THRESHOLD:
            apply_nginx_configs(STREAM_CONF_READY, HTTPS_PRODUCTION_SITE)
            print(f"Certificate valid until {not_after.isoformat()}, Nginx configs verified.")
            return

    if not os.path.exists(fullchain_path):
        apply_nginx_configs(STREAM_CONF_BOOTSTRAP, HTTP_BOOTSTRAP_SITE)

    acct_key = load_or_create_ec_key(os.path.join(SSL_DIR, "account.key"))
    client = AcmeClient(acct_key)

    _, headers = client.post(client.dir["newAccount"], {"termsOfServiceAgreed": True}, use_jwk=True)
    client.kid = headers["Location"]

    order, order_headers = client.post(
        client.dir["newOrder"],
        {
            "profile": "shortlived",
            "identifiers": [{"type": "ip", "value": IP_STR}],
        },
    )
    order_url = order_headers["Location"]

    for authz_url in order["authorizations"]:
        authz, _ = client.post(authz_url, None)
        if authz.get("status") == "valid":
            continue
        http_chall = next(c for c in authz["challenges"] if c["type"] == "http-01")
        token = http_chall["token"]
        chall_path = os.path.join(WEBROOT_CHALLENGE_DIR, token)
        with open(chall_path, "w", encoding="utf-8") as f:
            f.write(f"{token}.{client.thumbprint}")
        os.chmod(chall_path, 0o644)
        client.post(http_chall["url"], {})

        for _ in range(25):
            time.sleep(2)
            authz_state, _ = client.post(authz_url, None)
            st = authz_state.get("status")
            if st == "valid":
                break
            if st == "invalid":
                raise RuntimeError(f"Authorization failed: {json.dumps(authz_state)}")
        else:
            raise RuntimeError("Authorization timed out")

    cert_key = load_or_create_ec_key(privkey_path)
    csr = (
        x509.CertificateSigningRequestBuilder()
        .subject_name(x509.Name([]))
        .add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(IP_STR))]),
            critical=False,
        )
        .sign(cert_key, hashes.SHA256())
    )
    client.post(order["finalize"], {"csr": b64url(csr.public_bytes(serialization.Encoding.DER))})

    cert_url = None
    for _ in range(25):
        time.sleep(2)
        ord_state, _ = client.post(order_url, None)
        st = ord_state.get("status")
        if st == "valid":
            cert_url = ord_state["certificate"]
            break
        if st == "invalid":
            raise RuntimeError(f"Order invalid: {json.dumps(ord_state)}")
    if not cert_url:
        raise RuntimeError("Order finalize timed out")

    cert_pem, _ = client.post(cert_url, None)
    if isinstance(cert_pem, dict):
        cert_pem = json.dumps(cert_pem).encode("utf-8")
    with open(fullchain_path, "wb") as f:
        f.write(cert_pem)
    os.chmod(fullchain_path, 0o644)

    apply_nginx_configs(STREAM_CONF_READY, HTTPS_PRODUCTION_SITE)

    cron_file = "/etc/cron.d/jw-webvpn-cert-renew"
    with open(cron_file, "w", encoding="utf-8") as f:
        f.write("25 */12 * * * root /usr/bin/python3 /opt/campus-webvpn/deploy/issue-tw-ip-cert.py >> /var/log/jw-webvpn-cert.log 2>&1\n")
    os.chmod(cron_file, 0o644)
    print("Taiwan WebVPN Let's Encrypt IP SSL & :443 SNI mux enabled!")


if __name__ == "__main__":
    main()
