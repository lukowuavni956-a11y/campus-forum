import { BareMuxConnection } from '/baremux/index.mjs';

const MAX_TABS = 8;
const SESSION_TICKET_KEY = 'jw_webvpn_ticket_v1';
const SESSION_THEME_KEY = 'jw_webvpn_theme_v1';
const APP_BASE = window.location.pathname.startsWith('/web/') ? '/web/' : '/app/';

const QUICK_SITES = [
  { name: 'Google 学术', host: 'scholar.google.com', url: 'https://scholar.google.com/' },
  { name: 'Google 搜索', host: 'www.google.com', url: 'https://www.google.com/' },
  { name: '维基百科', host: 'zh.wikipedia.org', url: 'https://zh.wikipedia.org/' },
  { name: 'GitHub', host: 'github.com', url: 'https://github.com/' },
  { name: 'arXiv 论文库', host: 'arxiv.org', url: 'https://arxiv.org/' },
  { name: 'Hugging Face', host: 'huggingface.co', url: 'https://huggingface.co/' },
  { name: 'Stack Overflow', host: 'stackoverflow.com', url: 'https://stackoverflow.com/' },
  { name: 'Reddit 社区', host: 'www.reddit.com', url: 'https://www.reddit.com/' },
];

const dom = {
  tablist: document.getElementById('tablist'),
  newTabBtn: document.getElementById('new-tab-btn'),
  quotaDot: document.getElementById('quota-dot'),
  quotaText: document.getElementById('quota-text'),
  quotaProgress: document.getElementById('quota-progress'),
  backBtn: document.getElementById('back-btn'),
  forwardBtn: document.getElementById('forward-btn'),
  reloadBtn: document.getElementById('reload-btn'),
  homeBtn: document.getElementById('home-btn'),
  omniboxForm: document.getElementById('omnibox-form'),
  omniboxInput: document.getElementById('omnibox-input'),
  statusBanner: document.getElementById('status-banner'),
  swFallbackCard: document.getElementById('sw-fallback-card'),
  openStandaloneLink: document.getElementById('open-standalone-link'),
  authMissingCard: document.getElementById('auth-missing-card'),
  authMissingDesc: document.getElementById('auth-missing-desc'),
  tabpanelsRoot: document.getElementById('tabpanels-root'),
  quotaDialog: document.getElementById('quota-dialog'),
};

const state = {
  ticket: '',
  theme: '',
  webExceeded: false,
  scramjet: null,
  bareConn: null,
  proxyReadyPromise: null,
  tabs: [],
  activeTabId: null,
  nextTabSeq: 1,
  needTicketSentAt: 0,
  parentOrigin: '',
};

const SESSION_PARENT_ORIGIN_KEY = 'jw_webvpn_parent_origin_v1';
const DEFAULT_TRUSTED_FORUM_ORIGINS = ['https://campus.example.com', 'https://203.0.113.11'];

function isTrustedForumOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const u = new URL(origin);
    if (u.origin !== origin) return false;
    if (
      origin === window.location.origin ||
      origin === 'https://campus.example.com' ||
      origin === 'https://203.0.113.11' ||
      origin === 'http://localhost:3000' ||
      origin === 'http://127.0.0.1:3000'
    ) {
      return true;
    }
    return u.protocol === 'https:' && u.hostname.endsWith('.campus.example.com');
  } catch (_) {
    return false;
  }
}

// 兼容不支持 closedby="none" 的浏览器：额度超限时拦截 Esc 关闭
dom.quotaDialog.addEventListener('cancel', (event) => {
  if (state.webExceeded) {
    event.preventDefault();
  }
});

function applyTheme(rawTheme) {
  const clean = rawTheme === 'dark' || rawTheme === 'dim' ? 'dark' : rawTheme === 'light' ? 'light' : '';
  state.theme = clean;
  if (clean) {
    document.documentElement.dataset.theme = clean;
    try {
      sessionStorage.setItem(SESSION_THEME_KEY, clean);
    } catch (_) {}
  } else {
    delete document.documentElement.dataset.theme;
  }
}

function readInitialHashAndStorage() {
  const rawHash = window.location.hash ? window.location.hash.slice(1) : '';
  const params = new URLSearchParams(rawHash);
  const hashTicket = params.get('ticket') || '';
  const hashTheme = params.get('theme') || '';
  const hashParentOrigin = params.get('parentOrigin') || '';

  let storedTicket = '';
  let storedTheme = '';
  let storedParentOrigin = '';
  try {
    storedTicket = sessionStorage.getItem(SESSION_TICKET_KEY) || '';
    storedTheme = sessionStorage.getItem(SESSION_THEME_KEY) || '';
    storedParentOrigin = sessionStorage.getItem(SESSION_PARENT_ORIGIN_KEY) || '';
  } catch (_) {}

  let candidateOrigin = '';
  if (isTrustedForumOrigin(hashParentOrigin)) {
    candidateOrigin = hashParentOrigin;
  } else if (isTrustedForumOrigin(storedParentOrigin)) {
    candidateOrigin = storedParentOrigin;
  } else if (document.referrer) {
    try {
      const refOrigin = new URL(document.referrer).origin;
      if (isTrustedForumOrigin(refOrigin)) candidateOrigin = refOrigin;
    } catch (_) {}
  }
  if (candidateOrigin) {
    state.parentOrigin = candidateOrigin;
    try {
      sessionStorage.setItem(SESSION_PARENT_ORIGIN_KEY, candidateOrigin);
    } catch (_) {}
  }

  if (hashTheme || storedTheme) {
    applyTheme(hashTheme || storedTheme);
  }

  if (hashTicket) {
    state.ticket = hashTicket;
    try {
      sessionStorage.setItem(SESSION_TICKET_KEY, hashTicket);
    } catch (_) {}
    // 清理地址栏中的敏感短效票据
    history.replaceState(null, '', window.location.pathname + window.location.search);
  } else if (storedTicket) {
    state.ticket = storedTicket;
  }
}

function buildWispWsUrl(ticket) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/wisp/t/${encodeURIComponent(ticket)}/`;
}

function buildStandaloneHref() {
  const frag = new URLSearchParams();
  if (state.ticket) frag.set('ticket', state.ticket);
  if (state.theme) frag.set('theme', state.theme);
  const hashStr = frag.toString();
  return `${APP_BASE}${hashStr ? `#${hashStr}` : ''}`;
}

function normalizeUserInputToUrl(raw) {
  const input = String(raw || '').trim();
  if (!input) return '';
  if (/^https?:\/\//i.test(input)) {
    return input;
  }
  const looksLikeDomain =
    !input.includes(' ') &&
    (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(input) || /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(input));
  if (looksLikeDomain) {
    return `https://${input}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(input)}`;
}

function formatHostTitle(urlStr) {
  try {
    const u = new URL(urlStr);
    return u.hostname.replace(/^www\./, '') || urlStr;
  } catch (_) {
    return urlStr || '新标签页';
  }
}

function formatGb(bytes) {
  const gb = Math.max(0, Number(bytes || 0)) / (1024 * 1024 * 1024);
  return gb.toFixed(2);
}

function setBanner(msg) {
  if (!msg) {
    dom.statusBanner.hidden = true;
    dom.statusBanner.textContent = '';
    return;
  }
  dom.statusBanner.textContent = msg;
  dom.statusBanner.hidden = false;
}

function requestFreshTicketFromParent() {
  const now = Date.now();
  if (now - state.needTicketSentAt < 5000) return;
  state.needTicketSentAt = now;
  if (window.parent && window.parent !== window) {
    const targets = isTrustedForumOrigin(state.parentOrigin)
      ? [state.parentOrigin]
      : DEFAULT_TRUSTED_FORUM_ORIGINS;
    for (const targetOrigin of targets) {
      try {
        window.parent.postMessage({ type: 'JW_WEBVPN_NEED_TICKET' }, targetOrigin);
      } catch (_) {}
    }
  }
}

let fallbackDedicatedWorker = null;
let fallbackSwBridgeBound = false;

function createFallbackBareMuxPort() {
  if (!fallbackDedicatedWorker) {
    fallbackDedicatedWorker = new Worker(`${APP_BASE}baremux-fallback-worker.js`);
  }
  const ch = new MessageChannel();
  fallbackDedicatedWorker.postMessage({ __jwConnectPort: true }, [ch.port1]);
  return ch.port2;
}

function createCompatibleBareMuxConnection() {
  if (typeof SharedWorker === 'function') {
    return new BareMuxConnection('/baremux/worker.js');
  }
  if (!fallbackSwBridgeBound && navigator.serviceWorker) {
    fallbackSwBridgeBound = true;
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'getPort' && ev.data.port) {
        const port = createFallbackBareMuxPort();
        ev.data.port.postMessage(port, [port]);
      }
    });
  }
  return new BareMuxConnection(createFallbackBareMuxPort());
}

async function updateWispTransport(newTicket) {
  if (!newTicket) return;
  state.ticket = newTicket;
  try {
    sessionStorage.setItem(SESSION_TICKET_KEY, newTicket);
  } catch (_) {}
  dom.openStandaloneLink.href = buildStandaloneHref();
  dom.authMissingCard.hidden = true;

  if (!state.bareConn) {
    state.bareConn = createCompatibleBareMuxConnection();
  }
  const wispUrl = buildWispWsUrl(newTicket);
  await state.bareConn.setTransport('/libcurl/index.mjs', [{ wisp: wispUrl, websocket: wispUrl }]);
}

function healScramjetIndexedDb() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('$scramjet');
      req.onsuccess = () => {
        const db = req.result;
        const hasConfigStore = Boolean(
          db.objectStoreNames && db.objectStoreNames.contains('config')
        );
        db.close();
        if (!hasConfigStore) {
          const del = indexedDB.deleteDatabase('$scramjet');
          del.onsuccess = () => resolve();
          del.onerror = () => resolve();
          del.onblocked = () => resolve();
        } else {
          resolve();
        }
      };
      req.onerror = () => resolve();
    } catch (_) {
      resolve();
    }
  });
}

async function ensureServiceWorkerControlling() {
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker) {
    throw new Error('SW_RESTRICTED');
  }
  if (APP_BASE === '/web/' && typeof navigator.serviceWorker.getRegistrations === 'function') {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        for (const r of regs) {
          if (r.scope && r.scope.endsWith('/app/')) {
            r.unregister().catch(() => {});
          }
        }
      })
      .catch(() => {});
  }
  const reg = await navigator.serviceWorker.register(`${APP_BASE}sw.js`, { scope: APP_BASE });
  await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('SW_READY_TIMEOUT')), 8000)),
  ]);
  if (!navigator.serviceWorker.controller) {
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 2500);
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          clearTimeout(timeout);
          resolve();
        },
        { once: true }
      );
      if (reg.active) {
        reg.active.postMessage({ type: 'CLAIM_CHECK' });
      }
    });
  }
}

function ensureProxyInitialized() {
  if (state.proxyReadyPromise) return state.proxyReadyPromise;

  state.proxyReadyPromise = (async () => {
    try {
      await healScramjetIndexedDb();
      const { ScramjetController } = globalThis.$scramjetLoadController();
      const scramjet = new ScramjetController({
        prefix: `${APP_BASE}service/`,
        files: {
          wasm: '/scramjet/scramjet.wasm.wasm',
          all: '/scramjet/scramjet.all.js',
          sync: '/scramjet/scramjet.sync.js',
        },
      });
      await scramjet.init();
      state.scramjet = scramjet;
      if (state.ticket) {
        await updateWispTransport(state.ticket);
      }
      await ensureServiceWorkerControlling();
      return true;
    } catch (err) {
      state.proxyReadyPromise = null;
      dom.openStandaloneLink.href = buildStandaloneHref();
      dom.tabpanelsRoot.hidden = true;
      dom.swFallbackCard.hidden = false;
      throw err;
    }
  })();

  return state.proxyReadyPromise;
}

function showQuotaExceededModal() {
  state.webExceeded = true;
  if (!dom.quotaDialog.open) {
    dom.quotaDialog.showModal();
  }
}

async function refreshClientQuota() {
  if (!state.ticket) return;
  try {
    const res = await fetch(`/api/client-quota?ticket=${encodeURIComponent(state.ticket)}`, {
      cache: 'no-store',
    });
    if (res.status === 401) {
      requestFreshTicketFromParent();
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    const remBytes = Math.max(0, Number(data.webRemainingBytes || 0));
    const limBytes = Math.max(1, Number(data.webLimitBytes || 1073741824));
    const usedBytes = Math.max(0, Number(data.webUsedBytes || 0));
    const pctUsed = Math.min(100, Math.round((usedBytes / limBytes) * 100));

    dom.quotaText.textContent = `网页版剩余 ${formatGb(remBytes)} / 1.00 GB`;
    dom.quotaProgress.value = pctUsed;
    dom.quotaProgress.textContent = `${pctUsed}%`;

    if (data.webExceeded || remBytes <= 0) {
      dom.quotaDot.dataset.state = 'danger';
      showQuotaExceededModal();
    } else if (pctUsed >= 80) {
      dom.quotaDot.dataset.state = 'warn';
    } else {
      dom.quotaDot.dataset.state = 'ok';
    }
  } catch (_) {}
}

function getActiveTab() {
  return state.tabs.find((t) => t.id === state.activeTabId) || null;
}

function syncTabsUi() {
  const active = getActiveTab();
  dom.newTabBtn.disabled = state.tabs.length >= MAX_TABS;

  for (const tab of state.tabs) {
    const isSelected = tab.id === state.activeTabId;
    tab.tabBtn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    tab.tabBtn.tabIndex = isSelected ? 0 : -1;
    tab.labelEl.textContent = tab.title || '新标签页';
    tab.spinnerEl.hidden = !tab.loading;
    tab.closeBtn.setAttribute('aria-label', `关闭标签页 ${tab.title || '新标签页'}`);
    tab.panelEl.hidden = !isSelected;

    if (isSelected) {
      tab.tabItemEl.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
    }
  }

  if (active) {
    if (document.activeElement !== dom.omniboxInput) {
      dom.omniboxInput.value = active.currentUrl || '';
    }
    dom.reloadBtn.disabled = !active.currentUrl;
    dom.backBtn.disabled = !active.sjFrame;
    dom.forwardBtn.disabled = !active.sjFrame;
    document.title = active.title && active.title !== '新标签页'
      ? `${active.title} · JW 网页版 VPN`
      : 'JW 网页版 VPN · 多标签轻量海外代理';
  }
}

function createQuickHomeDom(tabId) {
  const home = document.createElement('div');
  home.className = 'newtab-home';

  const hero = document.createElement('div');
  hero.className = 'newtab-hero';
  const h1 = document.createElement('h1');
  h1.className = 'newtab-title';
  h1.textContent = 'JW 多标签轻量网页版 VPN';
  const p = document.createElement('p');
  p.className = 'newtab-sub';
  p.textContent = '海外节点轻量网页代理（月度限额 1 GB，与客户端同步计费）。追求更稳定高速的全系统加速体验？优先推荐返回论坛下载「Campus VPN」客户端。';
  hero.append(h1, p);

  const grid = document.createElement('div');
  grid.className = 'quick-grid';
  for (const item of QUICK_SITES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quick-card';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'quick-card-name';
    nameSpan.textContent = item.name;
    const hostSpan = document.createElement('span');
    hostSpan.className = 'quick-card-host';
    hostSpan.textContent = item.host;
    btn.append(nameSpan, hostSpan);
    btn.addEventListener('click', () => {
      navigateTab(tabId, item.url);
    });
    grid.appendChild(btn);
  }

  home.append(hero, grid);
  return home;
}

function createTab({ select = true, initialUrl = '' } = {}) {
  if (state.tabs.length >= MAX_TABS) {
    setBanner(`最多同时打开 ${MAX_TABS} 个网页代理标签页，请先关闭闲置标签。`);
    return null;
  }
  setBanner('');

  const id = `tab-${state.nextTabSeq++}`;
  const tabBtnId = `${id}-btn`;

  const tabItemEl = document.createElement('div');
  tabItemEl.className = 'tab-item';

  const tabBtn = document.createElement('button');
  tabBtn.type = 'button';
  tabBtn.id = tabBtnId;
  tabBtn.setAttribute('role', 'tab');
  tabBtn.setAttribute('aria-selected', 'false');
  tabBtn.tabIndex = -1;

  const spinnerEl = document.createElement('span');
  spinnerEl.className = 'tab-spinner';
  spinnerEl.setAttribute('aria-hidden', 'true');
  spinnerEl.hidden = true;

  const labelEl = document.createElement('span');
  labelEl.className = 'tab-label';
  labelEl.textContent = '新标签页';

  tabBtn.append(spinnerEl, labelEl);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'tab-close-btn';
  closeBtn.setAttribute('aria-label', '关闭标签页 新标签页');
  closeBtn.textContent = '×';

  tabItemEl.append(tabBtn, closeBtn);
  dom.tablist.appendChild(tabItemEl);

  const panelEl = document.createElement('div');
  panelEl.className = 'tab-panel';
  panelEl.setAttribute('role', 'tabpanel');
  panelEl.setAttribute('aria-labelledby', tabBtnId);
  panelEl.hidden = true;

  const homeEl = createQuickHomeDom(id);
  panelEl.appendChild(homeEl);
  dom.tabpanelsRoot.appendChild(panelEl);

  const tabObj = {
    id,
    title: '新标签页',
    currentUrl: '',
    loading: false,
    sjFrame: null,
    iframeEl: null,
    tabItemEl,
    tabBtn,
    spinnerEl,
    labelEl,
    closeBtn,
    panelEl,
    homeEl,
  };
  state.tabs.push(tabObj);

  tabBtn.addEventListener('click', () => {
    selectTab(id);
  });

  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTab(id);
  });

  if (select || !state.activeTabId) {
    state.activeTabId = id;
  }
  syncTabsUi();

  if (initialUrl) {
    navigateTab(id, initialUrl);
  }
  return tabObj;
}

function selectTab(tabId) {
  if (!state.tabs.some((t) => t.id === tabId)) return;
  state.activeTabId = tabId;
  syncTabsUi();
}

function closeTab(tabId) {
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return;
  const [removed] = state.tabs.splice(idx, 1);

  if (removed.iframeEl) {
    removed.iframeEl.src = 'about:blank';
    removed.iframeEl.remove();
  }
  removed.tabItemEl.remove();
  removed.panelEl.remove();

  if (state.tabs.length === 0) {
    createTab({ select: true });
    return;
  }

  if (state.activeTabId === tabId) {
    const nextTab = state.tabs[Math.min(idx, state.tabs.length - 1)];
    state.activeTabId = nextTab.id;
  }
  setBanner('');
  syncTabsUi();
}

async function navigateTab(tabId, rawInput) {
  const tab = state.tabs.find((t) => t.id === tabId);
  if (!tab) return;
  if (state.webExceeded) {
    showQuotaExceededModal();
    return;
  }
  if (!state.ticket) {
    requestFreshTicketFromParent();
    dom.authMissingCard.hidden = false;
    return;
  }

  const targetUrl = normalizeUserInputToUrl(rawInput);
  if (!targetUrl) return;

  tab.currentUrl = targetUrl;
  tab.title = formatHostTitle(targetUrl);
  tab.loading = true;
  if (tab.id === state.activeTabId) {
    dom.omniboxInput.value = targetUrl;
  }
  syncTabsUi();

  try {
    await ensureProxyInitialized();
  } catch (_) {
    tab.loading = false;
    syncTabsUi();
    return;
  }

  if (!tab.sjFrame) {
    const sjFrame = state.scramjet.createFrame();
    const iframe = sjFrame.frame;
    iframe.className = 'proxy-iframe';
    iframe.title = `网页代理标签视图: ${tab.title}`;

    sjFrame.addEventListener('urlchange', (ev) => {
      if (ev && ev.url) {
        tab.currentUrl = String(ev.url);
        tab.title = formatHostTitle(tab.currentUrl);
        iframe.title = `网页代理标签视图: ${tab.title}`;
        if (tab.id === state.activeTabId && document.activeElement !== dom.omniboxInput) {
          dom.omniboxInput.value = tab.currentUrl;
        }
        syncTabsUi();
      }
    });

    iframe.addEventListener('load', () => {
      tab.loading = false;
      try {
        const innerTitle = iframe.contentDocument && iframe.contentDocument.title;
        if (innerTitle && innerTitle.trim()) {
          tab.title = innerTitle.trim().slice(0, 40);
          iframe.title = `网页代理标签视图: ${tab.title}`;
        }
      } catch (_) {}
      syncTabsUi();
      refreshClientQuota();
    });

    tab.sjFrame = sjFrame;
    tab.iframeEl = iframe;
    tab.panelEl.appendChild(iframe);
  }

  tab.homeEl.hidden = true;
  tab.iframeEl.hidden = false;
  tab.sjFrame.go(targetUrl);
  syncTabsUi();
}

// 键盘方向键切换标签焦点（手动回车/空格激活，避免按方向键沿途触发多标签重渲染）
dom.tablist.addEventListener('keydown', (event) => {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const tabBtns = state.tabs.map((t) => t.tabBtn);
  const currentIdx = tabBtns.indexOf(document.activeElement);
  if (currentIdx === -1 || tabBtns.length === 0) return;

  event.preventDefault();
  let nextIdx = currentIdx;
  if (event.key === 'ArrowRight') nextIdx = (currentIdx + 1) % tabBtns.length;
  if (event.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + tabBtns.length) % tabBtns.length;
  if (event.key === 'Home') nextIdx = 0;
  if (event.key === 'End') nextIdx = tabBtns.length - 1;
  tabBtns[nextIdx].focus();
});

dom.newTabBtn.addEventListener('click', () => {
  createTab({ select: true });
  dom.omniboxInput.focus();
});

dom.omniboxForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const active = getActiveTab();
  if (!active) return;
  navigateTab(active.id, dom.omniboxInput.value);
});

dom.backBtn.addEventListener('click', () => {
  const active = getActiveTab();
  if (active && active.sjFrame) {
    try {
      active.sjFrame.back();
    } catch (_) {}
  }
});

dom.forwardBtn.addEventListener('click', () => {
  const active = getActiveTab();
  if (active && active.sjFrame) {
    try {
      active.sjFrame.forward();
    } catch (_) {}
  }
});

dom.reloadBtn.addEventListener('click', () => {
  const active = getActiveTab();
  if (!active) return;
  if (active.sjFrame && active.homeEl.hidden) {
    active.loading = true;
    syncTabsUi();
    try {
      active.sjFrame.reload();
    } catch (_) {}
  } else if (active.currentUrl) {
    navigateTab(active.id, active.currentUrl);
  }
});

dom.homeBtn.addEventListener('click', () => {
  const active = getActiveTab();
  if (!active) return;
  if (active.iframeEl) {
    active.iframeEl.hidden = true;
  }
  active.homeEl.hidden = false;
  active.loading = false;
  active.title = '新标签页';
  active.currentUrl = '';
  dom.omniboxInput.value = '';
  syncTabsUi();
});

// 监听校园论坛父窗口 postMessage 票据续期与深浅色主题同步（严格校验父窗口引用与论坛源白名单）
window.addEventListener('message', (event) => {
  if (event.source !== window.parent || event.source === window) return;
  if (!isTrustedForumOrigin(event.origin)) return;
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  state.parentOrigin = event.origin;
  try {
    sessionStorage.setItem(SESSION_PARENT_ORIGIN_KEY, event.origin);
  } catch (_) {}

  if (msg.type === 'JW_WEBVPN_THEME' && typeof msg.theme === 'string') {
    applyTheme(msg.theme);
  }

  if (msg.type === 'JW_WEBVPN_TICKET' && typeof msg.ticket === 'string' && msg.ticket) {
    if (typeof msg.theme === 'string') {
      applyTheme(msg.theme);
    }
    updateWispTransport(msg.ticket)
      .then(() => {
        dom.tabpanelsRoot.hidden = false;
        refreshClientQuota();
      })
      .catch(() => {});
  }
});

function bootstrap() {
  if (window.location.hostname === '203.0.113.12') {
    for (const link of document.querySelectorAll('a[data-forum-link]')) {
      const rel = link.getAttribute('data-forum-link');
      if (rel) link.href = `https://203.0.113.11${rel}`;
    }
  }
  readInitialHashAndStorage();
  dom.openStandaloneLink.href = buildStandaloneHref();
  createTab({ select: true });

  if (!state.ticket) {
    requestFreshTicketFromParent();
    // 若在 iframe 内嵌，等待父窗口推送票据；若独立打开无票据则展示返回论坛卡片
    setTimeout(() => {
      if (!state.ticket) {
        dom.tabpanelsRoot.hidden = true;
        dom.authMissingCard.hidden = false;
      }
    }, 1500);
  } else {
    ensureProxyInitialized().catch(() => {});
    refreshClientQuota();
  }

  setInterval(() => {
    if (state.ticket && !state.webExceeded) {
      refreshClientQuota();
    }
  }, 6000);
}

bootstrap();
