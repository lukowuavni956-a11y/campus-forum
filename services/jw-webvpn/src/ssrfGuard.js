'use strict';

const dns = require('dns');
const net = require('net');

function parseIpv4ToUint32(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    acc = ((acc << 8) | n) >>> 0;
  }
  return acc >>> 0;
}

function isForbiddenIpv4Uint32(u32) {
  // 0.0.0.0/8
  if ((u32 & 0xff000000) >>> 0 === 0x00000000) return true;
  // 10.0.0.0/8
  if ((u32 & 0xff000000) >>> 0 === 0x0a000000) return true;
  // 100.64.0.0/10 (Carrier-grade NAT)
  if ((u32 & 0xffc00000) >>> 0 === 0x64400000) return true;
  // 127.0.0.0/8 (Loopback)
  if ((u32 & 0xff000000) >>> 0 === 0x7f000000) return true;
  // 169.254.0.0/16 (Link-local & Cloud Metadata 169.254.169.254)
  if ((u32 & 0xffff0000) >>> 0 === 0xa9fe0000) return true;
  // 172.16.0.0/12
  if ((u32 & 0xfff00000) >>> 0 === 0xac100000) return true;
  // 192.0.0.0/24
  if ((u32 & 0xffffff00) >>> 0 === 0xc0000000) return true;
  // 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 (TEST-NET)
  if ((u32 & 0xffffff00) >>> 0 === 0xc0000200) return true;
  if ((u32 & 0xffffff00) >>> 0 === 0xc6336400) return true;
  if ((u32 & 0xffffff00) >>> 0 === 0xcb007100) return true;
  // 192.168.0.0/16
  if ((u32 & 0xffff0000) >>> 0 === 0xc0a80000) return true;
  // 198.18.0.0/15 (Benchmark)
  if ((u32 & 0xfffe0000) >>> 0 === 0xc6120000) return true;
  // 224.0.0.0/4 + 240.0.0.0/4 (Multicast & Reserved/Broadcast >= 224.0.0.0)
  if ((u32 & 0xe0000000) >>> 0 === 0xe0000000) return true;
  return false;
}

function expandIpv6Hextets(rawIp) {
  let ip = rawIp.toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  // 处理末尾嵌入的点分十进制 IPv4，如 ::ffff:127.0.0.1
  if (ip.includes('.')) {
    const lastColon = ip.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = ip.slice(lastColon + 1);
    const u32 = parseIpv4ToUint32(v4Part);
    if (u32 === null) return null;
    const hi = ((u32 >>> 16) & 0xffff).toString(16);
    const lo = (u32 & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblParts = ip.split('::');
  if (dblParts.length > 2) return null;

  let left = dblParts[0] ? dblParts[0].split(':') : [];
  let right = dblParts.length === 2 && dblParts[1] ? dblParts[1].split(':') : [];

  if (dblParts.length === 1 && left.length !== 8) return null;
  if (dblParts.length === 2 && left.length + right.length >= 8) return null;

  const missing = 8 - (left.length + right.length);
  const full = dblParts.length === 2
    ? [...left, ...Array(missing).fill('0'), ...right]
    : left;

  if (full.length !== 8) return null;
  const nums = [];
  for (const h of full) {
    if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
    nums.push(parseInt(h, 16));
  }
  return nums;
}

function isForbiddenIp(ipString) {
  if (!ipString || typeof ipString !== 'string') return true;
  const trimmed = ipString.trim().replace(/^\[|\]$/g, '');
  if (!trimmed) return true;

  const ipVersion = net.isIP(trimmed);
  if (ipVersion === 4) {
    const u32 = parseIpv4ToUint32(trimmed);
    if (u32 === null) return true;
    return isForbiddenIpv4Uint32(u32);
  }

  if (ipVersion === 6) {
    const h = expandIpv6Hextets(trimmed);
    if (!h) return true;

    // ::/128 (Unspecified) or ::1/128 (Loopback)
    const first7Zero = h.slice(0, 7).every((x) => x === 0);
    if (first7Zero && (h[7] === 0 || h[7] === 1)) return true;

    // ::ffff:0:0/96 (IPv4-mapped IPv6) & ::a.b.c.d (IPv4-compatible)
    const first5Zero = h.slice(0, 5).every((x) => x === 0);
    if (first5Zero && (h[5] === 0xffff || h[5] === 0x0000)) {
      const mappedV4 = (((h[6] & 0xffff) << 16) | (h[7] & 0xffff)) >>> 0;
      if (isForbiddenIpv4Uint32(mappedV4)) return true;
    }

    // 64:ff9b::/96 (NAT64 well-known prefix embedding IPv4)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      const nat64V4 = (((h[6] & 0xffff) << 16) | (h[7] & 0xffff)) >>> 0;
      if (isForbiddenIpv4Uint32(nat64V4)) return true;
    }

    // fc00::/7 (Unique Local Address)
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-Local)
    if ((h[0] & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (Multicast)
    if ((h[0] & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 (Documentation)
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true;

    return false;
  }

  return true;
}

function makeSsrfError(msg) {
  const err = new Error(msg);
  err.code = 'ERR_SSRF_BLOCKED';
  return err;
}

const BLOCKED_HOST_SUFFIXES = [
  'localhost',
  '.localhost',
  '.local',
  '.internal',
  'metadata.google.internal',
  'metadata',
];

async function resolveSafeTargetHost(hostname, lookupFn = dns.promises.lookup, options = {}) {
  const allowLoopbackForTest = Boolean(options && options.allowLoopbackForTest);
  if (!hostname || typeof hostname !== 'string') {
    throw makeSsrfError('目标主机名无效');
  }
  const cleanHost = hostname.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!cleanHost) {
    throw makeSsrfError('目标主机名为空');
  }

  if (!allowLoopbackForTest) {
    for (const suf of BLOCKED_HOST_SUFFIXES) {
      if (cleanHost === suf || (suf.startsWith('.') && cleanHost.endsWith(suf))) {
        throw makeSsrfError(`禁止访问内部主机名: ${cleanHost}`);
      }
    }
  }

  const literalFamily = net.isIP(cleanHost);
  if (literalFamily === 4 || literalFamily === 6) {
    if (allowLoopbackForTest && (cleanHost === '127.0.0.1' || cleanHost === '::1')) {
      return { address: cleanHost, family: literalFamily };
    }
    if (isForbiddenIp(cleanHost)) {
      throw makeSsrfError(`禁止连接内网或保留地址: ${cleanHost}`);
    }
    return { address: cleanHost, family: literalFamily };
  }

  let records = await lookupFn(cleanHost, { all: true, verbatim: true });
  if (!Array.isArray(records)) {
    records = records ? [records] : [];
  }
  if (records.length === 0) {
    throw makeSsrfError(`无法解析主机名: ${cleanHost}`);
  }

  for (const rec of records) {
    const addr = rec && rec.address ? String(rec.address) : '';
    if (allowLoopbackForTest && (addr === '127.0.0.1' || addr === '::1')) {
      continue;
    }
    if (isForbiddenIp(addr)) {
      throw makeSsrfError(`DNS 解析包含受限内网地址 (${cleanHost} -> ${addr})`);
    }
  }

  const chosen = records[0];
  return {
    address: chosen.address,
    family: chosen.family || (net.isIP(chosen.address) === 6 ? 6 : 4),
  };
}

module.exports = {
  isForbiddenIp,
  resolveSafeTargetHost,
};
