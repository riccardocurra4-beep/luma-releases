'use strict';

const siteForm = $('#site-form');
const siteDialog = $('#site-dialog');
const siteStatus = $('#site-status');
const siteResults = $('#site-results');
const saveAll = $('#site-save-all');
const stopScan = $('#site-stop');
const catalogStatus = $('#catalog-progress');
const videoPath = /\.(mp4|webm|m4v|mkv|ogv|m3u8)$/i;
const pageLimit = 40;
const pendingFetches = new Map();
let scan;
let pausedCatalog;
let requestId = 0;

const hostCooldownUntil = new Map();
let foregroundBusy = 0;

function getHostSafe(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch (e) { return ''; }
}

function setHostCooldown(url, retryAfterSec = 0, attempt = 1) {
  const host = getHostSafe(url);
  const waitMs = retryAfterSec > 0
    ? Math.min(30000, Math.max(1500, retryAfterSec * 1000))
    : Math.min(12000, 1800 * Math.pow(2, Math.max(0, attempt - 1)));
  if (host) {
    const until = Date.now() + waitMs;
    if (until > (hostCooldownUntil.get(host) || 0)) hostCooldownUntil.set(host, until);
  }
  return waitMs;
}

async function waitForHostCooldown(url) {
  const host = getHostSafe(url);
  if (!host) return;
  const remain = (hostCooldownUntil.get(host) || 0) - Date.now();
  if (remain > 0) await new Promise(r => setTimeout(r, Math.min(remain, 30000)));
}

async function waitIfUserBusy(url, syncId) {
  while (syncId === activeFastSync && (foregroundBusy > 0 || document.querySelector('#detail-dialog')?.open)) {
    await new Promise(r => setTimeout(r, 350));
  }
  if (syncId !== activeFastSync) return false;
  await waitForHostCooldown(url);
  return syncId === activeFastSync;
}

async function withForegroundPriority(fn) {
  foregroundBusy++;
  try { return await fn(); }
  finally { foregroundBusy = Math.max(0, foregroundBusy - 1); }
}

function rawSiteFetch(address, referer = '', archive = false) {
  if (!window.LumaSites) return Promise.reject(new Error('Funzione disponibile nell’app Android.'));
  return new Promise(resolve => {
    const id = ++requestId;
    pendingFetches.set(id, {html: '', resolve});
    if (archive && window.LumaSites.scanArchive) window.LumaSites.scanArchive(address, id, referer);
    else window.LumaSites.scan(address, id, referer);
  });
}

async function siteFetch(address, referer = '', archive = false, {retry429 = true} = {}) {
  if (!retry429) return rawSiteFetch(address, referer, archive);
  let lastRes = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (attempt > 1) await waitForHostCooldown(address);
    const res = await rawSiteFetch(address, referer, archive);
    lastRes = res;
    if (res.code !== 429) return res;
    setHostCooldown(address, res.retryAfter, attempt);
    if (attempt < 4) await waitForHostCooldown(address);
  }
  return {...lastRes, error: 'Troppe richieste al sito: attendi qualche secondo e riprova.'};
}

async function siteFetchInertia(address, referer = '', component = '', partialData = '', {retry429 = true} = {}) {
  const host = new URL(address).hostname;
  const ver = state.inertiaVersion?.[host] || '';
  if (ver && window.LumaSites?.scanInertia) {
    const maxAttempts = retry429 ? 4 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (attempt > 1) await waitForHostCooldown(address);
      const res = await new Promise(resolve => {
        const id = ++requestId;
        pendingFetches.set(id, {html: '', resolve});
        window.LumaSites.scanInertia(address, id, referer, ver, component, partialData);
      });
      if (!res.error && res.html && res.html.trimStart().startsWith('{')) {
        return res;
      }
      if (res.code === 429) {
        setHostCooldown(address, res.retryAfter, attempt);
        if (attempt < maxAttempts) continue;
        return {...res, error: 'Troppe richieste al sito: attendi qualche secondo e riprova.'};
      }
      if (res.code === 409 && state.inertiaVersion) {
        delete state.inertiaVersion[host];
        save();
      }
      break;
    }
  }
  return siteFetch(address, referer, false, {retry429});
}

function registerSite(origin, adapter = 'sc') {
  if (!origin) return;
  if (!Array.isArray(state.sites)) state.sites = [];
  const existing = state.sites.find(s => s.origin === origin);
  if (existing) {
    if (adapter) existing.adapter = adapter;
  } else {
    state.sites.push({origin, adapter});
  }
  if (!state.primarySite) state.primarySite = origin;
  save();
}

function isAnimeUnityAtOrigin(urlOrOrigin) {
  try {
    const u = new URL(urlOrOrigin);
    const known = (state.sites || []).find(s => s.origin === u.origin);
    if (known?.adapter === 'animeunity-at') return true;
    return /(?:^|\.)animeunity\.at$/i.test(u.hostname);
  } catch (e) {
    return false;
  }
}

function isAnimeSaturnOrigin(urlOrOrigin) {
  try {
    const u = new URL(urlOrOrigin);
    const known = (state.sites || []).find(s => s.origin === u.origin);
    if (known?.adapter === 'animesaturn') return true;
    return /animesaturn/i.test(u.hostname);
  } catch (e) {
    return false;
  }
}

async function fetchTitleDetail(titleUrl, referer = '') {
  return withForegroundPriority(async () => {
    if (isAnimeSaturnOrigin(titleUrl)) {
      const u = new URL(titleUrl);
      const detRes = await siteFetch(titleUrl, referer || u.origin + '/', false);
      if (detRes.error) throw new Error(detRes.error);
      const detail = parseAnimeSaturnDetail(detRes.html, detRes.address || titleUrl);
      if (!detail) throw new Error('Dettagli anime non trovati.');
      return detail;
    }
    if (isAnimeUnityAtOrigin(titleUrl)) {
      const u = new URL(titleUrl);
      const m = u.pathname.match(/^\/anime\/(\d+)-/i);
      if (!m) throw new Error('Indirizzo anime non valido.');
      const detRes = await siteFetch(titleUrl, referer || u.origin + '/', false);
      if (detRes.error) throw new Error(detRes.error);
      let epsHtml = '';
      if (detRes.html && detRes.html.includes('data-ids="')) {
        epsHtml = detRes.html;
      } else {
        const epsRes = await siteFetch(`${u.origin}/ajax/episode/list/${m[1]}`, titleUrl, true);
        epsHtml = epsRes.error ? '' : epsRes.html;
      }
      const detail = parseAnimeUnityAtDetail(detRes.html, epsHtml, detRes.address || titleUrl);
      if (!detail) throw new Error('Dettagli anime non trovati.');
      return detail;
    }
    const isAnime = /\/anime\/\d+-/i.test(new URL(titleUrl).pathname);
    const res = isAnime
      ? await siteFetchInertia(titleUrl, referer, 'Anime', 'anime,loadedEpisodes,relatedAnimes,recommendedAnimes,embedUrl')
      : await siteFetchInertia(titleUrl, referer, 'Titles/Title', 'title,loadedSeason,sliders,cdn_url');
    if (res.error) {
      if (res.code === 403 && window.LumaSites?.renderPage) {
        const rendered = await siteRender(titleUrl, referer);
        try {
          const snap = JSON.parse(rendered.html || '{}');
          if (typeof snap.dataPage === 'string') {
            const d = parseTitleDetail(snap.dataPage, rendered.address || titleUrl);
            if (d) return d;
          }
        } catch (e) {}
      }
      throw new Error(res.error);
    }
    const detail = parseTitleDetail(res.html, res.address || titleUrl);
    if (!detail) throw new Error('Dettagli del titolo non trovati.');
    return detail;
  });
}

async function fetchSeasonDetail(existingDetail, seasonNumber) {
  return withForegroundPriority(async () => {
    const seasonUrl = `${existingDetail.baseUrl}/season-${seasonNumber}`;
    const res = await siteFetchInertia(seasonUrl, existingDetail.baseUrl, 'Titles/Title', 'loadedSeason');
    if (res.error) throw new Error(res.error);
    const partial = parseSeasonEpisodes(res.html, res.address || seasonUrl, existingDetail);
    if (partial) return partial;
    const full = parseTitleDetail(res.html, res.address || seasonUrl);
    if (!full) throw new Error('Impossibile caricare la stagione.');
    return full;
  });
}

async function fetchAnimeRangeDetail(existingDetail, start) {
  return withForegroundPriority(async () => {
    const origin = new URL(existingDetail.baseUrl).origin;
    const apiUrl = `${origin}/api/anime/${existingDetail.id}/episodes?start=${start}`;
    const res = await siteFetch(apiUrl, existingDetail.baseUrl, true);
    if (res.error) throw new Error(res.error);
    const data = JSON.parse(res.html);
    const rawEps = Array.isArray(data?.episodes) ? data.episodes : [];
    const fakeAnime = {
      images: {poster: existingDetail.image, banner: existingDetail.backdrop},
      episode_runtime: existingDetail.runtime
    };
    const episodes = mapAnimeUnityEpisodes(rawEps, fakeAnime, existingDetail.baseUrl);
    return {
      ...existingDetail,
      loadedRangeStart: start,
      hasDub: existingDetail.hasDub || episodes.some(e => e.videoIdIta > 0),
      hasSub: existingDetail.hasSub || episodes.some(e => e.videoIdJpn > 0),
      episodes
    };
  });
}

function siteRender(address, referer = '') {
  if (!window.LumaSites?.renderPage) return Promise.reject(new Error('WebView non disponibile.'));
  return new Promise(resolve => {
    const id = ++requestId;
    pendingFetches.set(id, {html: '', resolve});
    window.LumaSites.renderPage(address, id, referer);
  });
}

function extractStreamFromRenderedJson(rawJson, fallbackReferer) {
  let page;
  try { page = JSON.parse(rawJson); } catch (e) { return null; }
  if (page?.masterPlaylist?.url) {
    const url = buildMasterPlaylistUrl(page.masterPlaylist.url, page.masterPlaylist.params, page.masterPlaylist.fhd, fallbackReferer);
    if (url) return {url, referer: fallbackReferer};
  }
  const refs = page?.resourceReferers && typeof page.resourceReferers === 'object' ? page.resourceReferers : {};
  for (const res of Array.isArray(page?.resources) ? page.resources : []) {
    const u = videoAddress(res, fallbackReferer);
    if (u && !/\.mpd$/i.test(u.pathname)) return {url: u.href, referer: refs[res] || fallbackReferer};
  }
  for (const m of Array.isArray(page?.media) ? page.media : []) {
    const u = videoAddress(m?.url, fallbackReferer);
    if (u && !/\.mpd$/i.test(u.pathname)) return {url: u.href, referer: fallbackReferer};
  }
  return null;
}

async function resolveAnimeEpisodeStream(detailOrBaseUrl, videoId) {
  return withForegroundPriority(async () => {
    const animeBaseUrl = typeof detailOrBaseUrl === 'string' ? detailOrBaseUrl : detailOrBaseUrl.baseUrl;
    const epPageUrl = `${animeBaseUrl}/${videoId}`;

    // Fast path: reuse embedUrl already returned on the Anime detail page for the initial video!
    if (typeof detailOrBaseUrl === 'object' && detailOrBaseUrl?.initialEmbedUrl
        && Number(detailOrBaseUrl.initialVideoId) === Number(videoId)) {
      const fast = await resolveEmbedToStream(detailOrBaseUrl.initialEmbedUrl, animeBaseUrl);
      if (fast) return fast;
    }

    let embedUrl = '';
    let resolvedRef = epPageUrl;
    const res = await siteFetchInertia(epPageUrl, animeBaseUrl, 'Anime', 'embedUrl,episode');
    if (!res.error && res.html) {
      const doc = parseDataPage(res.html, res.address || epPageUrl);
      embedUrl = typeof doc?.props?.embedUrl === 'string' ? doc.props.embedUrl : '';
      resolvedRef = res.address || epPageUrl;
    } else if (res.code === 403 && window.LumaSites?.renderPage) {
      // Fallback to Chromium WebView if HttpURLConnection got HTTP 403
      const rendered = await siteRender(epPageUrl, animeBaseUrl);
      resolvedRef = rendered.address || epPageUrl;
      const directRendered = extractStreamFromRenderedJson(rendered.html, resolvedRef);
      if (directRendered) return directRendered;
      try {
        const snap = JSON.parse(rendered.html || '{}');
        if (typeof snap.dataPage === 'string') {
          const doc = parseDataPage(snap.dataPage, resolvedRef);
          embedUrl = typeof doc?.props?.embedUrl === 'string' ? doc.props.embedUrl : '';
        }
      } catch (e) {}
    } else if (res.error) {
      throw new Error(res.error);
    }

    if (!embedUrl) {
      throw new Error(res.error || 'Lettore video non trovato per questo episodio anime.');
    }
    const resolved = await resolveEmbedToStream(embedUrl, resolvedRef);
    if (resolved) return resolved;
    throw new Error('Impossibile estrarre il flusso HLS da questo episodio.');
  });
}

async function resolveAnimeAtEpisodeStream(baseUrl, dataIds, preferredLang = 'jpn') {
  return withForegroundPriority(async () => {
    const origin = new URL(baseUrl).origin;
    if (!dataIds) throw new Error('Token episodio mancante.');
    const srvRes = await siteFetch(`${origin}/ajax/server/list?servers=${encodeURIComponent(dataIds)}`, baseUrl, true);
    if (srvRes.error) throw new Error(srvRes.error);
    let srvHtml = '';
    try { srvHtml = JSON.parse(srvRes.html)?.result || ''; } catch (e) { srvHtml = srvRes.html; }
    const tpl = document.createElement('template');
    tpl.innerHTML = srvHtml;
    const servers = [];
    for (const li of tpl.content.querySelectorAll('[data-link-id]')) {
      const linkId = li.getAttribute('data-link-id');
      const svId = (li.getAttribute('data-sv-id') || '').toLowerCase();
      const type = (li.getAttribute('data-type') || 'sub').toLowerCase();
      if (linkId) servers.push({linkId, svId, type});
    }
    if (!servers.length) throw new Error('Nessun server video disponibile per questo episodio.');

    const wantType = preferredLang === 'ita' ? 'dub' : 'sub';
    const langMatches = servers.filter(s => s.type === wantType);
    const candidates = langMatches.length ? langMatches : servers;
    const priority = sv => sv === 'unity' ? 0 : sv === 'vixcloud' ? 1 : 2;
    candidates.sort((a, b) => priority(a.svId) - priority(b.svId));

    // Identify best multi-quality fallback server (VixCloud first, then others != unity)
    const altCandidate = candidates.find(s => s.svId === 'vixcloud')
      || candidates.find(s => s.svId !== 'unity');

    let primaryStream = null;
    let lastErr = '';
    for (const srv of candidates) {
      try {
        const getRes = await siteFetch(`${origin}/ajax/server?get=${encodeURIComponent(srv.linkId)}`, baseUrl, true);
        if (getRes.error) { lastErr = getRes.error; continue; }
        const parsed = JSON.parse(getRes.html);
        const embedUrl = typeof parsed?.result === 'string' ? parsed.result : parsed?.result?.url;
        if (!embedUrl || !embedUrl.startsWith('https://')) continue;
        const stream = await resolveEmbedToStream(embedUrl, origin + '/');
        if (stream) {
          primaryStream = {...stream, svId: srv.svId};
          break;
        }
      } catch (e) {
        lastErr = e.message || lastErr;
      }
    }
    if (!primaryStream) {
      throw new Error(lastErr || 'Impossibile estrarre il flusso video da questo episodio.');
    }

    // Attach alternate multi-quality embed URL so choosing another quality in the player auto-switches seamlessly
    if (altCandidate && primaryStream.svId === 'unity') {
      try {
        const altGet = await siteFetch(`${origin}/ajax/server?get=${encodeURIComponent(altCandidate.linkId)}`, baseUrl, true);
        if (!altGet.error && altGet.html) {
          const altParsed = JSON.parse(altGet.html);
          const altEmbed = typeof altParsed?.result === 'string' ? altParsed.result : altParsed?.result?.url;
          if (altEmbed && altEmbed.startsWith('https://')) {
            primaryStream.altUrl = altEmbed;
            primaryStream.altReferer = baseUrl;
          }
        }
      } catch (e) {}
    }
    return primaryStream;
  });
}

async function resolveAnimeSaturnStream(epWatchUrl, referer = '') {
  return withForegroundPriority(async () => {
    const res = await siteFetch(epWatchUrl, referer, false);
    if (res.error) throw new Error(res.error);
    const html = res.html || '';
    const resolvedWatch = res.address || epWatchUrl;

    // Extract play.saturncdn.net embed URL (either raw HTML or JSON-escaped in servers list)
    const cleaned = html.replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/&amp;/g, '&');
    const embMatch = cleaned.match(/https:\/\/play\.saturncdn\.net\/embed\/(\d+)\?token=([a-f0-9]+)&expires=(\d+)/i);
    if (embMatch) {
      const embedId = embMatch[1];
      const token = embMatch[2];
      const expires = embMatch[3];
      const embedRef = `https://play.saturncdn.net/embed/${embedId}?token=${token}&expires=${expires}`;
      const playlistApi = `https://play.saturncdn.net/embed/${embedId}/playlist?token=${encodeURIComponent(token)}&expires=${expires}`;
      const plRes = await siteFetch(playlistApi, embedRef, true);
      if (!plRes.error && plRes.html) {
        try {
          const data = JSON.parse(plRes.html);
          const decoded = decodeSaturnStream(data?.d || '', token);
          const valid = videoAddress(decoded, 'https://play.saturncdn.net/');
          if (valid) {
            return {url: valid.href, referer: 'https://play.saturncdn.net/'};
          }
        } catch (e) {}
      }
    }

    // Fallback: look for direct media or generic iframe
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const direct = embeddedPlayerStream(tpl.content, resolvedWatch, '');
    if (direct?.items?.[0]) return {url: direct.items[0].url, referer: resolvedWatch};
    const ifr = tpl.content.querySelector('iframe[src*="saturn"], iframe[src*="vix"], iframe[src*="embed"]');
    const ifrUrl = ifr && videoAddress(ifr.getAttribute('src'), resolvedWatch);
    if (ifrUrl) {
      const resolved = await resolveEmbedToStream(ifrUrl.href, resolvedWatch);
      if (resolved) return resolved;
    }
    throw new Error('Impossibile estrarre il flusso video da questo episodio AnimeSaturn.');
  });
}

async function searchSiteLive(siteOrigin, query, adapter = '') {
  return withForegroundPriority(async () => {
    if (adapter === 'animesaturn' || isAnimeSaturnOrigin(siteOrigin)) {
      const url = `${siteOrigin}/api/search?q=${encodeURIComponent(query)}`;
      const res = await siteFetch(url, siteOrigin + '/', true);
      if (res.error) throw new Error(res.error);
      return parseAnimeSaturnSearch(res.html, siteOrigin + '/');
    }
    if (adapter === 'animeunity-at' || isAnimeUnityAtOrigin(siteOrigin)) {
      const url = `${siteOrigin}/ajax/anime/search?keyword=${encodeURIComponent(query)}&limit=24`;
      const res = await siteFetch(url, siteOrigin + '/', true);
      if (res.error) throw new Error(res.error);
      return parseAnimeUnityAtSearch(res.html, siteOrigin + '/');
    }
    const isAnime = adapter === 'animeunity' || /animeunity/i.test(siteOrigin);
    if (isAnime) {
      const url = `${siteOrigin}/archive?query=${encodeURIComponent(query)}`;
      const res = await siteFetchInertia(url, siteOrigin + '/archive', 'Archive', 'animes');
      if (res.error) throw new Error(res.error);
      return parseSearchPage(res.html, res.address || url);
    }
    const url = `${siteOrigin}/it/search?q=${encodeURIComponent(query)}`;
    const res = await siteFetchInertia(url, siteOrigin + '/', '', '');
    if (res.error) throw new Error(res.error);
    return parseSearchPage(res.html, res.address || url);
  });
}

let activeFastSync = 0;

function getSyncState(origin) {
  if (!state.syncProgress) state.syncProgress = {};
  if (!state.syncProgress[origin]) {
    state.syncProgress[origin] = {completedYears: [], totalExpected: 0, fullCompleted: false};
  }
  return state.syncProgress[origin];
}

function updateSyncIndicator(text, current = 0, total = 0) {
  const wrap = document.getElementById('sync-bar');
  const label = document.getElementById('sync-label');
  const fill = document.getElementById('sync-fill');
  if (wrap && label && fill) {
    if (!text) {
      wrap.hidden = true;
    } else {
      wrap.hidden = false;
      label.textContent = text;
      const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 12;
      fill.style.width = pct + '%';
    }
  } else {
    catalogStatus.textContent = text;
    catalogStatus.hidden = !text;
  }
}

async function fetchArchiveJsonPage(pageHref, referer, cdnUrl, syncId, throttleState = null) {
  let attempts = 0;
  while (attempts < 3 && syncId === activeFastSync) {
    if (throttleState?.aborted) return null;
    if (!(await waitIfUserBusy(pageHref, syncId))) return null;
    const r = await siteFetch(pageHref, referer, true, {retry429: false});
    if (syncId !== activeFastSync) return null;
    if (!r.error && r.html) {
      if (throttleState) throttleState.consecutive429 = 0;
      try {
        let list = null;
        let total = 0;
        let perPage = 60;
        if (r.html.trimStart().startsWith('{')) {
          const feed = JSON.parse(r.html);
          if (Array.isArray(feed?.data)) {
            list = feed.data;
            total = Number(feed.total) || list.length;
            perPage = Number(feed.per_page) || 60;
          }
        } else {
          const dp = parseDataPage(r.html, pageHref);
          if (Array.isArray(dp?.props?.titles)) {
            list = dp.props.titles;
            total = Number(dp.props.totalCount) || list.length;
          }
        }
        if (list) {
          const pageObj = new URL(pageHref);
          const batch = list.map(e => buildCatalogEntry(e, pageObj, cdnUrl, {sourcePage: 'Archivio'})).filter(Boolean);
          const added = batch.length ? stageCatalogBatch(batch) : 0;
          return {count: batch.length, added, total, perPage};
        }
      } catch (e) {}
      return {count: 0, added: 0, total: 0, perPage: 60};
    }
    attempts++;
    if (r.code === 429) {
      setHostCooldown(pageHref, r.retryAfter || 4, attempts);
      if (throttleState) {
        throttleState.consecutive429 = (throttleState.consecutive429 || 0) + 1;
        if (throttleState.consecutive429 >= 3) {
          throttleState.aborted = true;
          return null;
        }
      }
      await waitForHostCooldown(pageHref);
    } else if (r.code >= 500 || r.code === 0) {
      await new Promise(res => setTimeout(res, 700 * attempts));
    } else {
      return null;
    }
  }
  return null;
}

async function runPageQueue(urls, referer, cdnUrl, syncId, concurrency, onStep, throttleState = null, delayMs = 150) {
  let idx = 0;
  const worker = async () => {
    while (idx < urls.length && syncId === activeFastSync && !throttleState?.aborted) {
      const href = urls[idx++];
      const res = await fetchArchiveJsonPage(href, referer, cdnUrl, syncId, throttleState);
      if (syncId !== activeFastSync || throttleState?.aborted) return;
      if (onStep) onStep(res);
      if (delayMs > 0 && idx < urls.length) {
        await new Promise(r => setTimeout(r, delayMs));
      }
    }
  };
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, urls.length); i++) workers.push(worker());
  await Promise.all(workers);
}

async function syncAnimeUnityCatalog(homeParsed, {mode = 'delta', onHomeReady = null}, syncId, throttledRender) {
  const origin = homeParsed.origin;
  const syncMeta = getSyncState(origin);
  if (!Array.isArray(syncMeta.completedPages)) syncMeta.completedPages = [];
  registerSite(origin, 'animeunity');
  const homeAdded = stageCatalogBatch(homeParsed.items);
  throttledRender(true);
  if (onHomeReady) onHomeReady();

  const p1Url = `${origin}/archive?page=1`;
  const p1Res = await siteFetchInertia(p1Url, origin + '/', 'Archive', 'animes');
  if (syncId !== activeFastSync) return true;
  let lastPage = 1;
  let totalExpected = 0;
  let p1Added = 0;
  if (!p1Res.error && p1Res.html) {
    const doc1 = parseDataPage(p1Res.html, p1Res.address || p1Url);
    const animes1 = doc1?.props?.animes;
    if (animes1) {
      const items1 = parseAnimeUnityArchiveList(animes1, p1Url, 'Archivio');
      if (items1.length) p1Added = stageCatalogBatch(items1);
      lastPage = Number(animes1.last_page) || 1;
      totalExpected = Number(animes1.total) || items1.length;
      syncMeta.totalExpected = totalExpected;
      if (!syncMeta.completedPages.includes(1)) syncMeta.completedPages.push(1);
    }
  }

  const deltaAdded = homeAdded + p1Added;
  if (mode === 'delta' && syncMeta.fullCompleted) {
    await flushCatalogToDb();
    if (deltaAdded > 0) {
      throttledRender(true);
      updateSyncIndicator(`+${deltaAdded} nuovi anime aggiunti`, 100, 100);
      setTimeout(() => { if (syncId === activeFastSync) updateSyncIndicator(''); }, 2600);
    } else {
      updateSyncIndicator('');
    }
    return true;
  }

  const doneSet = new Set(syncMeta.completedPages);
  const remainingPages = [];
  for (let p = 2; p <= lastPage; p++) {
    if (!doneSet.has(p)) remainingPages.push(p);
  }
  if (remainingPages.length) {
    let doneCount = doneSet.size;
    let nextIdx = 0;
    let rateHits = 0;
    let stopRate = false;
    const updateProg = () => {
      updateSyncIndicator(
        `Catalogo Anime: ${doneCount}/${lastPage} pagine (${importedCatalog.size.toLocaleString('it')} titoli)…`,
        doneCount,
        lastPage
      );
    };
    updateProg();
    const worker = async () => {
      while (nextIdx < remainingPages.length && !stopRate && syncId === activeFastSync) {
        const pageNum = remainingPages[nextIdx++];
        const href = `${origin}/archive?page=${pageNum}`;
        if (!(await waitIfUserBusy(href, syncId))) return;
        let attempts = 0;
        while (attempts < 3 && !stopRate && syncId === activeFastSync) {
          const r = await siteFetchInertia(href, origin + '/archive', 'Archive', 'animes', {retry429: false});
          if (syncId !== activeFastSync) return;
          if (!r.error && r.html) {
            rateHits = 0;
            const doc = parseDataPage(r.html, r.address || href);
            const items = doc?.props?.animes ? parseAnimeUnityArchiveList(doc.props.animes, href, 'Archivio') : [];
            if (items.length) stageCatalogBatch(items);
            doneSet.add(pageNum);
            break;
          }
          attempts++;
          if (r.code === 429) {
            setHostCooldown(href, r.retryAfter || 5, attempts);
            rateHits++;
            if (rateHits >= 2) { stopRate = true; break; }
            await waitForHostCooldown(href);
          } else if (r.code >= 500 || r.code === 0) {
            await new Promise(res => setTimeout(res, 700 * attempts));
          } else {
            break;
          }
        }
        doneCount++;
        if (doneCount % 10 === 0) {
          syncMeta.completedPages = [...doneSet];
          save();
        }
        updateProg();
        throttledRender(false);
        await new Promise(res => setTimeout(res, 450));
      }
    };
    const workers = [];
    for (let w = 0; w < 2; w++) workers.push(worker());
    await Promise.all(workers);
  }

  if (syncId === activeFastSync) {
    syncMeta.completedPages = [...doneSet];
    syncMeta.fullCompleted = doneSet.size >= lastPage;
    save();
    await flushCatalogToDb();
    throttledRender(true);
    updateSyncIndicator(`Catalogo Anime pronto (${importedCatalog.size.toLocaleString('it')} titoli)`, 100, 100);
    setTimeout(() => { if (syncId === activeFastSync) updateSyncIndicator(''); }, 2600);
  }
  return true;
}

async function syncAnimeUnityAtCatalog(homeParsed, {mode = 'delta', onHomeReady = null}, syncId, throttledRender) {
  const origin = homeParsed.origin;
  const syncMeta = getSyncState(origin);
  if (!Array.isArray(syncMeta.completedPages)) syncMeta.completedPages = [];
  registerSite(origin, 'animeunity-at');
  const homeAdded = stageCatalogBatch(homeParsed.items);
  throttledRender(true);
  if (onHomeReady) onHomeReady();

  // Fetch /top-anime + /filter?page=1
  const [topRes, p1Res] = await Promise.all([
    siteFetch(`${origin}/top-anime`, origin + '/', false).catch(() => null),
    siteFetch(`${origin}/filter?page=1`, origin + '/', false).catch(() => null)
  ]);
  if (syncId !== activeFastSync) return true;
  let deltaAdded = homeAdded;
  if (topRes && !topRes.error && topRes.html) {
    const topItems = parseAnimeUnityAtCards(topRes.html, `${origin}/top-anime`, {
      sourcePage: 'Top Anime', categories: ['Top Anime'], ranked: true
    });
    if (topItems.length) deltaAdded += stageCatalogBatch(topItems);
  }
  let p1Added = 0;
  if (p1Res && !p1Res.error && p1Res.html) {
    const p1Items = parseAnimeUnityAtCards(p1Res.html, `${origin}/filter?page=1`, {sourcePage: 'Archivio'});
    if (p1Items.length) p1Added = stageCatalogBatch(p1Items);
    deltaAdded += p1Added;
    if (!syncMeta.completedPages.includes(1)) syncMeta.completedPages.push(1);
  }
  throttledRender(true);

  if (mode === 'delta' && syncMeta.fullCompleted) {
    if (p1Added > 0) {
      for (let p = 2; p <= 10 && syncId === activeFastSync; p++) {
        await new Promise(res => setTimeout(res, 250));
        const r = await siteFetch(`${origin}/filter?page=${p}`, `${origin}/filter`, false);
        if (r.error || !r.html) break;
        const items = parseAnimeUnityAtCards(r.html, `${origin}/filter?page=${p}`, {sourcePage: 'Archivio'});
        const added = items.length ? stageCatalogBatch(items) : 0;
        deltaAdded += added;
        if (added === 0) break;
      }
      throttledRender(true);
    }
    await flushCatalogToDb();
    if (deltaAdded > 0) {
      updateSyncIndicator(`+${deltaAdded} nuovi anime aggiunti`, 100, 100);
      setTimeout(() => { if (syncId === activeFastSync) updateSyncIndicator(''); }, 2600);
    } else {
      updateSyncIndicator('');
    }
    return true;
  }

  // Polite background crawl of /filter?page=2..265 (1 gentle worker + pacing to avoid HTTP 429)
  const doneSet = new Set(syncMeta.completedPages);
  const maxPages = 265;
  const remaining = [];
  for (let p = 2; p <= maxPages; p++) {
    if (!doneSet.has(p)) remaining.push(p);
  }
  let emptyStreak = 0;
  let stopEarly = false;
  let rateHits = 0;
  let rateLimitedStop = false;
  let doneCount = doneSet.size;
  let nextIdx = 0;
  const updateProg = () => {
    updateSyncIndicator(
      `Catalogo Anime: ${doneCount}/${maxPages} pagine (${importedCatalog.size.toLocaleString('it')} titoli)…`,
      doneCount,
      maxPages
    );
  };
  if (remaining.length) {
    updateProg();
    while (nextIdx < remaining.length && !stopEarly && !rateLimitedStop && syncId === activeFastSync) {
      const pageNum = remaining[nextIdx++];
      const href = `${origin}/filter?page=${pageNum}`;
      if (!(await waitIfUserBusy(href, syncId))) break;
      let attempts = 0;
      while (attempts < 2 && !rateLimitedStop && syncId === activeFastSync) {
        const r = await siteFetch(href, `${origin}/filter`, false, {retry429: false});
        if (syncId !== activeFastSync) return true;
        if (!r.error && r.html) {
          rateHits = 0;
          const items = parseAnimeUnityAtCards(r.html, href, {sourcePage: 'Archivio'});
          if (items.length) {
            emptyStreak = 0;
            stageCatalogBatch(items);
            doneSet.add(pageNum);
          } else {
            emptyStreak++;
            if (emptyStreak >= 2) stopEarly = true;
          }
          break;
        }
        attempts++;
        if (r.code === 429) {
          setHostCooldown(href, r.retryAfter || 8, attempts);
          rateHits++;
          if (rateHits >= 2) {
            rateLimitedStop = true;
            break;
          }
          await waitForHostCooldown(href);
        } else if (r.code >= 500 || r.code === 0) {
          await new Promise(res => setTimeout(res, 1400 * attempts));
        } else {
          break;
        }
      }
      if (!rateLimitedStop) doneCount++;
      if (doneCount % 8 === 0) {
        syncMeta.completedPages = [...doneSet];
        save();
      }
      updateProg();
      throttledRender(false);
      if (!stopEarly && !rateLimitedStop) {
        await new Promise(res => setTimeout(res, 850));
      }
    }
  }

  if (syncId === activeFastSync) {
    syncMeta.completedPages = [...doneSet];
    syncMeta.fullCompleted = !rateLimitedStop && (stopEarly || doneSet.size >= maxPages);
    save();
    await flushCatalogToDb();
    throttledRender(true);
    updateSyncIndicator(`Catalogo Anime pronto (${importedCatalog.size.toLocaleString('it')} titoli)`, 100, 100);
    setTimeout(() => { if (syncId === activeFastSync) updateSyncIndicator(''); }, 2600);
  }
  return true;
}

async function syncAnimeSaturnCatalog(homeParsed, {mode = 'delta', onHomeReady = null}, syncId, throttledRender) {
  const origin = homeParsed.origin;
  const syncMeta = getSyncState(origin);
  if (!Array.isArray(syncMeta.completedPages)) syncMeta.completedPages = [];
  registerSite(origin, 'animesaturn');
  const homeAdded = stageCatalogBatch(homeParsed.items);
  throttledRender(true);
  if (onHomeReady) onHomeReady();

  const p1Url = `${origin}/filter/1`;
  const p1Res = await siteFetch(p1Url, origin + '/', false).catch(() => null);
  if (syncId !== activeFastSync) return true;
  let deltaAdded = homeAdded;
  let p1Added = 0;
  let maxPages = 1;
  if (p1Res && !p1Res.error && p1Res.html) {
    const p1Items = parseAnimeSaturnCards(p1Res.html, p1Url, {sourcePage: 'Archivio'});
    if (p1Items.length) p1Added = stageCatalogBatch(p1Items);
    deltaAdded += p1Added;
    if (!syncMeta.completedPages.includes(1)) syncMeta.completedPages.push(1);
    const pageNums = [...p1Res.html.matchAll(/href="\/filter\/(\d+)"/gi)].map(m => Number(m[1]));
    if (pageNums.length) maxPages = Math.max(1, ...pageNums);
    syncMeta.totalExpected = maxPages * 30;
  }
  throttledRender(true);

  if (mode === 'delta' && syncMeta.fullCompleted) {
    if (p1Added > 0) {
      for (let p = 2; p <= Math.min(8, maxPages) && syncId === activeFastSync; p++) {
        await new Promise(r => setTimeout(r, 300));
        const href = `${origin}/filter/${p}`;
        const r = await siteFetch(href, p1Url, false, {retry429: false});
        if (r.error || !r.html) break;
        const items = parseAnimeSaturnCards(r.html, href, {sourcePage: 'Archivio'});
        const added = items.length ? stageCatalogBatch(items) : 0;
        deltaAdded += added;
        if (added === 0) break;
      }
      throttledRender(true);
    }
    await flushCatalogToDb();
    if (deltaAdded > 0) {
      updateSyncIndicator(`+${deltaAdded} nuovi anime aggiunti`, 100, 100);
      setTimeout(() => { if (syncId === activeFastSync) updateSyncIndicator(''); }, 2600);
    } else {
      updateSyncIndicator('');
    }
    return true;
  }

  const doneSet = new Set(syncMeta.completedPages);
  const remaining = [];
  for (let p = 2; p <= maxPages; p++) {
    if (!doneSet.has(p)) remaining.push(p);
  }
  let rateHits = 0;
  let rateLimitedStop = false;
  let doneCount = doneSet.size;
  let nextIdx = 0;
  const updateProg = () => {
    updateSyncIndicator(
      `Catalogo AnimeSaturn: ${doneCount}/${maxPages} pagine (${importedCatalog.size.toLocaleString('it')} titoli)…`,
      doneCount,
      maxPages
    );
  };
  if (remaining.length) {
    updateProg();
    const worker = async () => {
      while (nextIdx < remaining.length && !rateLimitedStop && syncId === activeFastSync) {
        const pageNum = remaining[nextIdx++];
        const href = `${origin}/filter/${pageNum}`;
        if (!(await waitIfUserBusy(href, syncId))) return;
        let attempts = 0;
        while (attempts < 2 && !rateLimitedStop && syncId === activeFastSync) {
          const r = await siteFetch(href, p1Url, false, {retry429: false});
          if (syncId !== activeFastSync) return;
          if (!r.error && r.html) {
            rateHits = 0;
            const items = parseAnimeSaturnCards(r.html, href, {sourcePage: 'Archivio'});
            if (items.length) stageCatalogBatch(items);
            doneSet.add(pageNum);
            break;
          }
          attempts++;
          if (r.code === 429) {
            setHostCooldown(href, r.retryAfter || 6, attempts);
            rateHits++;
            if (rateHits >= 2) { rateLimitedStop = true; break; }
            await waitForHostCooldown(href);
          } else if (r.code >= 500 || r.code === 0) {
            await new Promise(res => setTimeout(res, 900 * attempts));
          } else {
            break;
          }
        }
        if (!rateLimitedStop) doneCount++;
        if (doneCount % 10 === 0) {
          syncMeta.completedPages = [...doneSet];
          save();
        }
        updateProg();
        throttledRender(false);
        if (!rateLimitedStop) await new Promise(res => setTimeout(res, 350));
      }
    };
    await Promise.all([worker(), worker()]);
  }

  if (syncId === activeFastSync) {
    syncMeta.completedPages = [...doneSet];
    syncMeta.fullCompleted = !rateLimitedStop && doneSet.size >= maxPages;
    save();
    await flushCatalogToDb();
    throttledRender(true);
    updateSyncIndicator(`Catalogo AnimeSaturn pronto (${importedCatalog.size.toLocaleString('it')} titoli)`, 100, 100);
    setTimeout(() => { if (syncId === activeFastSync) updateSyncIndicator(''); }, 2600);
  }
  return true;
}

async function syncAllConnectedSites(mode = 'delta') {
  const sites = getConnectedSites();
  for (const site of sites) {
    await fastSyncSite(site.origin, {mode});
  }
}

async function fastSyncSite(siteUrl, {mode = 'delta', onHomeReady = null} = {}) {
  if (!window.LumaSites) return false;
  const syncId = ++activeFastSync;
  const isDeltaOnly = mode === 'delta';
  let lastRenderAt = 0;
  const throttledRender = (force = false) => {
    const now = Date.now();
    if (force || now - lastRenderAt > 2000) {
      lastRenderAt = now;
      render();
    }
  };

  try {
    const targetUrl = new URL(siteUrl);
    const knownSite = (state.sites || []).find(s => s.origin === targetUrl.origin);
    const maybeAnimeSaturn = knownSite?.adapter === 'animesaturn' || isAnimeSaturnOrigin(targetUrl.origin);
    const maybeAnimeAt = !maybeAnimeSaturn && (knownSite?.adapter === 'animeunity-at' || isAnimeUnityAtOrigin(targetUrl.origin));
    const maybeAnime = !maybeAnimeSaturn && !maybeAnimeAt && (knownSite?.adapter === 'animeunity' || /animeunity/i.test(targetUrl.hostname));
    if (!isDeltaOnly) updateSyncIndicator('Connessione al catalogo…', 0, 100);

    const homePromise = (maybeAnimeSaturn || maybeAnimeAt)
      ? siteFetch(targetUrl.href, '', false)
      : maybeAnime
        ? siteFetchInertia(targetUrl.href, '', 'Home', 'carouselAnimes,latestAnimes,latestEpisodes,topAnimes')
        : siteFetchInertia(targetUrl.href, '', 'Home/Home', 'sliders,cdn_url');
    const archPage1Url = new URL('/it/archive?lang=it&page=1', targetUrl.origin).href;
    const archPage1Promise = (!maybeAnime && !maybeAnimeAt && !maybeAnimeSaturn)
      ? siteFetch(archPage1Url, targetUrl.origin + '/', true).catch(() => null)
      : Promise.resolve(null);

    const homeRes = await homePromise;
    if (syncId !== activeFastSync) return false;
    if (homeRes.error) { updateSyncIndicator(''); return false; }
    const homeAddr = homeRes.address || targetUrl.href;
    const homeParsed = parseHomeCatalog(homeRes.html, homeAddr);
    if (!homeParsed || !homeParsed.items.length) { updateSyncIndicator(''); return false; }

    if (homeParsed.adapter === 'animesaturn') {
      return await syncAnimeSaturnCatalog(homeParsed, {mode, onHomeReady}, syncId, throttledRender);
    }
    if (homeParsed.adapter === 'animeunity-at') {
      return await syncAnimeUnityAtCatalog(homeParsed, {mode, onHomeReady}, syncId, throttledRender);
    }
    if (homeParsed.adapter === 'animeunity') {
      return await syncAnimeUnityCatalog(homeParsed, {mode, onHomeReady}, syncId, throttledRender);
    }

    registerSite(homeParsed.origin, 'sc');
    const syncMeta = getSyncState(homeParsed.origin);
    const homeAdded = stageCatalogBatch(homeParsed.items);
    save();
    throttledRender(true);
    if (onHomeReady) onHomeReady();

    // Process Archive Page 1 (already fetched in parallel!)
    const cdnUrl = homeParsed.cdnUrl;
    const locale = homeParsed.locale || 'it';
    let deltaAdded = homeAdded;
    let page1Added = 0;
    const p1Res = await archPage1Promise;
    if (syncId !== activeFastSync) return true;
    if (p1Res && !p1Res.error && p1Res.html && p1Res.html.trimStart().startsWith('{')) {
      try {
        const feed1 = JSON.parse(p1Res.html);
        if (Array.isArray(feed1?.data)) {
          const batch1 = feed1.data.map(e => buildCatalogEntry(e, new URL(archPage1Url), cdnUrl, {sourcePage: 'Archivio'})).filter(Boolean);
          page1Added = batch1.length ? stageCatalogBatch(batch1) : 0;
          deltaAdded += page1Added;
          if (Number(feed1.total) > 0) syncMeta.totalExpected = Number(feed1.total);
        }
      } catch (e) {}
    }

    // 2. Delta check: walk newest pages (2..20) ONLY while new titles keep appearing!
    // If the catalog is fresh (<1000 items), fetch pages 2..20 gently!
    const throttleState = {consecutive429: 0, aborted: false};
    if (importedCatalog.size < 1000) {
      const initPages = [];
      for (let p = 2; p <= 20; p++) {
        initPages.push(`${homeParsed.origin}/${locale}/archive?lang=${locale}&page=${p}`);
      }
      updateSyncIndicator(`Caricamento titoli recenti (${importedCatalog.size.toLocaleString('it')})…`, importedCatalog.size, syncMeta.totalExpected || 1200);
      await runPageQueue(initPages, homeParsed.archiveUrl, cdnUrl, syncId, 3, () => {
        updateSyncIndicator(`Catalogo: ${importedCatalog.size.toLocaleString('it')}${syncMeta.totalExpected ? ' / ' + syncMeta.totalExpected.toLocaleString('it') : ''} titoli…`, importedCatalog.size, syncMeta.totalExpected || 1200);
        throttledRender(false);
      }, throttleState, 160);
      if (syncId !== activeFastSync) return true;
      throttledRender(true);
    } else if (page1Added > 0) {
      // Incremental delta sync on restart: only fetch next pages until a page has 0 new titles!
      for (let p = 2; p <= 20 && syncId === activeFastSync && !throttleState.aborted; p++) {
        const href = `${homeParsed.origin}/${locale}/archive?lang=${locale}&page=${p}`;
        const res = await fetchArchiveJsonPage(href, homeParsed.archiveUrl, cdnUrl, syncId, throttleState);
        if (!res || res.added === 0) break;
        deltaAdded += res.added;
        await new Promise(r => setTimeout(r, 160));
      }
      if (deltaAdded > 0) throttledRender(true);
    }

    await flushCatalogToDb();
    if (syncId !== activeFastSync) return true;

    if (isDeltaOnly && syncMeta.fullCompleted) {
      if (deltaAdded > 0) {
        updateSyncIndicator(`+${deltaAdded} nuovi titoli aggiunti`, 100, 100);
        setTimeout(() => { if (syncId === activeFastSync) updateSyncIndicator(''); }, 2600);
      } else {
        updateSyncIndicator('');
      }
      return true;
    }

    // 3. Full catalog background crawl: exact years 2000..current + non-overlapping decades 1990..1910
    // (covers 100% of the archive with zero duplicate decade overlap, politely paced to avoid HTTP 429!)
    const completedSet = new Set(Array.isArray(syncMeta.completedYears) ? syncMeta.completedYears : []);
    const currentYear = new Date().getFullYear();
    const allSlices = [];
    for (let y = currentYear; y >= 2000; y--) allSlices.push(y);
    for (const decade of [1990, 1980, 1970, 1960, 1950, 1940, 1930, 1920, 1910]) allSlices.push(decade);
    const yearsToCrawl = allSlices.filter(y => !completedSet.has(y));

    if (yearsToCrawl.length && !throttleState.aborted) {
      const totalTarget = syncMeta.totalExpected || 19500;
      const updateProgress = () => {
        updateSyncIndicator(
          `Caricamento catalogo completo: ${importedCatalog.size.toLocaleString('it')} / ${totalTarget.toLocaleString('it')} titoli…`,
          importedCatalog.size,
          totalTarget
        );
      };
      updateProgress();

      // Process 1 year at a time with 3 gentle workers to stay safely below Cloudflare 429 rate limits!
      for (let i = 0; i < yearsToCrawl.length && syncId === activeFastSync && !throttleState.aborted; i++) {
        const y = yearsToCrawl[i];
        const firstUrl = `${homeParsed.origin}/${locale}/archive?lang=${locale}&year=${y}&page=1`;
        const firstRes = await fetchArchiveJsonPage(firstUrl, homeParsed.archiveUrl, cdnUrl, syncId, throttleState);
        if (syncId !== activeFastSync || throttleState.aborted) break;

        if (firstRes && firstRes.total > 60) {
          if (firstRes.total <= 1200) {
            const pages = Math.min(20, Math.ceil(firstRes.total / (firstRes.perPage || 60)));
            const restUrls = [];
            for (let p = 2; p <= pages; p++) {
              restUrls.push(`${homeParsed.origin}/${locale}/archive?lang=${locale}&year=${y}&page=${p}`);
            }
            if (restUrls.length) {
              await runPageQueue(restUrls, homeParsed.archiveUrl, cdnUrl, syncId, 3, () => {
                updateProgress();
                throttledRender(false);
              }, throttleState, 160);
            }
          } else {
            for (const kindType of ['movie', 'tv']) {
              if (syncId !== activeFastSync || throttleState.aborted) break;
              const typeP1Url = `${homeParsed.origin}/${locale}/archive?lang=${locale}&year=${y}&type=${kindType}&page=1`;
              const first = await fetchArchiveJsonPage(typeP1Url, homeParsed.archiveUrl, cdnUrl, syncId, throttleState);
              if (syncId !== activeFastSync || throttleState.aborted || !first || first.total <= 60) continue;
              const lastP = Math.min(20, Math.ceil(first.total / (first.perPage || 60)));
              const rest = [];
              for (let p = 2; p <= lastP; p++) {
                rest.push(`${homeParsed.origin}/${locale}/archive?lang=${locale}&year=${y}&type=${kindType}&page=${p}`);
              }
              if (first.total > 1200) {
                rest.push(`${homeParsed.origin}/${locale}/archive?lang=${locale}&year=${y}&type=${kindType}&sort=score&page=1`);
                rest.push(`${homeParsed.origin}/${locale}/archive?lang=${locale}&year=${y}&type=${kindType}&sort=score&page=2`);
              }
              if (rest.length) {
                await runPageQueue(rest, homeParsed.archiveUrl, cdnUrl, syncId, 3, () => {
                  updateProgress();
                  throttledRender(false);
                }, throttleState, 160);
              }
            }
          }
        }

        if (syncId !== activeFastSync || throttleState.aborted) break;
        completedSet.add(y);
        syncMeta.completedYears = [...completedSet];
        save();
        updateProgress();
        throttledRender(false);
        await new Promise(r => setTimeout(r, 200));
      }
    }

    if (syncId === activeFastSync) {
      if (!throttleState.aborted) syncMeta.fullCompleted = true;
      save();
      await flushCatalogToDb();
      throttledRender(true);
      updateSyncIndicator(`Catalogo: ${importedCatalog.size.toLocaleString('it')} titoli pronti`, 100, 100);
      setTimeout(() => { if (syncId === activeFastSync) updateSyncIndicator(''); }, 2800);
    }
    return true;
  } catch (e) {
    if (syncId === activeFastSync) updateSyncIndicator('');
    return false;
  }
}

async function resolveEmbedToStream(embedUrl, referer) {
  const embedRes = await siteFetch(embedUrl, referer, false);
  if (embedRes.error) {
    if (embedRes.code === 403 && window.LumaSites?.renderPage) {
      const rendered = await siteRender(embedUrl, referer);
      const fromWebView = extractStreamFromRenderedJson(rendered.html, rendered.address || embedUrl);
      if (fromWebView) return fromWebView;
    }
    return null;
  }
  if (embedRes.direct) return {url: embedRes.address || embedUrl, referer};
  const embedResolved = embedRes.address || embedUrl;
  const tpl = document.createElement('template');
  tpl.innerHTML = embedRes.html;
  const directStream = embeddedPlayerStream(tpl.content, embedResolved, '');
  if (directStream?.items?.[0]) return {url: directStream.items[0].url, referer: embedResolved};
  const videoEl = tpl.content.querySelector('video[src], video source[src]');
  const videoSrc = videoEl && videoAddress(videoEl.getAttribute('src'), embedResolved);
  if (videoSrc) return {url: videoSrc.href, referer: embedResolved};
  const iframe = tpl.content.querySelector('iframe[src]');
  const iframeUrl = iframe && videoAddress(iframe.getAttribute('src'), embedResolved);
  if (!iframeUrl) return null;
  const playerRes = await siteFetch(iframeUrl.href, embedResolved, false);
  if (playerRes.error) {
    if (playerRes.code === 403 && window.LumaSites?.renderPage) {
      const rendered = await siteRender(embedResolved, referer);
      const fromWebView = extractStreamFromRenderedJson(rendered.html, rendered.address || embedResolved);
      if (fromWebView) return fromWebView;
    }
    throw new Error(playerRes.error);
  }
  if (playerRes.direct) return {url: playerRes.address || iframeUrl.href, referer: embedResolved};
  const playerResolved = playerRes.address || iframeUrl.href;
  const pTpl = document.createElement('template');
  pTpl.innerHTML = playerRes.html;
  const stream = embeddedPlayerStream(pTpl.content, playerResolved, '');
  if (stream?.items?.[0]) return {url: stream.items[0].url, referer: playerResolved};
  const pVideo = pTpl.content.querySelector('video[src], video source[src]');
  const pSrc = pVideo && videoAddress(pVideo.getAttribute('src'), playerResolved);
  if (pSrc) return {url: pSrc.href, referer: playerResolved};
  return null;
}

async function resolveWatchStream(watchUrl, referer = '') {
  return withForegroundPriority(async () => {
    // Fast path: skip /watch/<id> round-trip and hit /iframe/<id> directly (saves ~150ms & 56KB!)
    try {
      const parsedWatch = new URL(watchUrl);
      const match = parsedWatch.pathname.match(/^\/([a-z]{2})\/watch\/(\d+)$/i);
      if (match) {
        const epId = parsedWatch.searchParams.get('e');
        const directIframe = new URL(`/${match[1]}/iframe/${match[2]}`, parsedWatch.origin);
        if (epId) directIframe.searchParams.set('episode_id', epId);
        const fast = await resolveEmbedToStream(directIframe.href, watchUrl);
        if (fast) return fast;
      }
    } catch (e) {}

    // Fallback: full /watch/ page
    const watchRes = await siteFetch(watchUrl, referer, false);
    if (watchRes.error) throw new Error(watchRes.error);
    if (watchRes.direct) return {url: watchRes.address || watchUrl, referer};
    const resolvedWatch = watchRes.address || watchUrl;
    const watchData = parseDataPage(watchRes.html, resolvedWatch);
    const props = watchData?.props;
    if (props && watchData.component === 'Titles/Watch') {
      if (props.redirectToLogin) throw new Error('Questo titolo richiede l’accesso sul sito.');
      if (typeof props.videoUrl === 'string') {
        const direct = videoAddress(props.videoUrl, resolvedWatch);
        if (direct) return {url: direct.href, referer: resolvedWatch};
      }
      const embed = typeof props.embedUrl === 'string' && videoAddress(props.embedUrl, resolvedWatch);
      if (!embed) throw new Error('Nessun lettore disponibile per questo titolo.');
      const resolved = await resolveEmbedToStream(embed.href, resolvedWatch);
      if (resolved) return resolved;
      throw new Error('Impossibile estrarre il flusso HLS da questo lettore.');
    }
    const fallbackTpl = document.createElement('template');
    fallbackTpl.innerHTML = watchRes.html;
    const fallbackStream = embeddedPlayerStream(fallbackTpl.content, resolvedWatch, '');
    if (fallbackStream?.items?.[0]) return {url: fallbackStream.items[0].url, referer: resolvedWatch};
    throw new Error('Flusso video non trovato.');
  });
}

function extractPage(html, address, direct) {
  const page = new URL(address);
  const template = document.createElement('template');
  template.innerHTML = html;
  const nodes = template.content;
  const embedded = !direct && embeddedCatalog(nodes, address);
  if (embedded) return embedded;
  const playerStream = !direct && embeddedPlayerStream(nodes, address, scan.current.title || '');
  if (playerStream) return playerStream;
  const base = videoAddress(nodes.querySelector('base[href]')?.getAttribute('href'), page) || page;
  const title = nodes.querySelector('title')?.textContent.trim().slice(0, 100) || page.pathname || page.host;
  const items = new Map();
  const links = [];

  function collect(raw, label) {
    const url = videoAddress(raw, base);
    if (!url || /\.mpd$/i.test(url.pathname) || items.has(url.href)) return;
    const filename = url.pathname.split('/').pop();
    items.set(url.href, {
      id: 'site:' + url.href, url: url.href,
      title: (label || (filename?.includes('.') ? filename : title)).trim().slice(0, 100),
      kind: 'Da un sito', site: new URL(scan.origin).hostname, sourcePage: title, referer: page.href
    });
  }

  if (direct) collect(page.href);
  let feed;
  if (html.trimStart().startsWith('{')) {
    try { feed = JSON.parse(html); } catch (error) { }
  }
  if (scan.current.archive && Array.isArray(feed?.data) && Number.isSafeInteger(feed.total)
      && Number.isSafeInteger(feed.current_page) && Number.isSafeInteger(feed.per_page) && feed.per_page > 0) {
    return archiveCatalog(feed.data, address, feed.total, new URL(address), feed.current_page, feed.per_page);
  }
  if (feed) {
    for (const key of ['series', 'movies', 'other', 'next']) {
      const url = typeof feed[key] === 'string' && videoAddress(feed[key], page);
      if (url) links.push({address: url.href, priority: true, explicit: true});
    }
    for (const entry of Array.isArray(feed.items) ? feed.items : []) {
      if (!entry || typeof entry !== 'object') continue;
      const label = typeof entry.title === 'string' ? entry.title : '';
      const paths = typeof entry.links === 'string' ? entry.links.split(',') : [];
      if (typeof entry.url === 'string' && paths.length === 0) paths.push(entry.url);
      for (const path of paths) {
        const url = videoAddress(path.trim(), page);
        if (!url) continue;
        if (videoPath.test(url.pathname)) { collect(url.href, label); break; }
        links.push({address: url.href, priority: true, explicit: true, title: label});
      }
    }
    return {title, items: [...items.values()], links, render: false};
  }
  for (const line of html.split(/\r?\n/)) {
    const episode = line.match(/^\s*(\d{1,3}x\d{1,3})\s+-\s+(https:\/\/[^<]+)$/i);
    if (!episode) continue;
    for (const path of episode[2].split(',')) {
      const url = videoAddress(path.trim(), page);
      if (!url) continue;
      const label = scan.current.title || title;
      if (videoPath.test(url.pathname)) { collect(url.href, label + ' · ' + episode[1]); break; }
      links.push({address: url.href, priority: true, explicit: true, title: label + ' · ' + episode[1]});
    }
  }
  nodes.querySelectorAll('video').forEach(element => {
    const sources = [element, ...element.querySelectorAll('source[src],source[data-src]')];
    for (const source of sources) {
      const url = videoAddress(source.getAttribute('src') || source.getAttribute('data-src'), base);
      if (!url || /\.mpd$/i.test(url.pathname)) continue;
      collect(url.href, element.getAttribute('title') || element.getAttribute('aria-label'));
      break;
    }
  });
  nodes.querySelectorAll('meta[property^="og:video"],meta[name="twitter:player:stream"],link[itemprop="contentUrl"]').forEach(node => {
    const url = videoAddress(node.getAttribute('content') || node.getAttribute('href'), base);
    if (url && videoPath.test(url.pathname)) collect(url.href, title);
  });
  nodes.querySelectorAll('script[type="application/ld+json"]').forEach(script => {
    let data;
    try { data = JSON.parse(script.textContent); } catch (error) { return; }
    const pending = [data];
    while (pending.length) {
      const node = pending.pop();
      if (!node || typeof node !== 'object') continue;
      if ([node['@type']].flat().includes('VideoObject') && typeof node.contentUrl === 'string') {
        collect(node.contentUrl, typeof node.name === 'string' ? node.name : title);
      }
      for (const value of Object.values(node)) if (value && typeof value === 'object') pending.push(value);
    }
  });
  nodes.querySelectorAll('a[href],link[rel="next"][href],iframe[src]').forEach(node => {
    const url = videoAddress(node.getAttribute('href') || node.getAttribute('src'), base);
    if (!url) return;
    url.hash = '';
    if (videoPath.test(url.pathname)) {
      collect(url.href, node.textContent.trim());
    } else if (node.matches('iframe[src]') && (page.origin === scan.origin || scan.current.player)) {
      links.push({address: url.href, referer: page.href, priority: true, explicit: true, player: scan.current.player,
        playerContext: scan.current.playerContext || page.href, title: node.getAttribute('title') || scan.current.title || title});
    } else if (page.origin === scan.origin && url.origin === page.origin &&
               !/\.(?!html?$|php$|aspx?$|jsp$)[a-z0-9]{2,6}$/i.test(url.pathname) &&
               !/(?:^|\/)(?:login|logout|signout|register|account|cart|checkout)(?:\/|$)/i.test(url.pathname)) {
      const priority = node.matches('link[rel="next"], iframe, main a, article a') ||
        /(?:video|watch|film|episod|serie|stagion|season|\/play)/i.test(url.pathname);
      links.push({address: url.href, referer: page.href, priority});
    }
  });
  return {title, items: [...items.values()], links,
    render: !direct && nodes.querySelector('script:not([type]),script[type="module"],video,iframe') !== null};
}

function extractRendered(data, address) {
  let page;
  try { page = JSON.parse(data); } catch (error) { return {title: address, items: [], links: []}; }
  if (typeof page.dataPage === 'string' && !scan.contextTried) {
    const holder = document.createElement('div');
    holder.setAttribute('data-page', page.dataPage);
    const fragment = document.createDocumentFragment();
    fragment.append(holder);
    for (const link of page.links || []) {
      if (!link?.url) continue;
      const anchor = document.createElement('a');
      anchor.setAttribute('href', link.url);
      anchor.textContent = link.title || '';
      fragment.append(anchor);
    }
    const embedded = embeddedCatalog(fragment, address);
    if (embedded) return embedded;
  }
  const title = scan.current.title || page.title || new URL(address).pathname;
  const items = new Map();
  const links = [];
  function collect(value, label, referer) {
    const url = videoAddress(value, address);
    if (!url || /\.mpd$/i.test(url.pathname) || items.has(url.href)) return;
    items.set(url.href, {id:'site:' + url.href, url:url.href, title:(label || title).slice(0, 100),
      kind:'Da un sito', site:new URL(scan.origin || address).hostname, sourcePage:title, referer: referer || address});
  }
  if (page.masterPlaylist?.url) {
    const masterUrl = buildMasterPlaylistUrl(page.masterPlaylist.url, page.masterPlaylist.params, page.masterPlaylist.fhd, address);
    if (masterUrl) collect(masterUrl, title, address);
  }
  for (const media of page.media || []) collect(media.url, scan.current.title || media.title, address);
  const foundDomVideo = items.size > 0;
  const referers = page.resourceReferers && typeof page.resourceReferers === 'object' ? page.resourceReferers : {};
  for (const resource of page.resources || []) {
    if (!foundDomVideo || /\.m3u8(?:[?#]|$)/i.test(resource) || /\/(?:playlist|hls|manifest|master)(?:\/|$)/i.test(resource)) {
      collect(resource, title, referers[resource] || address);
    }
  }
  for (const link of page.links || []) {
    const url = videoAddress(link.url, address);
    if (!url) continue;
    url.hash = '';
    if (videoPath.test(url.pathname)) collect(url.href, link.title, address);
    else if (url.origin === scan.origin && !/\.[a-z0-9]{2,6}$/i.test(url.pathname)
             && !/(?:^|\/)(?:login|logout|signout|register|account|cart|checkout)(?:\/|$)/i.test(url.pathname)) {
      links.push({address: url.href, referer: address, priority: /(?:video|watch|film|episod|serie|stagion|season|\/play)/i.test(url.pathname)});
    }
  }
  return {title, items: [...items.values()], links};
}

function saveItems(items, append = false) {
  const known = new Set(state.added.map(item => item.url));
  const fresh = items.filter(item => !known.has(item.url));
  if (!fresh.length) return 0;
  if (append) state.added.push(...fresh);
  else state.added.unshift(...fresh);
  save();
  render();
  return fresh.length;
}

function displayGroup(title, items) {
  const group = document.createElement('details');
  const summary = document.createElement('summary');
  const list = document.createElement('ul');
  summary.textContent = `${title} · ${items.length}`;
  group.open = !siteResults.firstChild;
  for (const item of items) {
    const row = document.createElement('li');
    const play = document.createElement('button');
    play.textContent = (item.mode === 'page' ? '' : '▶ ') + item.title;
    play.onclick = () => openVideo(state.added.find(saved => saved.url === item.url) || item);
    const add = document.createElement('button');
    add.textContent = 'Salva';
    add.dataset.video = item.url;
    add.onclick = () => { saveItems([item]); updateSaveButtons(); };
    row.append(play, add);
    list.append(row);
  }
  group.append(summary, list);
  siteResults.append(group);
  updateSaveButtons();
}

function updateSaveButtons() {
  const known = new Set([...state.added.map(item => item.url), ...importedCatalog.keys()]);
  const buttons = [...siteResults.querySelectorAll('[data-video]')];
  for (const button of buttons) {
    button.disabled = known.has(button.dataset.video);
    button.textContent = button.disabled ? 'Salvato' : 'Salva';
  }
  saveAll.hidden = !buttons.some(button => !button.disabled);
}

function nextPage() {
  if (!scan || (!siteDialog.open && !scan.auto)) return;
  if (scan.visited >= scan.limit || !scan.queue.length) {
    const found = scan.items.size;
    const failed = scan.errors > 0 ? ` · ${scan.errors} pagine non lette` : '';
    const limited = scan.queue.length ? ` · limite di ${scan.limit} pagine raggiunto` : '';
    const hasCatalog = [...scan.items.values()].some(item => item.mode === 'page');
    const message = scan.unavailable && !found ? 'Il sito offre questo titolo solo tramite il suo lettore. Nessun flusso diretto disponibile' :
      found ? `${found} ${hasCatalog ? (scan.detail ? 'titoli trovati' : 'titoli disponibili nel catalogo') : 'video trovati'}` : 'Nessun video disponibile trovato';
    const publicBound = scan.publicBound ? ' · completato l’archivio offerto dall’interfaccia pubblica' : '';
    siteStatus.textContent = scan.interruption || (scan.visited === 1 && scan.firstError
      ? scan.firstError : `${message}${scan.auto ? publicBound : ` · ${scan.visited} pagine esplorate`}${failed}${limited}.`);
    $('#site-submit').disabled = false;
    stopScan.hidden = true;
    if (scan.auto) {
      catalogStatus.textContent = siteStatus.textContent;
      scan.finished = true;
    }
    if (scan.detail && found === 1 && !scan.startedPlayer) {
      const item = scan.items.values().next().value;
      if (item.mode !== 'page' && item.mode !== 'embed') {
        scan.startedPlayer = true;
        openVideo(item);
      }
    }
    return;
  }
  scan.current = scan.queue.shift();
  scan.id = ++requestId;
  scan.html = '';
  scan.visited++;
  siteStatus.textContent = scan.auto ? `Importazione del catalogo · ${scan.items.size} titoli salvati…` :
    `Ricerca nella fonte · ${scan.items.size} risultati…`;
  const ref = scan.current.referer || '';
  if (scan.current.archive && window.LumaSites.scanArchive) window.LumaSites.scanArchive(scan.current.address, scan.id, ref);
  else window.LumaSites.scan(scan.current.address, scan.id, ref);
}

window.siteChunk = (id, html) => {
  const pending = pendingFetches.get(id);
  if (pending) { pending.html += html; return; }
  if (scan && scan.id === id && (siteDialog.open || scan.auto)) scan.html += html;
};

window.receiveSite = async (id, address, error, direct, code = 0, retryAfter = 0) => {
  const nativeBody = window.LumaSites?.takePayload ? window.LumaSites.takePayload(id) : '';
  const pending = pendingFetches.get(id);
  if (pending) {
    pendingFetches.delete(id);
    pending.resolve({address, html: nativeBody || pending.html, error, direct, code, retryAfter});
    return;
  }
  if (!scan || scan.id !== id || (!siteDialog.open && !scan.auto)) return;
  const active = scan;
  const html = nativeBody || scan.html || '';
  scan.html = '';
  scan.id = 0;
  const resolved = videoAddress(address);
  const rendered = scan.rendering;
  scan.rendering = false;
  const expectedOrigin = new URL(scan.current.address).origin;
  if (error || !resolved || (scan.origin && resolved.origin !== scan.origin
                             && !scan.current.player
                             && (!scan.current.explicit || resolved.origin !== expectedOrigin))) {
    if (scan.auto && error && (code === 0 || code === 408 || code === 429 || code >= 500)) {
      const attempts = (scan.current.attempts || 0) + 1;
      if (attempts <= 3) {
        scan.current.attempts = attempts;
        scan.queue.unshift(scan.current);
        scan.visited--;
        const delay = Math.max(retryAfter, 2 ** attempts);
        siteStatus.textContent = `Il sito ha interrotto la risposta. Nuovo tentativo tra ${delay} secondi…`;
        catalogStatus.textContent = siteStatus.textContent;
        setTimeout(() => { if (scan === active && !scan.id && !scan.finished) nextPage(); }, delay * 1000);
        return;
      }
    }
    scan.errors++;
    if (scan.visited === 1) scan.firstError = error || 'Il sito ha reindirizzato fuori dal catalogo.';
    if (scan.current.player && code === 403) {
      scan.interruption = 'Il server del video ha rifiutato la richiesta diretta (HTTP 403). La riproduzione non è stata avviata.';
      scan.queue.length = 0;
      if (scan.current.playerContext && !scan.contextTried && window.LumaSites.renderPage) {
        scan.contextTried = true;
        scan.rendering = true;
        scan.current.address = scan.current.playerContext;
        scan.id = ++requestId;
        siteStatus.textContent = 'Cerco il flusso nella pagina originale…';
        window.LumaSites.renderPage(scan.current.playerContext, scan.id, scan.current.referer || '');
        return;
      }
    } else if (code === 403 && !rendered && !scan.current.renderTried && !scan.auto && window.LumaSites.renderPage) {
      scan.errors--;
      if (scan.visited === 1) scan.firstError = '';
      scan.current.renderTried = true;
      scan.rendering = true;
      scan.id = ++requestId;
      siteStatus.textContent = 'Caricamento della pagina…';
      window.LumaSites.renderPage(scan.current.address, scan.id, scan.current.referer || '');
      return;
    }
    if (scan.auto) {
      scan.interruption = `Importazione interrotta dopo ${scan.items.size} titoli. ${error || 'Risposta del sito non valida.'}`;
      scan.queue.length = 0;
    }
  } else {
    if (!scan.origin) scan.origin = resolved.origin;
    scan.seen.add(resolved.href);
    const page = rendered ? extractRendered(html, resolved.href) : extractPage(html, resolved.href, direct);
    if (rendered && scan.contextTried) {
      if (page.items.length && window.LumaSites.verifyMedia) {
        scan.candidates = page.items.filter(item => item.url.length < 3800).slice(0, 8);
        scan.id = ++requestId;
        siteStatus.textContent = 'Verifico se il flusso può essere riprodotto in Luma…';
        window.LumaSites.verifyMedia(JSON.stringify(scan.candidates.map(item => item.url)), scan.id,
          scan.candidates[0]?.referer || scan.current.referer || '');
        return;
      }
      nextPage();
      return;
    }
    if (page.unavailable) scan.unavailable = true;
    if (page.publicBound) scan.publicBound = true;
    const newItems = page.items.filter(item => !scan.items.has(item.url));
    for (const item of newItems) scan.items.set(item.url, item);
    const priority = [];
    for (const link of page.links) {
      if (scan.seen.has(link.address)) continue;
      scan.seen.add(link.address);
      if (link.priority) priority.push(link);
      else scan.queue.push(link);
    }
    scan.queue.unshift(...priority);
    if (page.batch && !scan.detail) {
      if (scan.origin && state.primarySite !== scan.origin) {
        state.primarySite = scan.origin;
        save();
      }
      scan.limit = Infinity;
      scan.auto = true;
      stopScan.hidden = false;
      catalogStatus.hidden = false;
      try {
        if (newItems.length) await storeCatalogBatch(newItems);
      } catch (error) {
        if (scan !== active) return;
        scan.interruption = 'Importazione interrotta. Non è stato possibile salvare il catalogo sul dispositivo.';
        scan.queue.length = 0;
      }
      if (scan !== active || scan.finished) return;
      if (newItems.length && !scan.interruption) {
        if (!siteResults.firstChild && siteDialog.open) displayGroup(page.title, newItems);
        const total = page.total ? ` · circa ${page.total} nell’archivio` : '';
        catalogStatus.textContent = `${scan.items.size} titoli importati${total}`;
        siteStatus.textContent = catalogStatus.textContent;
        if (scan.visited <= 2 || scan.visited % 4 === 0 || !scan.queue.length) render();
      }
      scan.emptyPages = newItems.length ? 0 : (scan.emptyPages || 0) + 1;
      if (scan.emptyPages >= 2 && scan.queue.length) {
        scan.interruption = `Importazione interrotta dopo ${scan.items.size} titoli. Il sito ripete la stessa pagina.`;
        scan.queue.length = 0;
      }
    } else if (newItems.length) {
      displayGroup(page.title, newItems);
    }
    if (!rendered && !newItems.length && page.render && !page.links.some(link => link.player)
        && scan.renderCount < scan.renderLimit && window.LumaSites?.renderPage) {
      scan.renderCount++;
      scan.rendering = true;
      scan.id = ++requestId;
      siteStatus.textContent = `Analisi del lettore · ${scan.items.size} video trovati…`;
      window.LumaSites.renderPage(resolved.href, scan.id, scan.current.referer || '');
      return;
    }
  }
  if (scan.auto && scan.queue.length) {
    setTimeout(() => { if (scan === active && !scan.id) nextPage(); }, scan.visited === 1 ? 450 : 10);
  } else {
    if (scan.auto) render();
    nextPage();
  }
};

window.receiveMedia = (id, address) => {
  if (!scan || scan.id !== id || !siteDialog.open) return;
  scan.id = 0;
  const media = scan.candidates?.find(item => item.url === address);
  if (media) {
    scan.interruption = '';
    scan.errors = 0;
    scan.items.set(media.url, media);
    displayGroup(media.sourcePage, [media]);
  }
  nextPage();
};

function openCatalogEntry(item) {
  if (!window.LumaSites) return;
  if (scan?.auto && !scan.finished) {
    if (scan.id && scan.current) scan.queue.unshift(scan.current);
    scan.id = 0;
    pausedCatalog = scan;
  }
  if (!siteDialog.open) siteDialog.showModal();
  siteForm.elements.address.value = item.url;
  startScan(new URL(item.url), true);
}

$('#site-open').onclick = () => { if (typeof renderConnectedSites === 'function') renderConnectedSites(); siteDialog.showModal(); };
$('#site-close').onclick = () => siteDialog.close();
siteDialog.onclose = () => {
  if (pausedCatalog) {
    scan = pausedCatalog;
    pausedCatalog = null;
    nextPage();
    return;
  }
  if (scan?.auto && !scan.finished) return;
  window.LumaSites?.stopRendering?.();
  scan = null;
  $('#site-submit').disabled = false;
  siteStatus.textContent = '';
  siteResults.replaceChildren();
  saveAll.hidden = true;
  stopScan.hidden = true;
};
stopScan.onclick = () => {
  if (!scan?.auto) return;
  scan.id = 0;
  scan.queue.length = 0;
  scan.interruption = `Importazione fermata. ${scan.items.size} titoli elaborati.`;
  nextPage();
};
saveAll.onclick = () => {
  if (!scan) return;
  const saved = saveItems([...scan.items.values()]);
  updateSaveButtons();
  if (!$('#site-submit').disabled) siteStatus.textContent = `${saved} video aggiunti al catalogo.`;
};
siteForm.oninput = () => siteForm.elements.address.setCustomValidity('');
siteForm.onsubmit = async event => {
  event.preventDefault();
  const entered = siteForm.elements.address.value.trim();
  const siteAddress = /^[\w.-]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(entered) ? 'https://' + entered : entered;
  const link = videoAddress(siteAddress);
  if (!link) {
    siteForm.elements.address.setCustomValidity('Inserisci un link HTTPS valido.');
    siteForm.elements.address.reportValidity();
    return;
  }
  if (!videoPath.test(link.pathname) && window.LumaSites?.takePayload) {
    siteStatus.textContent = 'Importazione veloce in corso…';
    $('#site-submit').disabled = true;
    const ok = await fastSyncSite(link.href, {
      mode: 'full',
      onHomeReady: () => {
        $('#site-submit').disabled = false;
        if (siteDialog.open) siteDialog.close();
      }
    });
    $('#site-submit').disabled = false;
    if (ok) return;
  }
  startScan(link, false);
};

function startScan(link, detail) {
  link.hash = '';
  siteResults.replaceChildren();
  saveAll.hidden = true;
  stopScan.hidden = true;
  scan = {queue: [{address: link.href}], seen: new Set([link.href]), items: new Map(),
    visited: 0, errors: 0, limit: detail ? 8 : pageLimit, renderCount: 0, renderLimit: 12, detail};
  if (videoPath.test(link.pathname)) {
    scan.current = scan.queue.shift();
    scan.visited = 1;
    scan.id = ++requestId;
    window.receiveSite(scan.id, link.href, '', true);
  } else if (window.LumaSites) {
    $('#site-submit').disabled = true;
    nextPage();
  } else {
    siteStatus.textContent = 'La scansione del sito è disponibile nell’app Android.';
  }
}
