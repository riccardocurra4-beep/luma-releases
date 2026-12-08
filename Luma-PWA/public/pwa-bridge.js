'use strict';

(function () {
  // Register Service Worker for offline App Shell & PWA installability
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  // If already running inside native Android/iOS WebView, keep native bridge
  if (window.LumaSites) return;

  const PWA_VERSION = '1.25 PWA';
  const payloads = new Map();
  let renderAbort = null;

  function toBase64Url(str) {
    const bytes = new TextEncoder().encode(String(str || ''));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function apiFetch(payload, signal) {
    const resp = await fetch('/api/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal
    });
    if (!resp.ok) {
      return {
        resolvedUrl: '',
        body: '',
        error: `Errore server PWA (${resp.status}).`,
        direct: false,
        code: resp.status,
        retryAfter: 0
      };
    }
    return resp.json();
  }

  function deliverFetch(requestId, res) {
    if (res.body) payloads.set(Number(requestId), String(res.body));
    if (typeof window.receiveSite === 'function') {
      window.receiveSite(
        Number(requestId),
        String(res.resolvedUrl || ''),
        String(res.error || ''),
        Boolean(res.direct),
        Number(res.code || 0),
        Number(res.retryAfter || 0)
      );
    }
  }

  function performFetch(requestId, opts) {
    apiFetch(opts)
      .then(res => deliverFetch(requestId, res))
      .catch(() => deliverFetch(requestId, {
        resolvedUrl: '',
        body: '',
        error: 'Impossibile contattare il backend Luma PWA.',
        direct: false,
        code: 0,
        retryAfter: 0
      }));
  }

  function extractSnapshotFromHtml(html, baseUrl) {
    const doc = new DOMParser().parseFromString(html || '', 'text/html');
    const media = [];
    for (const v of Array.from(doc.querySelectorAll('video')).slice(0, 100)) {
      const srcs = [v.getAttribute('src'), ...Array.from(v.querySelectorAll('source')).map(s => s.getAttribute('src'))].filter(Boolean);
      for (const raw of srcs) {
        try {
          const u = new URL(raw, baseUrl).href;
          media.push({ url: u, title: v.getAttribute('title') || doc.title || '' });
        } catch (e) {}
      }
    }
    const links = [];
    for (const el of Array.from(doc.querySelectorAll('a[href], iframe[src]')).slice(0, 1200)) {
      const raw = el.getAttribute('href') || el.getAttribute('src') || '';
      if (!raw) continue;
      try {
        const u = new URL(raw, baseUrl).href;
        links.push({ url: u, title: (el.textContent || '').trim().slice(0, 100) });
      } catch (e) {}
    }
    const dataPage = doc.querySelector('[data-page]')?.getAttribute('data-page') || null;
    let masterPlaylist = null;
    const mpMatch = html.match(/window\.masterPlaylist\s*=\s*(\{[\s\S]*?\})\s*;/);
    if (mpMatch) {
      const urlM = mpMatch[1].match(/url\s*:\s*['"]([^'"]+)['"]/);
      const tokenM = mpMatch[1].match(/['"]?token['"]?\s*:\s*['"]([^'"]+)['"]/);
      const expM = mpMatch[1].match(/['"]?expires['"]?\s*:\s*['"]?(\d+)['"]?/);
      if (urlM) {
        const params = {};
        if (tokenM) params.token = tokenM[1];
        if (expM) params.expires = expM[1];
        masterPlaylist = {
          url: urlM[1],
          params,
          fhd: /window\.canPlayFHD\s*=\s*true/.test(html)
        };
      }
    }
    const resources = [];
    const resourceReferers = {};
    const m3u8Re = /https:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi;
    let m;
    while ((m = m3u8Re.exec(html)) !== null && resources.length < 40) {
      const hit = m[0].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
      if (!resourceReferers[hit]) {
        resources.push(hit);
        resourceReferers[hit] = baseUrl;
      }
    }
    return JSON.stringify({
      title: doc.title || '',
      media,
      links,
      dataPage,
      masterPlaylist,
      resources,
      resourceReferers
    });
  }

  // --- Fullscreen PWA Player Overlay ---
  let playerState = null;

  function closePwaPlayer(playNext) {
    const st = playerState;
    if (!st) return;
    playerState = null;
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    try { screen.orientation?.unlock?.(); } catch (e) {}
    const overlay = document.getElementById('pwa-player-overlay');
    const frame = document.getElementById('pwa-player-frame');
    if (frame) frame.src = 'about:blank';
    if (overlay) overlay.hidden = true;
    document.body.classList.remove('pwa-playing');
    window.__lumaPwaPlayer = null;
    if (typeof window.streamPosition === 'function' && (st.duration > 0 || playNext)) {
      window.streamPosition(st.id, st.ended ? 0 : st.seconds, st.duration, Boolean(playNext));
    }
  }

  function openPwaPlayer(cfg) {
    const overlay = document.getElementById('pwa-player-overlay');
    const frame = document.getElementById('pwa-player-frame');
    if (!overlay || !frame) return;

    playerState = {
      id: cfg.id,
      streamUrl: cfg.url,
      referer: cfg.referer || '',
      seconds: Math.max(0, Number(cfg.seconds) || 0),
      duration: 0,
      ended: false,
      landscape: true
    };

    const playerConfigJson = JSON.stringify({
      url: cfg.url,
      seconds: playerState.seconds,
      title: cfg.title || 'Luma',
      subtitle: cfg.subtitle || '',
      hasNext: Boolean(cfg.hasNext),
      nextLabel: cfg.nextLabel || '',
      hasAltQuality: false
    });

    window.__lumaPwaPlayer = {
      preferProxy: true,
      getConfig: () => playerConfigJson,
      getProxyUrl: rawUrl => {
        if (!rawUrl) return '';
        if (rawUrl.startsWith('/api/proxy') || rawUrl.startsWith(location.origin + '/api/proxy')) {
          return rawUrl;
        }
        const u = toBase64Url(rawUrl);
        const r = playerState?.referer ? '&r=' + toBase64Url(playerState.referer) : '';
        return `/api/proxy?u=${u}${r}`;
      },
      enableProxy: () => {},
      toggleOrientation: () => {
        if (!playerState) return;
        const isDesktop = !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
        if (isDesktop) {
          if (document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().catch(() => {});
          } else if (overlay.requestFullscreen) {
            overlay.requestFullscreen().catch(() => {});
          }
          return;
        }
        if (!document.fullscreenElement && overlay.requestFullscreen) {
          overlay.requestFullscreen().catch(() => {});
        }
        playerState.landscape = !playerState.landscape;
        const target = playerState.landscape ? 'landscape' : 'portrait';
        try { screen.orientation?.lock?.(target)?.catch?.(() => {}); } catch (e) {}
      },
      reportPosition: (sec, dur, isEnded) => {
        if (!playerState) return;
        playerState.seconds = Math.max(0, Number(sec) || 0);
        playerState.duration = Math.max(0, Number(dur) || 0);
        playerState.ended = Boolean(isEnded);
      },
      playNext: () => closePwaPlayer(true),
      close: () => closePwaPlayer(false)
    };

    overlay.hidden = false;
    document.body.classList.add('pwa-playing');
    frame.onload = () => {
      try { frame.focus(); frame.contentWindow?.focus(); } catch (e) {}
    };
    frame.src = '/player.html?pwa=1';
    if (overlay.requestFullscreen) {
      overlay.requestFullscreen().catch(() => {});
    }
  }

  window.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && playerState) {
      ev.preventDefault();
      closePwaPlayer(false);
    }
  });

  window.LumaSites = {
    takePayload(requestId) {
      const key = Number(requestId);
      const val = payloads.get(key) || '';
      payloads.delete(key);
      return val;
    },
    scan(address, requestId, referer = '') {
      performFetch(requestId, { address, archive: false, referer });
    },
    scanArchive(address, requestId, referer = '') {
      performFetch(requestId, { address, archive: true, referer });
    },
    scanInertia(address, requestId, referer = '', version = '', component = '', partialData = '') {
      performFetch(requestId, {
        address, archive: true, referer,
        inertiaVersion: version, partialComponent: component, partialData
      });
    },
    renderPage(address, requestId, referer = '') {
      if (renderAbort) renderAbort.abort();
      renderAbort = new AbortController();
      apiFetch({ address, archive: false, referer }, renderAbort.signal)
        .then(res => {
          const resolved = res.resolvedUrl || address;
          const snap = res.body ? extractSnapshotFromHtml(res.body, resolved) : '{}';
          deliverFetch(requestId, { resolvedUrl: resolved, body: snap, error: '', direct: false, code: 200, retryAfter: 0 });
        })
        .catch(() => deliverFetch(requestId, { resolvedUrl: address, body: '{}', error: '', direct: false, code: 0, retryAfter: 0 }));
    },
    stopRendering() {
      if (renderAbort) { renderAbort.abort(); renderAbort = null; }
    },
    verifyMedia(addresses, requestId, referer = '') {
      fetch('/api/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ addresses, referer })
      })
        .then(r => r.json())
        .then(data => {
          if (typeof window.receiveMedia === 'function') {
            window.receiveMedia(Number(requestId), String(data?.accepted || ''));
          }
        })
        .catch(() => {
          if (typeof window.receiveMedia === 'function') window.receiveMedia(Number(requestId), '');
        });
    },
    playStream(address, id, seconds = 0, referer = '') {
      openPwaPlayer({ url: address, id, seconds, referer });
    },
    playStreamWithMeta(address, id, seconds = 0, referer = '', title = '', subtitle = '', hasNext = false, nextLabel = '') {
      openPwaPlayer({ url: address, id, seconds, referer, title, subtitle, hasNext, nextLabel });
    },
    playStreamWithAlt(address, id, seconds = 0, referer = '', title = '', subtitle = '', hasNext = false, nextLabel = '') {
      openPwaPlayer({ url: address, id, seconds, referer, title, subtitle, hasNext, nextLabel });
    },
    getAppVersion() {
      return PWA_VERSION;
    },
    checkForUpdate(manual) {
      if (!manual) return;
      if (typeof window.onUpdateStatus === 'function') {
        window.onUpdateStatus('uptodate', `Luma PWA v${PWA_VERSION} si aggiorna automaticamente.`);
      }
    },
    downloadUpdate() {}
  };

  // --- PWA Install Banner (Chrome/Android/Desktop & iOS Safari) ---
  let deferredInstall = null;
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);

  window.addEventListener('beforeinstallprompt', ev => {
    ev.preventDefault();
    deferredInstall = ev;
    if (isStandalone || sessionStorage.getItem('luma-pwa-dismissed')) return;
    const banner = document.getElementById('pwa-install-banner');
    const txt = document.getElementById('pwa-install-text');
    const goBtn = document.getElementById('pwa-install-go');
    if (banner && txt && goBtn) {
      txt.textContent = 'Installa Luma sulla schermata Home per usarla a schermo intero come un’app.';
      goBtn.hidden = false;
      banner.hidden = false;
    }
  });

  window.addEventListener('DOMContentLoaded', () => {
    const banner = document.getElementById('pwa-install-banner');
    const txt = document.getElementById('pwa-install-text');
    const goBtn = document.getElementById('pwa-install-go');
    const closeBtn = document.getElementById('pwa-install-close');
    if (closeBtn && banner) {
      closeBtn.onclick = () => {
        banner.hidden = true;
        sessionStorage.setItem('luma-pwa-dismissed', '1');
      };
    }
    if (goBtn) {
      goBtn.onclick = async () => {
        if (!deferredInstall) return;
        deferredInstall.prompt();
        await deferredInstall.userChoice.catch(() => {});
        deferredInstall = null;
        if (banner) banner.hidden = true;
      };
    }
    if (isIOS && !isStandalone && !sessionStorage.getItem('luma-pwa-dismissed') && banner && txt && goBtn) {
      txt.textContent = 'Su iPhone/iPad: tocca Condividi (↑) in Safari e poi “Aggiungi alla schermata Home”.';
      goBtn.hidden = true;
      banner.hidden = false;
    }
  });
})();
