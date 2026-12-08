'use strict';

const publicArchivePages = 17;

function resolveCdnUrl(propsCdn, page) {
  const host = page.hostname;
  if (typeof propsCdn === 'string' && propsCdn) {
    const valid = videoAddress(propsCdn, page);
    if (valid) {
      if (scan) scan.cdnUrl = valid.origin;
      if (!state.siteCdn) state.siteCdn = {};
      if (state.siteCdn[host] !== valid.origin) {
        state.siteCdn[host] = valid.origin;
        save();
      }
      return valid.origin;
    }
  }
  if (scan?.cdnUrl) return scan.cdnUrl;
  if (state.siteCdn?.[host]) return state.siteCdn[host];
  return 'https://cdn.' + host.replace(/^www\./, '');
}

function pickImage(images, cdnUrl, preferredTypes) {
  if (!Array.isArray(images) || !cdnUrl) return '';
  const base = cdnUrl.replace(/\/+$/, '');
  for (const type of preferredTypes) {
    const found = images.find(img => img && img.type === type && typeof img.filename === 'string' && img.filename);
    if (found) return `${base}/images/${found.filename}`;
  }
  const any = images.find(img => img && typeof img.filename === 'string' && img.filename);
  return any ? `${base}/images/${any.filename}` : '';
}

function buildCatalogEntry(entry, page, cdnUrl, extra = {}) {
  if (!entry || !/^\d+$/.test(String(entry.id)) || typeof entry.name !== 'string'
      || typeof entry.slug !== 'string' || !/^[a-z0-9-]+$/i.test(entry.slug)) return null;
  const locale = page.pathname.match(/^\/([a-z]{2})(?=\/)/i)?.[1] || 'it';
  const url = new URL(`/${locale}/titles/${entry.id}-${entry.slug}`, page).href;
  const site = extra.site || new URL(scan?.origin || page.origin).hostname;
  const kind = entry.type === 'tv' ? 'Serie' : entry.type === 'movie' ? 'Film' : 'Titolo';
  const image = pickImage(entry.images, cdnUrl, ['poster', 'cover_mobile', 'cover', 'background']);
  const backdrop = pickImage(entry.images, cdnUrl, ['background', 'cover', 'cover_mobile', 'poster']);
  return {
    id: 'site:' + url,
    titleId: Number(entry.id),
    slug: entry.slug,
    url,
    title: entry.name,
    kind,
    type: entry.type || '',
    mode: 'page',
    site,
    sourcePage: extra.sourcePage || 'Archivio',
    image,
    backdrop,
    score: entry.score ? String(entry.score) : '',
    year: typeof entry.last_air_date === 'string' ? entry.last_air_date.slice(0, 4) : '',
    seasonsCount: Number(entry.seasons_count) || 0,
    categories: extra.categories || [],
    rank: extra.rank || 0
  };
}

function archiveCatalog(entries, address, total, route, current, pageSize, propsCdn) {
  const page = new URL(address);
  const locale = page.pathname.match(/^\/([a-z]{2})(?=\/)/i)?.[1];
  const cdnUrl = resolveCdnUrl(propsCdn, page);
  const items = [];
  const links = [];
  for (const entry of entries) {
    const built = buildCatalogEntry(entry, page, cdnUrl, {sourcePage: 'Archivio'});
    if (built) items.push(built);
  }
  const accessible = Math.min(total, publicArchivePages * pageSize);
  if (route && route.origin === page.origin && route.pathname === page.pathname &&
      current < publicArchivePages && current * pageSize < total) {
    route.search = page.search;
    if (locale) route.searchParams.set('lang', locale);
    route.searchParams.set('page', String(current + 1));
    links.push({address:route.href, referer:page.href, priority:true, archive:true});
  }
  return {title:'Archivio', items, links, render:false, batch:true, total:accessible,
    publicBound: total > accessible && current === publicArchivePages};
}

function decodeHtmlAttr(raw) {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function recordInertiaVersion(doc, address) {
  if (!doc || typeof doc.version !== 'string' || !doc.version || !address) return;
  try {
    const host = new URL(address).hostname;
    if (!state.inertiaVersion) state.inertiaVersion = {};
    if (state.inertiaVersion[host] !== doc.version) {
      state.inertiaVersion[host] = doc.version;
      save();
    }
  } catch (e) {}
}

function parseDataPage(htmlOrNodes, address = '') {
  let doc = null;
  if (typeof htmlOrNodes === 'string') {
    const trimmed = htmlOrNodes.trimStart();
    if (trimmed.startsWith('{')) {
      try { doc = JSON.parse(trimmed); } catch (e) { return null; }
    } else {
      const marker = 'data-page="';
      const idx = htmlOrNodes.indexOf(marker);
      if (idx >= 0) {
        const start = idx + marker.length;
        const end = htmlOrNodes.indexOf('"', start);
        if (end > start) {
          try { doc = JSON.parse(decodeHtmlAttr(htmlOrNodes.slice(start, end))); } catch (e) {}
        }
      }
      if (!doc) {
        const template = document.createElement('template');
        template.innerHTML = htmlOrNodes;
        const raw = template.content.querySelector('[data-page]')?.getAttribute('data-page') || '';
        if (raw) { try { doc = JSON.parse(raw); } catch (e) {} }
      }
    }
  } else if (htmlOrNodes) {
    const raw = htmlOrNodes.querySelector('[data-page]')?.getAttribute('data-page') || '';
    if (raw) { try { doc = JSON.parse(raw); } catch (e) {} }
  }
  if (doc && address) recordInertiaVersion(doc, address);
  return doc;
}

function embeddedCatalog(nodes, address) {
  const documentData = parseDataPage(nodes, address);
  const props = documentData?.props;
  if (!props || typeof documentData.component !== 'string') return null;
  const page = new URL(address);
  const cdnUrl = resolveCdnUrl(props.cdn_url, page);
  if (!scan.detail && documentData.component === 'Titles/Browse' && Array.isArray(props.titles)
      && Number.isSafeInteger(props.totalCount)) {
    const route = typeof props.browseMoreApiRoute === 'string' && videoAddress(props.browseMoreApiRoute, page);
    const current = Number(page.searchParams.get('page') || 1);
    if (Number.isSafeInteger(current) && current > 0) {
      return archiveCatalog(props.titles, address, props.totalCount, route, current, 60, props.cdn_url);
    }
  }
  const title = props.title?.name || nodes.querySelector('title')?.textContent.trim() || page.hostname;
  const site = new URL(scan.origin).hostname;
  function item(url, name, kind, mode) {
    return {id: 'site:' + url, url, title: name, kind, mode, site, sourcePage: title};
  }
  if (documentData.component === 'Titles/Watch') {
    const episode = props.episode;
    const name = episode?.number ? `${title} · Episodio ${episode.number}` : title;
    if (!props.redirectToLogin && typeof props.videoUrl === 'string') {
      const source = videoAddress(props.videoUrl, page);
      if (source && videoPath.test(source.pathname)) {
        return {title, items:[item(source.href, name, 'Video', 'direct')], links:[], render:false};
      }
    }
    if (!props.embedUrl && !props.redirectToLogin) return null;
    const player = typeof props.embedUrl === 'string' && videoAddress(props.embedUrl, page);
    if (props.redirectToLogin || !player) {
      return {title, items:[], links:[], render:false, unavailable:true};
    }
    return {title, items:[], links:[{address:player.href, referer:page.href, priority:true, explicit:true, player:true,
      playerContext:player.origin === page.origin ? player.href : page.href, title:name}], render:false};
  }
  const metadata = new Map();
  const entries = new Map();
  function mergeEntry(built) {
    if (!built) return;
    const prev = entries.get(built.url);
    if (!prev) {
      entries.set(built.url, built);
      return;
    }
    prev.categories = Array.from(new Set([...(prev.categories || []), ...(built.categories || [])]));
    if (!prev.rank && built.rank) prev.rank = built.rank;
    if (!prev.image && built.image) prev.image = built.image;
    if (!prev.backdrop && built.backdrop) prev.backdrop = built.backdrop;
  }
  for (const slider of Array.isArray(props.sliders) ? props.sliders : []) {
    const catLabel = typeof slider?.label === 'string' && slider.label.trim() ? slider.label.trim() : '';
    const isTop10 = slider?.name === 'top10';
    const list = Array.isArray(slider?.titles) ? slider.titles : [];
    list.forEach((entry, index) => {
      if (entry?.id && typeof entry.name === 'string') metadata.set(String(entry.id), entry);
      if (!scan.detail) {
        const built = buildCatalogEntry(entry, page, cdnUrl, {
          site,
          sourcePage: catLabel || title,
          categories: catLabel ? [catLabel] : [],
          rank: isTop10 ? index + 1 : 0
        });
        mergeEntry(built);
      }
    });
  }
  for (const entry of Array.isArray(props.titles) ? props.titles : []) {
    if (entry?.id && typeof entry.name === 'string') metadata.set(String(entry.id), entry);
    if (!scan.detail) mergeEntry(buildCatalogEntry(entry, page, cdnUrl, {site, sourcePage: title}));
  }
  if (props.title?.id) metadata.set(String(props.title.id), props.title);
  const links = [];
  for (const anchor of nodes.querySelectorAll('a[href]')) {
    const url = videoAddress(anchor.getAttribute('href'), page);
    if (!url || url.origin !== page.origin) continue;
    if (!scan.detail && !url.search && /^\/(?:[a-z]{2}\/)?archive\/?$/i.test(url.pathname)) {
      links.push({address: url.href, referer: page.href, priority: true});
    }
    const match = url.pathname.match(/^\/(?:[a-z]{2}\/)?(watch|titles)\/(\d+)(?:[-/]|$)/i);
    if (!match) continue;
    const [, route, id] = match;
    const entry = metadata.get(id);
    const label = anchor.textContent.trim().replace(/\s+/g, ' ');
    if (scan.detail && route === 'watch') {
      links.push({address:url.href, referer:page.href, priority:true, explicit:true});
    } else if (!scan.detail && route === 'titles' && (entry?.name || label)) {
      if (entry) {
        mergeEntry(buildCatalogEntry(entry, page, cdnUrl, {site, sourcePage: title}));
      } else if (!entries.has(url.href)) {
        entries.set(url.href, item(url.href, label, 'Titolo', 'page'));
      }
    }
  }
  if (!entries.size && !links.length) return null;
  return {title, items:[...entries.values()], links, render:false, batch: entries.size > 0,
    total: Number.isSafeInteger(props.totalCount) ? props.totalCount : 0};
}

function parseTitleDetail(html, address) {
  const documentData = parseDataPage(html, address);
  if (documentData?.component === 'Anime') return parseAnimeUnityDetail(documentData, address);
  const props = documentData?.props;
  if (!props?.title) return null;
  const page = new URL(address);
  const cdnUrl = resolveCdnUrl(props.cdn_url, page);
  const t = props.title;
  const locale = page.pathname.match(/^\/([a-z]{2})(?=\/)/i)?.[1] || 'it';
  const loaded = props.loadedSeason || null;
  const seasons = Array.isArray(t.seasons)
    ? t.seasons.map(s => ({
        id: s.id,
        number: Number(s.number),
        name: s.name || '',
        episodesCount: Number(s.episodes_count) || 0
      })).sort((a, b) => a.number - b.number)
    : [];
  const episodes = Array.isArray(loaded?.episodes)
    ? loaded.episodes.map(ep => ({
        id: ep.id,
        number: Number(ep.number),
        name: ep.name || `Episodio ${ep.number}`,
        plot: ep.plot || '',
        duration: Number(ep.duration) || 0,
        image: pickImage(ep.images, cdnUrl, ['cover', 'background', 'poster'])
      })).sort((a, b) => a.number - b.number)
    : [];
  const related = [];
  const relatedSeen = new Set([Number(t.id)]);
  for (const slider of Array.isArray(props.sliders) ? props.sliders : []) {
    if (slider?.name !== 'related' && related.length >= 16) continue;
    for (const entry of Array.isArray(slider?.titles) ? slider.titles : []) {
      if (!entry?.id || relatedSeen.has(Number(entry.id))) continue;
      const built = buildCatalogEntry(entry, page, cdnUrl, {site: page.hostname, sourcePage: 'Correlati'});
      if (built) {
        relatedSeen.add(Number(entry.id));
        related.push(built);
        if (related.length >= 18) break;
      }
    }
    if (related.length >= 18) break;
  }
  return {
    id: Number(t.id),
    slug: t.slug || '',
    name: t.name || '',
    type: t.type || (seasons.length ? 'tv' : 'movie'),
    plot: t.plot || '',
    score: t.score ? String(t.score) : '',
    year: typeof t.last_air_date === 'string' ? t.last_air_date.slice(0, 4) : '',
    runtime: Number(t.runtime) || 0,
    quality: t.quality || '',
    genres: Array.isArray(t.genres) ? t.genres.map(g => g?.name).filter(Boolean) : [],
    image: pickImage(t.images, cdnUrl, ['poster', 'cover_mobile', 'cover', 'background']),
    backdrop: pickImage(t.images, cdnUrl, ['background', 'cover', 'cover_mobile', 'poster']),
    seasons,
    loadedSeasonNumber: Number(loaded?.number) || (seasons[0]?.number || 1),
    episodes,
    related,
    watchUrl: new URL(`/${locale}/watch/${t.id}`, page).href,
    baseUrl: new URL(`/${locale}/titles/${t.id}-${t.slug}`, page).href
  };
}

function parseSeasonEpisodes(html, address, existingDetail) {
  const doc = parseDataPage(html, address);
  const loaded = doc?.props?.loadedSeason;
  if (!loaded || !Array.isArray(loaded.episodes)) return null;
  const page = new URL(address);
  const cdnUrl = resolveCdnUrl(doc?.props?.cdn_url, page);
  const episodes = loaded.episodes.map(ep => ({
    id: ep.id,
    number: Number(ep.number),
    name: ep.name || `Episodio ${ep.number}`,
    plot: ep.plot || '',
    duration: Number(ep.duration) || 0,
    image: pickImage(ep.images, cdnUrl, ['cover', 'background', 'poster'])
  })).sort((a, b) => a.number - b.number);
  return {
    ...existingDetail,
    loadedSeasonNumber: Number(loaded.number) || existingDetail.loadedSeasonNumber,
    episodes
  };
}

function parseHomeCatalog(html, address) {
  const documentData = parseDataPage(html, address);
  const auHome = parseAnimeUnityHome(documentData, address);
  if (auHome) return auHome;
  if (!documentData) {
    const asHome = parseAnimeSaturnHome(html, address);
    if (asHome) return asHome;
    const auAtHome = parseAnimeUnityAtHome(html, address);
    if (auAtHome) return auAtHome;
  }
  const props = documentData?.props;
  if (!props) return null;
  const page = new URL(address);
  const cdnUrl = resolveCdnUrl(props.cdn_url, page);
  const entries = new Map();
  function merge(built) {
    if (!built) return;
    const prev = entries.get(built.url);
    if (!prev) { entries.set(built.url, built); return; }
    prev.categories = Array.from(new Set([...(prev.categories || []), ...(built.categories || [])]));
    if (!prev.rank && built.rank) prev.rank = built.rank;
    if (!prev.image && built.image) prev.image = built.image;
    if (!prev.backdrop && built.backdrop) prev.backdrop = built.backdrop;
  }
  for (const slider of Array.isArray(props.sliders) ? props.sliders : []) {
    const catLabel = typeof slider?.label === 'string' && slider.label.trim() ? slider.label.trim() : '';
    const isTop10 = slider?.name === 'top10';
    (Array.isArray(slider?.titles) ? slider.titles : []).forEach((entry, idx) => {
      merge(buildCatalogEntry(entry, page, cdnUrl, {
        site: page.hostname,
        sourcePage: catLabel || page.hostname,
        categories: catLabel ? [catLabel] : [],
        rank: isTop10 ? idx + 1 : 0
      }));
    });
  }
  for (const entry of Array.isArray(props.titles) ? props.titles : []) {
    merge(buildCatalogEntry(entry, page, cdnUrl, {site: page.hostname, sourcePage: page.hostname}));
  }
  const locale = page.pathname.match(/^\/([a-z]{2})(?=\/)/i)?.[1] || 'it';
  const archiveUrl = new URL(`/${locale}/archive`, page).href;
  return {items: [...entries.values()], archiveUrl, cdnUrl, origin: page.origin, locale};
}

function parseSearchPage(html, address) {
  const documentData = parseDataPage(html, address);
  const props = documentData?.props;
  if (!props) return [];
  if (documentData.component === 'Archive' && props.animes) {
    return parseAnimeUnityArchiveList(props.animes, address, 'Ricerca');
  }
  if (!Array.isArray(props.titles)) return [];
  const page = new URL(address);
  const cdnUrl = resolveCdnUrl(props.cdn_url, page);
  const items = [];
  for (const entry of props.titles) {
    const built = buildCatalogEntry(entry, page, cdnUrl, {site: page.hostname, sourcePage: 'Ricerca'});
    if (built) items.push(built);
  }
  return items;
}

/* --- AnimeUnity (Inertia.js) Adapter --- */
function pickAnimeUnityImage(entry, mode) {
  const v = entry?.image_variants;
  const imgs = entry?.images;
  if (mode === 'backdrop') {
    return v?.banner?.['1900'] || v?.banner?.['640'] || v?.cover?.['640'] || imgs?.banner || imgs?.cover || v?.poster?.['460'] || imgs?.poster || '';
  }
  return v?.poster?.['384'] || v?.poster?.['240'] || v?.poster?.['460'] || imgs?.poster || v?.cover?.['640'] || imgs?.cover || '';
}

function buildAnimeUnityEntry(entry, page, extra = {}) {
  if (!entry || !/^\d+$/.test(String(entry.id)) || typeof entry.slug !== 'string' || !entry.slug) return null;
  const name = entry.title_it || entry.title || entry.title_eng || '';
  if (!name) return null;
  const url = new URL(`/anime/${entry.id}-${entry.slug}`, page).href;
  return {
    id: 'site:' + url,
    titleId: Number(entry.id),
    slug: entry.slug,
    url,
    title: name,
    kind: 'Anime',
    type: 'anime',
    adapter: 'animeunity',
    mode: 'page',
    site: page.hostname,
    sourcePage: extra.sourcePage || 'Anime',
    image: pickAnimeUnityImage(entry, 'poster'),
    backdrop: pickAnimeUnityImage(entry, 'backdrop'),
    score: entry.score ? String(entry.score) : '',
    year: entry.year ? String(entry.year) : '',
    seasonsCount: 0,
    episodesCount: Number(entry.total_episodes) || 0,
    categories: extra.categories || [],
    rank: extra.rank || 0
  };
}

function parseAnimeUnityArchiveList(animesProp, address, sourcePage = 'Archivio') {
  const list = Array.isArray(animesProp) ? animesProp : (Array.isArray(animesProp?.data) ? animesProp.data : []);
  const page = new URL(address);
  const items = [];
  for (const entry of list) {
    const built = buildAnimeUnityEntry(entry, page, {sourcePage});
    if (built) items.push(built);
  }
  return items;
}

function parseAnimeUnityHome(doc, address) {
  const props = doc?.props;
  if (!props || doc.component !== 'Home' || (!props.carouselAnimes && !props.latestAnimes && !props.topAnimes)) return null;
  const page = new URL(address);
  const entries = new Map();
  function merge(built) {
    if (!built) return;
    const prev = entries.get(built.url);
    if (!prev) { entries.set(built.url, built); return; }
    prev.categories = Array.from(new Set([...(prev.categories || []), ...(built.categories || [])]));
    if (!prev.rank && built.rank) prev.rank = built.rank;
    if (!prev.image && built.image) prev.image = built.image;
    if (!prev.backdrop && built.backdrop) prev.backdrop = built.backdrop;
  }
  const topList = Array.isArray(props.topAnimes?.day) ? props.topAnimes.day
    : (Array.isArray(props.topAnimes?.week) ? props.topAnimes.week : (Array.isArray(props.topAnimes) ? props.topAnimes : []));
  topList.forEach((entry, idx) => {
    merge(buildAnimeUnityEntry(entry, page, {sourcePage: 'Top Anime', categories: ['Top Anime'], rank: idx < 10 ? idx + 1 : 0}));
  });
  for (const entry of Array.isArray(props.carouselAnimes) ? props.carouselAnimes : []) {
    merge(buildAnimeUnityEntry(entry, page, {sourcePage: 'In evidenza Anime', categories: ['Top Anime']}));
  }
  for (const entry of Array.isArray(props.latestAnimes) ? props.latestAnimes : []) {
    merge(buildAnimeUnityEntry(entry, page, {sourcePage: 'Nuovi Anime', categories: ['Nuovi Anime']}));
  }
  for (const epEntry of Array.isArray(props.latestEpisodes) ? props.latestEpisodes : []) {
    const anime = epEntry?.episode?.anime;
    if (anime) merge(buildAnimeUnityEntry(anime, page, {sourcePage: 'Nuovi Anime', categories: ['Nuovi Anime']}));
  }
  return {
    adapter: 'animeunity',
    items: [...entries.values()],
    archiveUrl: new URL('/archive', page).href,
    cdnUrl: '',
    origin: page.origin,
    locale: 'it'
  };
}

function mapAnimeUnityEpisodes(rawList, animeObj, baseUrl) {
  const fallbackImg = pickAnimeUnityImage(animeObj, 'backdrop') || pickAnimeUnityImage(animeObj, 'poster');
  const episodes = [];
  for (const ep of Array.isArray(rawList) ? rawList : []) {
    if (!ep) continue;
    const allVids = Array.isArray(ep.videos) ? ep.videos.filter(v => v && v.id) : [];
    const visible = allVids.filter(v => !v.is_hidden);
    const videos = visible.length ? visible : allVids;
    const jpn = videos.find(v => v.language === 'jpn') || videos[0] || null;
    const ita = videos.find(v => v.language === 'ita') || null;
    if (!jpn && !ita) continue;
    const primary = jpn || ita;
    const durMin = primary.runtime ? Math.max(1, Math.round(Number(primary.runtime) / 60)) : (Number(animeObj?.episode_runtime) || 0);
    episodes.push({
      id: ep.id,
      number: String(ep.number || episodes.length + 1),
      name: ep.is_filler ? `Episodio ${ep.number} (Filler)` : `Episodio ${ep.number}`,
      plot: '',
      duration: durMin,
      image: fallbackImg,
      videoIdJpn: jpn ? jpn.id : 0,
      videoIdIta: ita ? ita.id : 0,
      defaultVideoId: primary.id,
      episodeUrlBase: baseUrl
    });
  }
  return episodes;
}

function parseAnimeUnityDetail(doc, address) {
  const props = doc?.props;
  const a = props?.anime;
  if (!a || doc.component !== 'Anime') return null;
  const page = new URL(address);
  const baseUrl = new URL(`/anime/${a.id}-${a.slug}`, page).href;
  const le = props.loadedEpisodes || {};
  const tabSize = Number(le.tab_size) || 120;
  const totalEps = Number(le.total) || Number(a.total_episodes) || (Array.isArray(le.episodes) ? le.episodes.length : 0);
  const ranges = [];
  if (totalEps > 0) {
    for (let start = 1; start <= totalEps; start += tabSize) {
      const end = Math.min(totalEps, start + tabSize - 1);
      ranges.push({start, end, label: `Episodi ${start}–${end}`});
    }
  }
  const episodes = mapAnimeUnityEpisodes(le.episodes, a, baseUrl);
  const hasDub = episodes.some(e => e.videoIdIta > 0);
  const hasSub = episodes.some(e => e.videoIdJpn > 0);

  const related = [];
  const seenRel = new Set([Number(a.id)]);
  for (const list of [props.relatedAnimes, props.recommendedAnimes]) {
    for (const entry of Array.isArray(list) ? list : []) {
      if (!entry?.id || seenRel.has(Number(entry.id))) continue;
      const built = buildAnimeUnityEntry(entry, page, {sourcePage: 'Correlati'});
      if (built) {
        seenRel.add(Number(entry.id));
        related.push(built);
        if (related.length >= 18) break;
      }
    }
  }
  return {
    adapter: 'animeunity',
    id: Number(a.id),
    slug: a.slug || '',
    name: a.title_it || a.title || '',
    type: 'anime',
    plot: a.plot || '',
    score: a.score ? String(a.score) : '',
    year: a.year ? String(a.year) : '',
    runtime: Number(a.episode_runtime) || 0,
    quality: 'HD',
    genres: Array.isArray(a.genres) ? a.genres.map(g => g?.name).filter(Boolean) : [],
    image: pickAnimeUnityImage(a, 'poster'),
    backdrop: pickAnimeUnityImage(a, 'backdrop'),
    seasons: [],
    ranges,
    loadedRangeStart: Number(le.start) || 1,
    hasDub,
    hasSub,
    initialVideoId: Number(props.video?.id) || 0,
    initialEmbedUrl: typeof props.embedUrl === 'string' ? props.embedUrl : '',
    episodes,
    related,
    watchUrl: baseUrl,
    baseUrl
  };
}

/* --- AnimeUnity.at (HTML + AJAX) Adapter --- */
function parseAnimeUnityAtCards(html, address, extra = {}) {
  const page = new URL(address);
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const entries = new Map();
  const anchors = tpl.content.querySelectorAll('a[href*="/anime/"]');
  for (const a of anchors) {
    const url = videoAddress(a.getAttribute('href'), page);
    if (!url || url.origin !== page.origin) continue;
    const m = url.pathname.match(/^\/anime\/(\d+)-([a-z0-9-]+)(?:\/ep-\d+)?\/?$/i);
    if (!m) continue;
    const id = Number(m[1]);
    const slug = m[2];
    const canonical = new URL(`/anime/${id}-${slug}`, page).href;
    const imgEl = a.querySelector('img') || a.closest('.item, .anime-card, .card, article, .result')?.querySelector('img');
    const rawImg = imgEl?.getAttribute('data-src') || imgEl?.getAttribute('src') || '';
    const imgUrl = rawImg ? (videoAddress(rawImg, page)?.href || '') : '';
    const titleEl = a.querySelector('.title, .d-title, .livesearch-title, strong, h3, h4')
      || a.closest('.item, .anime-card, .card, article, .result')?.querySelector('.title, .d-title, .livesearch-title');
    const rawTitle = (titleEl?.getAttribute('data-au-title') || titleEl?.textContent || imgEl?.getAttribute('alt') || a.getAttribute('title') || a.textContent || '').trim().replace(/\s+/g, ' ');
    if (!rawTitle || /^ep\b|^\d+$/i.test(rawTitle)) continue;
    const container = a.parentElement?.parentElement || a.parentElement;
    const infoText = (container?.textContent || '').slice(0, 300);
    const yearMatch = infoText.match(/\b(19\d{2}|20\d{2})\b/);
    const prev = entries.get(canonical);
    if (!prev) {
      entries.set(canonical, {
        id: 'site:' + canonical,
        titleId: id,
        slug,
        url: canonical,
        title: rawTitle.slice(0, 120),
        kind: 'Anime',
        type: 'anime',
        adapter: 'animeunity-at',
        mode: 'page',
        site: page.hostname,
        sourcePage: extra.sourcePage || 'Anime',
        image: imgUrl,
        backdrop: imgUrl,
        score: '',
        year: yearMatch ? yearMatch[1] : '',
        seasonsCount: 0,
        categories: extra.categories || [],
        rank: extra.ranked ? entries.size + 1 : 0
      });
    } else {
      if (!prev.image && imgUrl) { prev.image = imgUrl; prev.backdrop = imgUrl; }
      if (!prev.year && yearMatch) prev.year = yearMatch[1];
    }
  }
  return [...entries.values()];
}

function parseAnimeUnityAtHome(html, address) {
  if (typeof html !== 'string' || !html.includes('/anime/')) return null;
  if (!html.includes('/filter') && !html.includes('animeunity.at') && !html.includes('ajax/anime/search')) return null;
  const page = new URL(address);
  const items = parseAnimeUnityAtCards(html, address, {sourcePage: 'Nuovi Anime', categories: ['Nuovi Anime']});
  if (!items.length) return null;
  return {
    adapter: 'animeunity-at',
    items,
    archiveUrl: new URL('/filter', page).href,
    cdnUrl: '',
    origin: page.origin,
    locale: 'it'
  };
}

function parseAnimeUnityAtSearch(rawJson, address) {
  let html = rawJson;
  if (typeof rawJson === 'string' && rawJson.trimStart().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawJson);
      html = parsed?.result?.html || parsed?.html || '';
    } catch (e) { html = ''; }
  }
  if (!html) return [];
  return parseAnimeUnityAtCards(html, address, {sourcePage: 'Ricerca'});
}

function parseAnimeUnityAtEpisodes(rawJson, baseUrl, fallbackImg) {
  let html = rawJson;
  if (typeof rawJson === 'string' && rawJson.trimStart().startsWith('{')) {
    try { html = JSON.parse(rawJson)?.result || ''; } catch (e) { html = ''; }
  }
  if (!html) return [];
  const page = new URL(baseUrl);
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const episodes = [];
  const seen = new Set();
  for (const a of tpl.content.querySelectorAll('a[data-ids], a[data-id]')) {
    const epId = a.getAttribute('data-id') || '';
    const dataIds = a.getAttribute('data-ids') || '';
    const num = a.getAttribute('data-num') || String(episodes.length + 1);
    if (!epId || seen.has(epId)) continue;
    seen.add(epId);
    const hasSub = a.getAttribute('data-sub') !== '0';
    const hasDub = a.getAttribute('data-dub') === '1';
    const href = videoAddress(a.getAttribute('href'), page)?.href || `${baseUrl}/ep-${epId}`;
    episodes.push({
      id: Number(epId) || epId,
      number: num,
      name: `Episodio ${num}`,
      plot: '',
      duration: 0,
      image: fallbackImg,
      dataIds,
      hasSub,
      hasDub,
      videoIdJpn: hasSub ? epId : 0,
      videoIdIta: hasDub ? epId : 0,
      epUrl: href
    });
  }
  return episodes;
}

function parseAnimeUnityAtDetail(detailHtml, epsJson, address) {
  const page = new URL(address);
  const m = page.pathname.match(/^\/anime\/(\d+)-([a-z0-9-]+)/i);
  if (!m) return null;
  const id = Number(m[1]);
  const slug = m[2];
  const baseUrl = new URL(`/anime/${id}-${slug}`, page).href;
  const tpl = document.createElement('template');
  tpl.innerHTML = detailHtml;
  const name = (tpl.content.querySelector('h1')?.textContent || '').trim() || slug.replace(/-/g, ' ');
  const ogImg = tpl.content.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';
  const coverEl = tpl.content.querySelector('.cover img, .poster img, .anime-poster img');
  const image = videoAddress(ogImg || coverEl?.getAttribute('src') || '', page)?.href || '';
  const plot = (tpl.content.querySelector('.description, .synopsis')?.textContent || '').trim();

  let year = '';
  let score = '';
  let runtime = 0;
  const genres = [];
  for (const item of tpl.content.querySelectorAll('.info-item')) {
    const label = (item.querySelector('strong')?.textContent || '').trim().toLowerCase();
    const val = (item.querySelector('small, span, a')?.textContent || '').trim();
    if (label.includes('anno') && /\d{4}/.test(val)) year = val.match(/\d{4}/)[0];
    else if ((label.includes('voto') || label.includes('score')) && /\d/.test(val)) score = val.match(/\d+(?:\.\d+)?/)[0];
    else if (label.includes('durata') && /\d+/.test(val)) runtime = Number(val.match(/\d+/)[0]);
  }
  for (const g of tpl.content.querySelectorAll('a[href*="/filter?genre"], a[href*="genres"]')) {
    const t = g.textContent.trim();
    if (t && !genres.includes(t)) genres.push(t);
  }

  const allEpisodes = parseAnimeUnityAtEpisodes(epsJson, baseUrl, image);
  const chunkSize = 100;
  const ranges = [];
  for (let start = 1; start <= allEpisodes.length; start += chunkSize) {
    const end = Math.min(allEpisodes.length, start + chunkSize - 1);
    ranges.push({start, end, label: `Episodi ${start}–${end}`});
  }
  const hasDub = allEpisodes.some(e => e.hasDub);
  const hasSub = allEpisodes.some(e => e.hasSub);
  const related = parseAnimeUnityAtCards(detailHtml, address, {sourcePage: 'Correlati'})
    .filter(r => r.titleId !== id)
    .slice(0, 18);

  return {
    adapter: 'animeunity-at',
    id,
    slug,
    name,
    type: 'anime',
    plot,
    score,
    year,
    runtime,
    quality: 'HD',
    genres,
    image,
    backdrop: image,
    seasons: [],
    ranges,
    loadedRangeStart: 1,
    hasDub,
    hasSub,
    allEpisodes,
    episodes: allEpisodes.slice(0, chunkSize),
    related,
    watchUrl: baseUrl,
    baseUrl
  };
}

/* --- AnimeSaturn Adapter (animesaturn.net / .cx / .cc / .com) --- */
function isAnimeSaturnHtml(html, address = '') {
  try {
    const host = address ? new URL(address).hostname : '';
    if (/animesaturn/i.test(host)) return true;
  } catch (e) {}
  return typeof html === 'string' && html.includes('saturncdn.net') && html.includes('class="ac group"');
}

function hashSlugToId(slug) {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 90000000 + 10000000;
}

function parseAnimeSaturnCards(html, address, extra = {}) {
  if (typeof html !== 'string' || !html) return [];
  const page = new URL(address);
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const seen = new Map();
  const anchors = tpl.content.querySelectorAll('a.ac[href*="/anime/"], a[href^="/anime/"]');
  for (const a of anchors) {
    const rawHref = a.getAttribute('href') || '';
    const u = videoAddress(rawHref, page);
    if (!u) continue;
    const m = u.pathname.match(/^\/anime\/([a-z0-9-]+)$/i);
    if (!m) continue;
    const slug = m[1];
    const url = u.origin + u.pathname;
    if (seen.has(url)) continue;
    const imgEl = a.querySelector('img');
    const titleEl = a.querySelector('.ac__title, h3, h2');
    const title = (titleEl?.textContent || imgEl?.getAttribute('alt') || a.getAttribute('title') || '').trim();
    if (!title || title.length < 2) continue;
    const rawImg = imgEl?.getAttribute('src') || imgEl?.getAttribute('data-src') || '';
    const image = videoAddress(rawImg, page)?.href || '';
    const scoreRaw = (a.querySelector('.ac__score')?.textContent || '').trim();
    const score = scoreRaw.match(/\d+(?:[.,]\d+)?/)?.[0]?.replace(',', '.') || '';
    const subText = (a.querySelector('.ac__sub')?.textContent || '').trim();
    const year = subText.match(/\b(19|20)\d{2}\b/)?.[0] || '';
    seen.set(url, {
      id: 'site:' + url,
      adapter: 'animesaturn',
      titleId: hashSlugToId(slug),
      slug,
      url,
      title,
      kind: 'Anime',
      type: 'anime',
      mode: 'page',
      site: extra.site || page.hostname,
      sourcePage: extra.sourcePage || 'AnimeSaturn',
      image,
      backdrop: image,
      score,
      year,
      seasonsCount: 1,
      categories: Array.isArray(extra.categories) ? [...extra.categories] : [],
      rank: extra.ranked ? seen.size + 1 : 0
    });
  }
  return [...seen.values()];
}

function parseAnimeSaturnHome(html, address) {
  if (!isAnimeSaturnHtml(html, address)) return null;
  const page = new URL(address);
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const entries = new Map();
  function merge(item) {
    if (!item) return;
    const prev = entries.get(item.url);
    if (!prev) { entries.set(item.url, item); return; }
    prev.categories = Array.from(new Set([...(prev.categories || []), ...(item.categories || [])]));
    if (!prev.image && item.image) prev.image = item.image;
    if (!prev.score && item.score) prev.score = item.score;
    if (!prev.year && item.year) prev.year = item.year;
  }

  for (const sec of tpl.content.querySelectorAll('section')) {
    const h2 = sec.querySelector('h2');
    const secTitle = (h2?.textContent || '').replace(/\s+/g, ' ').trim();
    const cat = /più visti/i.test(secTitle) ? 'Top Anime'
      : /ultime uscite|nuove aggiunte/i.test(secTitle) ? 'Ultimi Anime'
      : secTitle && secTitle.length < 35 && !/calendario|news/i.test(secTitle) ? secTitle : '';
    const cards = parseAnimeSaturnCards(sec.innerHTML, address, {
      site: page.hostname,
      sourcePage: cat || page.hostname,
      categories: cat ? [cat] : []
    });
    for (const c of cards) merge(c);
  }
  if (entries.size < 10) {
    for (const c of parseAnimeSaturnCards(html, address, {site: page.hostname, sourcePage: page.hostname})) {
      merge(c);
    }
  }
  if (!entries.size) return null;
  return {
    adapter: 'animesaturn',
    items: [...entries.values()],
    archiveUrl: `${page.origin}/filter/1`,
    cdnUrl: 'https://img.saturncdn.net',
    origin: page.origin,
    locale: 'it'
  };
}

function parseAnimeSaturnSearch(rawJson, address) {
  const page = new URL(address);
  let data = null;
  try { data = JSON.parse(rawJson); } catch (e) { return []; }
  const list = Array.isArray(data?.results) ? data.results : [];
  const items = [];
  for (const entry of list) {
    if (!entry || typeof entry.url !== 'string') continue;
    const u = videoAddress(entry.url, page);
    if (!u) continue;
    const m = u.pathname.match(/^\/anime\/([a-z0-9-]+)$/i);
    if (!m) continue;
    const slug = m[1];
    const url = u.origin + u.pathname;
    const image = videoAddress(entry.poster || '', page)?.href || '';
    items.push({
      id: 'site:' + url,
      adapter: 'animesaturn',
      titleId: hashSlugToId(slug),
      slug,
      url,
      title: String(entry.title || slug).trim(),
      kind: 'Anime',
      type: 'anime',
      mode: 'page',
      site: page.hostname,
      sourcePage: 'Ricerca',
      image,
      backdrop: image,
      score: entry.score ? String(entry.score).replace(',', '.') : '',
      year: typeof entry.year === 'string' && /^\d{4}$/.test(entry.year) ? entry.year : '',
      seasonsCount: 1,
      categories: [],
      rank: 0
    });
  }
  return items;
}

function parseAnimeSaturnDetail(detailHtml, address) {
  if (typeof detailHtml !== 'string' || !detailHtml) return null;
  const page = new URL(address);
  const slugMatch = page.pathname.match(/^\/anime\/([a-z0-9-]+)$/i);
  if (!slugMatch) return null;
  const slug = slugMatch[1];
  const id = hashSlugToId(slug);
  const baseUrl = `${page.origin}/anime/${slug}`;

  const tpl = document.createElement('template');
  tpl.innerHTML = detailHtml;
  const name = (tpl.content.querySelector('h1')?.textContent || '').replace(/\s+/g, ' ').trim() || slug;
  const posterSrc = tpl.content.querySelector('.ag-poster img, .anime-poster-card img')?.getAttribute('src') || '';
  const heroBgSrc = tpl.content.querySelector('.anime-hero__bg')?.getAttribute('src')
    || tpl.content.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';
  const image = videoAddress(posterSrc || heroBgSrc, page)?.href || '';
  const backdrop = videoAddress(heroBgSrc || posterSrc, page)?.href || image;
  const plot = (tpl.content.querySelector('.ag-story .story-clip')?.textContent
    || tpl.content.querySelector('meta[property="og:description"]')?.getAttribute('content') || '').replace(/\s+/g, ' ').trim();

  const genres = [];
  for (const g of tpl.content.querySelectorAll('.ag-genres .chip, a[href*="/filter?categories="]')) {
    const t = g.textContent.trim();
    if (t && !genres.includes(t)) genres.push(t);
  }

  let year = '';
  let score = '';
  for (const dt of tpl.content.querySelectorAll('dt')) {
    const k = dt.textContent.trim().toLowerCase();
    const v = (dt.nextElementSibling?.textContent || '').trim();
    if (k.includes('anno') && /\d{4}/.test(v)) year = v.match(/\d{4}/)[0];
    else if ((k.includes('voto') || k.includes('score')) && /\d/.test(v)) score = v.match(/\d+(?:[.,]\d+)?/)[0].replace(',', '.');
  }
  if (!score) {
    const sc = detailHtml.match(/ratingValue"\s*:\s*"?(\d+(?:[.,]\d+)?)/i)?.[1];
    if (sc) score = sc.replace(',', '.');
  }

  // Extract all episodes from a.ep-tile or /episode/{slug}/ep-{n} links
  const epMap = new Map();
  for (const a of tpl.content.querySelectorAll('a[href*="/episode/"]')) {
    const href = a.getAttribute('href') || '';
    const epM = href.match(/\/episode\/([a-z0-9-]+)\/ep-([a-z0-9._-]+)/i);
    if (!epM) continue;
    const epSlug = epM[1];
    const epToken = epM[2];
    const key = `${epSlug}/ep-${epToken}`;
    if (epMap.has(key)) continue;
    const num = parseFloat(epToken.replace('_', '.')) || (epMap.size + 1);
    epMap.set(key, {
      id: `as:${epSlug}:${epToken}`,
      number: num,
      epToken,
      name: `Episodio ${epToken.replace('_', '.')}`,
      plot: '',
      duration: 24,
      image: backdrop || image,
      epUrl: `${page.origin}/anime/${epSlug}/ep-${epToken}`,
      hasSub: !/\(ita\)/i.test(name),
      hasDub: /\(ita\)/i.test(name)
    });
  }
  const allEpisodes = [...epMap.values()].sort((a, b) => a.number - b.number);
  const chunkSize = 100;
  const ranges = [];
  for (let start = 1; start <= allEpisodes.length; start += chunkSize) {
    const end = Math.min(allEpisodes.length, start + chunkSize - 1);
    ranges.push({start, end, label: `Episodi ${start}–${end}`});
  }

  const related = parseAnimeSaturnCards(detailHtml, address, {sourcePage: 'Correlati'})
    .filter(r => r.url !== baseUrl)
    .slice(0, 18);

  return {
    adapter: 'animesaturn',
    id,
    slug,
    name,
    type: 'anime',
    plot,
    score,
    year,
    runtime: 24,
    quality: 'Full HD',
    genres,
    image,
    backdrop,
    seasons: [],
    ranges,
    loadedRangeStart: 1,
    hasDub: /\(ita\)/i.test(name),
    hasSub: !/\(ita\)/i.test(name),
    allEpisodes,
    episodes: allEpisodes.slice(0, chunkSize),
    related,
    watchUrl: baseUrl,
    baseUrl
  };
}

function decodeSaturnStream(b64, key) {
  if (!b64) return '';
  try {
    const raw = atob(b64);
    const k = key || 'as';
    let out = '';
    for (let i = 0; i < raw.length; i++) {
      out += String.fromCharCode(raw.charCodeAt(i) ^ k.charCodeAt(i % k.length));
    }
    return out;
  } catch (e) {
    return '';
  }
}

function buildMasterPlaylistUrl(rawUrl, params, fhd, base) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  const cleaned = rawUrl.replace(/\\\//g, '/');
  const url = videoAddress(cleaned, base);
  if (!url) return null;
  if (params && typeof params === 'object') {
    for (const [key, value] of Object.entries(params)) {
      if (value !== null && value !== undefined && String(value) !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }
  if (fhd === true) url.searchParams.set('h', '1');
  return url.href;
}

function extractJsObjectBlock(source, startIndex) {
  const open = source.indexOf('{', startIndex);
  if (open < 0) return '';
  let depth = 0;
  let quote = '';
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '\'' || ch === '"') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  return '';
}

function embeddedPlayerStream(nodes, address, fallbackTitle) {
  const page = new URL(address);
  let scriptText = '';
  let aniUnityScript = '';
  for (const script of nodes.querySelectorAll('script:not([src])')) {
    const content = script.textContent || '';
    if (content.includes('masterPlaylist')) { scriptText = content; break; }
    if (!aniUnityScript && content.includes('"providers"') && content.includes('"parts"')) {
      aniUnityScript = content;
    }
  }
  if (!scriptText && aniUnityScript) {
    const wantLang = /\/dub(?:\/|$)/i.test(page.pathname) ? 'dub'
      : /\/sub(?:\/|$)/i.test(page.pathname) ? 'sub' : '';
    const matches = [...aniUnityScript.matchAll(/"url"\s*:\s*"(https?:\\\/\\\/[^"]+\.(?:mp4|m3u8)(?:[^"]*)?)"/gi)];
    const validUrls = [];
    for (const m of matches) {
      const cleaned = m[1].replace(/\\\//g, '/').replace(/\\u0026/g, '&');
      const u = videoAddress(cleaned, page);
      if (u) validUrls.push(u);
    }
    const picked = (wantLang && validUrls.find(u => u.pathname.toLowerCase().includes(`/${wantLang}/`)))
      || validUrls[0];
    if (picked) {
      const title = fallbackTitle || nodes.querySelector('title')?.textContent.trim() || page.hostname;
      const site = new URL(scan?.origin || address).hostname;
      return {
        title,
        items: [{id: 'site:' + picked.href, url: picked.href, title, kind: 'Video', mode: 'direct', site, sourcePage: title, referer: page.href}],
        links: [],
        render: false
      };
    }
  }
  if (!scriptText) return null;
  const mpIndex = scriptText.search(/masterPlaylist\s*=\s*\{/);
  if (mpIndex < 0) return null;
  const block = extractJsObjectBlock(scriptText, mpIndex);
  if (!block) return null;
  const urlMatch = block.match(/url\s*:\s*['"]([^'"]+)['"]/);
  let rawUrl = urlMatch ? urlMatch[1] : '';
  if (!rawUrl) {
    const activeStream = scriptText.match(/"active"\s*:\s*true\s*,\s*"url"\s*:\s*"([^"]+)"/);
    if (activeStream) rawUrl = activeStream[1];
  }
  const params = {};
  const paramsIndex = block.search(/params\s*:\s*\{/);
  const paramsBlock = paramsIndex >= 0 ? extractJsObjectBlock(block, paramsIndex) : '';
  if (paramsBlock) {
    const pairRegex = /(['"]?)([a-zA-Z0-9_-]+)\1\s*:\s*(?:'([^']*)'|"([^"]*)"|(\d+))/g;
    let pair;
    while ((pair = pairRegex.exec(paramsBlock)) !== null) {
      const value = pair[3] ?? pair[4] ?? pair[5] ?? '';
      if (value !== '') params[pair[2]] = value;
    }
  }
  const fhd = /\bcanPlayFHD\s*=\s*true\b/.test(scriptText);
  const streamUrl = buildMasterPlaylistUrl(rawUrl, params, fhd, page);
  if (!streamUrl) return null;
  const title = fallbackTitle || nodes.querySelector('title')?.textContent.trim() || page.hostname;
  const site = new URL(scan?.origin || address).hostname;
  return {
    title,
    items: [{id: 'site:' + streamUrl, url: streamUrl, title, kind: 'Video', mode: 'direct', site, sourcePage: title, referer: page.href}],
    links: [],
    render: false
  };
}
