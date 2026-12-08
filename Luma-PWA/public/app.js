'use strict';
const $ = selector => document.querySelector(selector);
const state = Object.assign(
  {
    added:[], favorites:[], liked:[], progress:{}, durations:{},
    siteCdn:{}, inertiaVersion:{}, recentEpisodes:{}, watchedEpisodes:{},
    seriesLastEpisode:{}, syncProgress:{}, sites:[], animeLang:'jpn', primarySite:''
  },
  JSON.parse(localStorage.getItem('luma') || '{}')
);
const save = () => localStorage.setItem('luma', JSON.stringify(state));
const video = $('video');
const detailCache = new Map();
const seasonCache = new Map();
let lastHeroBg = '';
let tab = 'all';
let searchOpen = false;
let activeDetailTab = 'episodes';
let sortMode = 'popular';
let current = null;
let lastSaved = 0;
let heroItems = [];
let heroIndex = 0;
let heroItem = null;
let activeDetail = null;
let detailRequestSeq = 0;
let liveSearchItems = [];
let liveSearchQuery = '';
let searchDebounce = 0;
let searchSeq = 0;
let activePlaybackContext = null;
let cachedIndexRev = -1;
let cachedIndex = null;
const labels = {
  all: '',
  series: 'Serie TV',
  movies: 'Film',
  anime: 'Anime',
  fav: 'La mia lista',
  resume: 'Continua a guardare'
};
const headerTitles = {
  all: 'Per te',
  series: 'Serie TV',
  movies: 'Film',
  anime: 'Anime',
  fav: 'Il mio Luma',
  resume: 'Riprendi'
};
const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_PLUS_PATH = 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z';
const ICON_CHECK_PATH = 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z';
const ICON_PLAY_PATH = 'M8 5v14l11-7z';
const ICON_INFO_PATH = 'M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z';

function makeSvg(pathD, cls = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathD);
  svg.append(path);
  return svg;
}

function makePosterLMark() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 28 36');
  svg.setAttribute('class', 'poster-l-mark');
  svg.setAttribute('aria-hidden', 'true');
  const p1 = document.createElementNS(SVG_NS, 'path');
  p1.setAttribute('fill', '#B20710');
  p1.setAttribute('d', 'M4 2h8.2v24.4H24V34H4z');
  const p2 = document.createElementNS(SVG_NS, 'path');
  p2.setAttribute('fill', '#E50914');
  p2.setAttribute('d', 'M4 2h8.2v32H4z');
  const p3 = document.createElementNS(SVG_NS, 'path');
  p3.setAttribute('fill', '#E50914');
  p3.setAttribute('d', 'M12.2 26.4H24V34H12.2z');
  svg.append(p1, p2, p3);
  return svg;
}

function makeRankSvg(rankNum) {
  const wrap = document.createElement('div');
  wrap.className = 'rank-svg-wrap';
  wrap.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'rank-svg');
  const isDouble = Number(rankNum) >= 10;
  svg.setAttribute('viewBox', isDouble ? '0 0 96 120' : '0 0 66 120');
  const text = document.createElementNS(SVG_NS, 'text');
  text.setAttribute('x', isDouble ? '48' : '36');
  text.setAttribute('y', '108');
  text.setAttribute('text-anchor', 'middle');
  text.setAttribute('fill', '#000000');
  text.setAttribute('stroke', '#8c8c8c');
  text.setAttribute('stroke-width', isDouble ? '4.2' : '4');
  text.setAttribute('paint-order', 'stroke');
  text.setAttribute('font-size', isDouble ? '96' : '116');
  text.setAttribute('font-weight', '900');
  text.setAttribute('font-family', 'Impact, "Arial Narrow", "Roboto Condensed", system-ui, sans-serif');
  if (isDouble) text.setAttribute('letter-spacing', '-7');
  text.textContent = String(rankNum);
  svg.append(text);
  wrap.append(svg);
  return wrap;
}

function scoreToMatch(score) {
  const num = parseFloat(score);
  if (!Number.isFinite(num) || num <= 0) return '';
  const pct = Math.max(72, Math.min(99, Math.round(num * 10 + 12)));
  return `${pct}% compatibile`;
}
const visiblePerSection = new Map();

const isAnimeAdapter = adapter => adapter === 'animeunity' || adapter === 'animeunity-at' || adapter === 'animesaturn';

function detectSiteAdapter(origin) {
  const host = new URL(origin).hostname;
  if (/animesaturn/i.test(host)) return 'animesaturn';
  if (/animeunity\.at$/i.test(host)) return 'animeunity-at';
  if (/animeunity/i.test(origin)) return 'animeunity';
  return 'sc';
}

function getConnectedSites() {
  const list = Array.isArray(state.sites) ? [...state.sites] : [];
  const seen = new Set(list.map(s => s.origin));
  if (state.primarySite && !seen.has(state.primarySite)) {
    list.push({origin: state.primarySite, adapter: detectSiteAdapter(state.primarySite)});
    seen.add(state.primarySite);
  }
  if (!list.length) {
    for (const item of importedCatalog.values()) {
      if (item.url) {
        try {
          const origin = new URL(item.url).origin;
          if (!seen.has(origin)) {
            list.push({origin, adapter: item.adapter || detectSiteAdapter(origin)});
            seen.add(origin);
          }
        } catch (e) {}
      }
    }
  }
  return list;
}

function getPrimarySiteOrigin() {
  const sites = getConnectedSites();
  return sites[0]?.origin || '';
}

function renderConnectedSites() {
  const box = $('#connected-sites');
  if (!box) return;
  const sites = getConnectedSites();
  box.replaceChildren();
  if (!sites.length) { box.hidden = true; return; }
  box.hidden = false;
  for (const s of sites) {
    const chip = document.createElement('span');
    chip.className = 'site-chip';
    const host = new URL(s.origin).hostname;
    const label = document.createElement('span');
    label.textContent = (isAnimeAdapter(s.adapter) ? 'Anime · ' : '') + host;
    const rem = document.createElement('button');
    rem.type = 'button';
    rem.textContent = '✕';
    rem.setAttribute('aria-label', 'Rimuovi ' + host);
    rem.onclick = () => {
      state.sites = getConnectedSites().filter(x => x.origin !== s.origin);
      if (state.primarySite === s.origin) state.primarySite = state.sites[0]?.origin || '';
      save();
      renderConnectedSites();
      render();
    };
    chip.append(label, rem);
    box.append(chip);
  }
}

function getCatalogIndex() {
  const rev = `${catalogRevision}:${state.added.length}`;
  if (cachedIndex && cachedIndexRev === rev) return cachedIndex;
  const all = [];
  const existing = new Set();
  for (const item of state.added) {
    if (!item._q) item._q = buildSearchKey(item);
    all.push(item);
    existing.add(item.url);
  }
  for (const item of importedCatalog.values()) {
    if (!existing.has(item.url)) {
      all.push(item);
      existing.add(item.url);
    }
  }
  const nonSite = [];
  const top10 = [];
  const trending = [];
  const latest = [];
  const topAnime = [];
  const latestAnime = [];
  const series = [];
  const movies = [];
  const anime = [];
  const others = [];
  let missingThumbs = false;
  for (const item of all) {
    if (!item.site) { nonSite.push(item); continue; }
    if (item.mode === 'page' && !item.image) missingThumbs = true;
    const isAnime = item.kind === 'Anime' || item.type === 'anime' || isAnimeAdapter(item.adapter);
    if (isAnime) {
      anime.push(item);
      if (item.categories?.includes('Top Anime')) topAnime.push(item);
      if (item.categories?.includes('Nuovi Anime')) latestAnime.push(item);
      continue;
    }
    if (item.rank > 0) top10.push(item);
    if (item.categories?.includes('I titoli del momento')) trending.push(item);
    if (item.categories?.includes('Aggiunti di recente')) latest.push(item);
    if (item.kind === 'Serie' || item.type === 'tv') series.push(item);
    else if (item.kind === 'Film' || item.type === 'movie') movies.push(item);
    else others.push(item);
  }
  top10.sort((a, b) => a.rank - b.rank);
  topAnime.sort((a, b) => (a.rank || 999) - (b.rank || 999));
  cachedIndex = {all, nonSite, top10, trending, latest, topAnime, latestAnime, series, movies, anime, others, missingThumbs};
  cachedIndexRev = rev;
  return cachedIndex;
}

function makePosterFallback(titleText) {
  const fb = document.createElement('div');
  fb.className = 'fallback';
  const mark = document.createElement('span');
  mark.className = 'fallback-mark';
  mark.textContent = 'L';
  const lbl = document.createElement('span');
  lbl.className = 'fallback-title';
  lbl.textContent = titleText || 'Luma';
  fb.append(mark, lbl);
  return fb;
}

function openItemAction(item) {
  if (item.watchUrl) playEpisodeDirectly(item);
  else if (item.mode === 'page') openTitleDetail(item);
  else openVideo(item);
}

function searchResultRow(item) {
  const btn = document.createElement('button');
  btn.className = 'search-row';
  btn.type = 'button';

  const thumb = document.createElement('div');
  thumb.className = 'search-row-thumb';
  const imgSrc = item.backdrop || item.image;
  if (imgSrc) {
    const img = document.createElement('img');
    img.src = imgSrc;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.onerror = () => img.replaceWith(makePosterFallback(item.title));
    thumb.append(img);
  } else {
    thumb.append(makePosterFallback(item.title));
  }

  const info = document.createElement('div');
  info.className = 'search-row-info';
  const title = document.createElement('strong');
  title.textContent = item.title;
  const sub = document.createElement('span');
  const parts = [];
  if (item.kind) parts.push(item.kind === 'Serie' ? 'Serie TV' : item.kind);
  if (item.year) parts.push(item.year);
  if (item.score) parts.push('★ ' + item.score);
  sub.textContent = parts.join(' · ');
  info.append(title, sub);

  const playCircle = document.createElement('span');
  playCircle.className = 'search-row-play';
  playCircle.append(makeSvg(ICON_PLAY_PATH));

  btn.append(thumb, info, playCircle);
  btn.onclick = () => openItemAction(item);
  return btn;
}

function card(item, options = {}) {
  const isContinue = Boolean(options.wide);
  const isRanked = Boolean(options.rank > 0);
  const article = document.createElement('article');
  article.className = 'card' + (isContinue ? ' continue-card' : '') + (isRanked ? ' ranked' : '');

  const play = document.createElement('button');
  play.className = 'tile';
  play.type = 'button';
  play.setAttribute('aria-label', item.title || 'Titolo');

  if (isRanked) {
    play.append(makeRankSvg(options.rank));
  }

  const wrap = document.createElement('div');
  wrap.className = 'poster-wrap';
  const imgSrc = isContinue ? (item.backdrop || item.image) : (item.image || item.backdrop);
  if (imgSrc) {
    const img = document.createElement('img');
    img.src = imgSrc;
    img.alt = item.title || '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.onerror = () => img.replaceWith(makePosterFallback(item.title));
    wrap.append(img);
  } else {
    wrap.append(makePosterFallback(item.title));
  }

  if (isContinue) {
    const ring = document.createElement('span');
    ring.className = 'continue-play-ring';
    ring.append(makeSvg(ICON_PLAY_PATH));
    wrap.append(ring);

    const dur = state.durations[item.id] || 0;
    const prog = state.progress[item.id] || 0;
    if (prog > 0 && dur > 0) {
      const track = document.createElement('div');
      track.className = 'nf-progress-track';
      const fill = document.createElement('div');
      fill.className = 'nf-progress-fill';
      fill.style.width = `${Math.max(4, Math.min(100, Math.round((prog / dur) * 100)))}%`;
      track.append(fill);
      wrap.append(track);
    }
  } else {
    if (item.rank > 0 && !isRanked) {
      const tag = document.createElement('span');
      tag.className = 'poster-top10-tag';
      const topTxt = document.createElement('span');
      topTxt.textContent = 'TOP';
      const tenTxt = document.createElement('strong');
      tenTxt.textContent = '10';
      tag.append(topTxt, tenTxt);
      wrap.append(tag);
    } else if (options.brandMark) {
      wrap.append(makePosterLMark());
    }
    const caption = document.createElement('span');
    caption.className = 'poster-caption';
    caption.textContent = item.title || '';
    wrap.append(caption);
  }

  play.append(wrap);

  if (isContinue) {
    const footer = document.createElement('div');
    footer.className = 'continue-footer';
    const lbl = document.createElement('span');
    lbl.className = 'continue-label';
    lbl.textContent = item.title || item.seriesName || 'Riprendi';
    footer.append(lbl, makeSvg(ICON_INFO_PATH, 'continue-info-icon'));
    play.append(footer);
  }

  play.onclick = () => openItemAction(item);
  article.append(play);
  return article;
}

function updateHeroFavButton() {
  if (!heroItem) return;
  const selected = state.favorites.includes(heroItem.id);
  const icon = $('#featured-fav-icon');
  const label = $('#featured-fav-label');
  if (icon) {
    const path = icon.querySelector('path');
    if (path) path.setAttribute('d', selected ? ICON_CHECK_PATH : ICON_PLUS_PATH);
  }
  if (label) label.textContent = selected ? 'Nella mia lista' : 'La mia lista';
}

function renderHeroSlide() {
  const featured = heroItems[heroIndex % heroItems.length];
  heroItem = featured || null;
  if (!featured) return;
  const billboard = $('#hero-billboard');
  const isWide = window.innerWidth >= 720;
  const bg = isWide
    ? (featured.backdrop || featured.image || '')
    : (featured.image || featured.backdrop || '');
  if (bg !== lastHeroBg) {
    lastHeroBg = bg;
    billboard.style.backgroundImage = bg
      ? `url("${bg.replace(/"/g, '%22')}")`
      : 'radial-gradient(ellipse at 50% 0%, rgba(229,9,20,0.32), #141414 75%)';
  }

  const isAnime = featured.kind === 'Anime' || featured.type === 'anime' || isAnimeAdapter(featured.adapter);
  $('#hero-type-label').textContent = isAnime ? 'ANIME' : (featured.kind === 'Serie' ? 'SERIE' : 'FILM');

  const top10Row = $('#hero-top10');
  if (featured.rank > 0) {
    top10Row.hidden = false;
    $('#hero-top10-text').textContent = `N. ${featured.rank} in catalogo oggi`;
  } else {
    top10Row.hidden = true;
  }

  $('#hero-title').textContent = featured.title;

  const metaEl = $('#hero-meta');
  metaEl.replaceChildren();
  const metaParts = [];
  if (featured.score) metaParts.push({text: scoreToMatch(featured.score) || ('★ ' + featured.score), cls: 'hero-meta-match'});
  metaParts.push({text: isAnime ? 'Anime' : (featured.kind === 'Serie' ? 'Serie TV' : (featured.kind || 'Film'))});
  if (featured.year) metaParts.push({text: String(featured.year)});
  if (featured.seasonsCount > 0) {
    metaParts.push({text: featured.seasonsCount + (featured.seasonsCount === 1 ? ' stagione' : ' stagioni')});
  }
  metaParts.forEach((part, i) => {
    if (i > 0) {
      const dot = document.createElement('span');
      dot.className = 'hero-meta-sep';
      dot.textContent = '•';
      metaEl.append(dot);
    }
    const sp = document.createElement('span');
    if (part.cls) sp.className = part.cls;
    sp.textContent = part.text;
    metaEl.append(sp);
  });

  $('#hero-desc').textContent = featured.kind === 'Serie'
    ? 'Esplora stagioni e singoli episodi oppure riprendi subito la visione in HD.'
    : 'Pronto in streaming immediato con audio, sottotitoli e selezione qualità.';
  $('#featured-info').hidden = featured.mode !== 'page';
  updateHeroFavButton();

  const dots = $('#hero-dots');
  dots.replaceChildren();
  if (heroItems.length > 1) {
    dots.hidden = false;
    heroItems.forEach((_, idx) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'hero-dot' + (idx === (heroIndex % heroItems.length) ? ' active' : '');
      dot.setAttribute('aria-label', `In evidenza ${idx + 1}`);
      dot.onclick = () => { heroIndex = idx; renderHeroSlide(); };
      dots.append(dot);
    });
  } else {
    dots.hidden = true;
  }
}

function updateHero(idx) {
  const pool = [];
  const seen = new Set();
  for (const list of [idx.top10, idx.topAnime, idx.trending, idx.latest, idx.latestAnime, idx.all]) {
    for (const item of list) {
      if (item.mode === 'page' && (item.backdrop || item.image) && !seen.has(item.url)) {
        pool.push(item);
        seen.add(item.url);
        if (pool.length >= 5) break;
      }
    }
    if (pool.length >= 5) break;
  }
  heroItems = pool;
  if (heroIndex >= heroItems.length) heroIndex = 0;
  renderHeroSlide();
}

function buildRailSection(sectionKey, headingText, list, options = {}) {
  if (!list.length) return null;
  const section = document.createElement('section');
  const heading = document.createElement('h3');
  heading.className = 'source-heading';
  const titleSpan = document.createElement('span');
  titleSpan.textContent = headingText;
  heading.append(titleSpan);
  if (options.showCount && list.length > 10) {
    const cnt = document.createElement('span');
    cnt.className = 'section-count';
    cnt.textContent = list.length.toLocaleString('it');
    heading.append(cnt);
  }
  const rail = document.createElement('div');
  rail.className = 'rail' + (options.wide ? ' continue-rail' : '') + (options.ranked ? ' ranked-rail' : '');
  const limit = options.limit || visiblePerSection.get(sectionKey) || 30;
  const slice = list.slice(0, limit);
  slice.forEach((item, i) => rail.append(card(item, {
    rank: options.ranked ? (item.rank || i + 1) : 0,
    wide: options.wide,
    brandMark: Boolean(options.brandMark)
  })));
  section.append(heading, rail);
  if (!options.noMore && list.length > limit) {
    const more = document.createElement('button');
    more.className = 'more-btn';
    more.type = 'button';
    more.textContent = `Mostra altri (${limit} di ${list.length.toLocaleString('it')})`;
    more.onclick = () => {
      visiblePerSection.set(sectionKey, limit + 30);
      render();
    };
    section.append(more);
  }
  return section;
}

function getStartedItems(all) {
  const started = [];
  const seen = new Set();
  const recentEps = Object.values(state.recentEpisodes || {})
    .filter(ep => ep?.id && state.progress[ep.id] > 0)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const ep of recentEps) {
    started.push(ep);
    seen.add(ep.id);
  }
  for (const item of all) {
    if (state.progress[item.id] > 0 && !seen.has(item.id)) {
      started.push(item);
      seen.add(item.id);
    }
  }
  return started;
}

function sortItems(list) {
  const copy = [...list];
  if (sortMode === 'rating') {
    copy.sort((a, b) => (parseFloat(b.score) || 0) - (parseFloat(a.score) || 0));
  } else if (sortMode === 'recent') {
    copy.sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0) || (b.titleId || 0) - (a.titleId || 0));
  } else if (sortMode === 'az') {
    copy.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'it'));
  }
  return copy;
}

function render() {
  const idx = getCatalogIndex();
  const hasContent = idx.all.length > 0;
  const primarySite = getPrimarySiteOrigin();
  const query = $('#search').value.trim().toLocaleLowerCase('it');
  const inSearch = searchOpen || Boolean(query);

  $('#header-refresh').hidden = !primarySite;
  $('#header-search-btn').hidden = !hasContent;
  $('#app-header').hidden = inSearch;
  $('#search-panel').hidden = !inSearch;
  $('#onboarding').hidden = hasContent;
  $('#main-nav').hidden = !hasContent || inSearch;
  $('#bottom-nav').hidden = !hasContent;
  $('#library').hidden = !hasContent;
  $('#header-title').textContent = headerTitles[tab] || 'Per te';
  const navReset = $('#nav-reset');
  if (navReset) navReset.hidden = tab === 'all';

  if (!hasContent) {
    $('#hero').hidden = true;
    return;
  }

  $('#search-clear').hidden = !query;
  $('#site-search-btn').hidden = !primarySite || !query;
  $('#sort-bar').hidden = inSearch || (tab !== 'series' && tab !== 'movies' && tab !== 'anime');
  const animeTabBtn = $('[data-tab="anime"]');
  if (animeTabBtn) animeTabBtn.hidden = idx.anime.length === 0 && tab !== 'anime';
  $('#refresh-banner').hidden = !idx.missingThumbs || Boolean(scan?.auto && !scan?.finished);

  updateHero(idx);
  $('#hero').hidden = tab !== 'all' || inSearch || !heroItems.length;

  const started = !inSearch && tab === 'all' ? getStartedItems(idx.all) : [];
  $('#continue-grid').replaceChildren(...started.map(item => card(item, {wide: true})));
  $('#continue-section').hidden = !started.length;

  const grid = $('#grid');
  const collections = $('#site-collections');

  if (inSearch) {
    if (query) {
      const localMatches = [];
      for (const item of idx.all) {
        if ((item._q || '').includes(query)) {
          localMatches.push(item);
          if (localMatches.length >= 90) break;
        }
      }
      const merged = [...localMatches];
      const seen = new Set(merged.map(i => i.url));
      if (liveSearchQuery === query) {
        for (const remote of liveSearchItems) {
          if (!seen.has(remote.url)) {
            merged.push(remote);
            seen.add(remote.url);
          }
        }
      }
      $('#heading').textContent = `Risultati (${merged.length})`;
      grid.className = 'search-list';
      grid.replaceChildren(...merged.slice(0, 90).map(item => searchResultRow(item)));
      collections.replaceChildren();
      $('#empty').textContent = merged.length ? '' : (primarySite
        ? 'Nessun risultato locale. Ricerca online in corso…'
        : 'Nessun titolo corrisponde alla ricerca.');
    } else {
      const suggested = [...idx.top10, ...idx.trending, ...idx.latest, ...idx.all];
      const uniqueSuggested = [];
      const seen = new Set();
      for (const item of suggested) {
        if (!seen.has(item.url)) {
          uniqueSuggested.push(item);
          seen.add(item.url);
          if (uniqueSuggested.length >= 20) break;
        }
      }
      $('#heading').textContent = 'Ricerche più popolari';
      grid.className = 'search-list';
      grid.replaceChildren(...uniqueSuggested.map(item => searchResultRow(item)));
      collections.replaceChildren();
      $('#empty').textContent = '';
    }
  } else if (tab === 'all') {
    $('#heading').textContent = '';
    const sections = [];
    grid.className = 'rail';
    grid.replaceChildren(...idx.nonSite.map(item => card(item)));

    const addSec = sec => { if (sec) sections.push(sec); };
    addSec(buildRailSection('trending', 'I titoli del momento', idx.trending, {limit: 30, noMore: true, brandMark: true}));
    addSec(buildRailSection('top10', 'Top 10 oggi', idx.top10, {ranked: true, limit: 10, noMore: true}));
    addSec(buildRailSection('latest', 'Nuove uscite', idx.latest, {limit: 30, noMore: true}));
    addSec(buildRailSection('topAnime', 'Top 10 Anime', idx.topAnime, {ranked: true, limit: 10, noMore: true}));
    addSec(buildRailSection('latestAnime', 'Nuovi Anime', idx.latestAnime, {limit: 30, noMore: true}));
    addSec(buildRailSection('series', 'Serie TV', idx.series, {showCount: true, brandMark: true}));
    addSec(buildRailSection('movies', 'Film', idx.movies, {showCount: true}));
    addSec(buildRailSection('anime', 'Anime', idx.anime, {showCount: true}));
    addSec(buildRailSection('others', 'Altri titoli', idx.others));
    collections.replaceChildren(...sections);
    $('#empty').textContent = '';
  } else {
    let filtered = [];
    if (tab === 'series') filtered = sortItems(idx.series);
    else if (tab === 'movies') filtered = sortItems(idx.movies);
    else if (tab === 'anime') filtered = sortItems(idx.anime);
    else if (tab === 'fav') filtered = idx.all.filter(i => state.favorites.includes(i.id));
    else if (tab === 'resume') filtered = getStartedItems(idx.all);

    $('#heading').textContent = filtered.length
      ? `${labels[tab]} · ${filtered.length.toLocaleString('it')}`
      : labels[tab];
    const limit = visiblePerSection.get('tab:' + tab) || 60;
    grid.className = tab === 'resume' ? 'continue-grid' : 'poster-grid';
    grid.replaceChildren(...filtered.slice(0, limit).map(item => card(item, {wide: tab === 'resume'})));
    collections.replaceChildren();
    if (filtered.length > limit) {
      const more = document.createElement('button');
      more.className = 'more-btn';
      more.type = 'button';
      more.textContent = `Mostra altri (${limit} di ${filtered.length.toLocaleString('it')})`;
      more.onclick = () => {
        visiblePerSection.set('tab:' + tab, limit + 60);
        render();
      };
      collections.append(more);
    }
    $('#empty').textContent = filtered.length ? '' :
      tab === 'fav' ? 'Aggiungi film e serie con “＋ La mia lista” per ritrovarli qui.' :
      tab === 'resume' ? 'Qui ritroverai i film e gli episodi iniziati.' :
      'Nessun titolo in questa categoria.';
  }

  document.querySelectorAll('[data-tab]').forEach(button =>
    button.setAttribute('aria-pressed', String(button.dataset.tab === tab))
  );
  document.querySelectorAll('[data-sort]').forEach(button =>
    button.setAttribute('aria-pressed', String(button.dataset.sort === sortMode))
  );
  document.querySelectorAll('[data-bnav]').forEach(button => {
    const key = button.dataset.bnav;
    const pressed = inSearch ? key === 'search' : (key === tab || (key === 'all' && (tab === 'series' || tab === 'movies' || tab === 'anime')));
    button.setAttribute('aria-pressed', String(pressed));
  });
}

/* --- Native Player Launch Helper --- */
function launchNativePlayer(url, id, seconds, referer, meta = {}) {
  if (!window.LumaSites) return;
  if (window.LumaSites.playStreamWithAlt) {
    window.LumaSites.playStreamWithAlt(
      url, id, Math.floor(seconds || 0), referer || '',
      meta.title || '', meta.subtitle || '', Boolean(meta.hasNext), meta.nextLabel || '',
      meta.altUrl || '', meta.altReferer || ''
    );
  } else if (window.LumaSites.playStreamWithMeta) {
    window.LumaSites.playStreamWithMeta(
      url, id, Math.floor(seconds || 0), referer || '',
      meta.title || '', meta.subtitle || '', Boolean(meta.hasNext), meta.nextLabel || ''
    );
  } else {
    window.LumaSites.playStream(url, id, Math.floor(seconds || 0), referer || '');
  }
}

/* --- Netflix Title Detail & Series/Episode Picker --- */
function setDetailStatus(msg) {
  const el = $('#detail-status');
  el.textContent = msg;
  el.hidden = !msg;
}

function updateDetailFavButton(item) {
  const selected = state.favorites.includes(item.id);
  const btn = $('#detail-fav');
  if (btn) btn.classList.toggle('active', selected);
  const path = $('#detail-fav-svg path');
  if (path) path.setAttribute('d', selected ? ICON_CHECK_PATH : ICON_PLUS_PATH);
  const lbl = $('#detail-fav-text');
  if (lbl) lbl.textContent = selected ? 'Nella mia lista' : 'La mia lista';
}

function updateDetailLikeButton(item) {
  if (!Array.isArray(state.liked)) state.liked = [];
  const liked = state.liked.includes(item.id);
  const btn = $('#detail-like');
  if (btn) btn.classList.toggle('liked', liked);
  const lbl = $('#detail-like-text');
  if (lbl) lbl.textContent = liked ? 'Piaciuto' : 'Valuta';
}

function renderDetailMeta(info) {
  const metaEl = $('#detail-meta');
  metaEl.replaceChildren();
  if (info.score) {
    const match = document.createElement('span');
    match.className = 'nf-match';
    match.textContent = scoreToMatch(info.score) || ('★ ' + info.score);
    metaEl.append(match);
  }
  if (info.year) {
    const yr = document.createElement('span');
    yr.textContent = String(info.year);
    metaEl.append(yr);
  }
  if (info.extra) {
    const ex = document.createElement('span');
    ex.textContent = info.extra;
    metaEl.append(ex);
  }
  const hd = document.createElement('span');
  hd.className = 'nf-hd-box';
  hd.textContent = (info.quality || 'HD').toUpperCase();
  metaEl.append(hd);
  if (info.genres) {
    const gn = document.createElement('span');
    gn.textContent = info.genres;
    metaEl.append(gn);
  }
}

function syncDetailTabs() {
  const epSec = $('#detail-episodes-section');
  const relSec = $('#detail-related-section');
  const tabsBar = $('#detail-tabs');
  const relHeading = $('#detail-related-heading');
  const hasEps = Boolean(epSec && epSec.dataset.hasContent === '1');
  const hasRel = Boolean(relSec && relSec.dataset.hasContent === '1');

  if (hasEps && hasRel) {
    tabsBar.hidden = false;
    relHeading.hidden = true;
    epSec.hidden = activeDetailTab !== 'episodes';
    relSec.hidden = activeDetailTab !== 'related';
    $('#dtab-episodes').classList.toggle('active', activeDetailTab === 'episodes');
    $('#dtab-related').classList.toggle('active', activeDetailTab === 'related');
  } else {
    tabsBar.hidden = true;
    relHeading.hidden = false;
    epSec.hidden = !hasEps;
    relSec.hidden = !hasRel;
  }
}

function getNextEpisodeInfo(detail, ep) {
  const idx = detail.episodes.findIndex(e => e.id === ep.id);
  const isAnime = isAnimeAdapter(detail.adapter);
  if (idx >= 0 && idx + 1 < detail.episodes.length) {
    const nextEp = detail.episodes[idx + 1];
    return {
      sameSeason: true,
      ep: nextEp,
      seasonNumber: detail.loadedSeasonNumber || 1,
      label: isAnime
        ? `Episodio ${nextEp.number}`
        : `S${detail.loadedSeasonNumber}:E${nextEp.number} · ${nextEp.name}`
    };
  }
  if (isAnime && Array.isArray(detail.ranges)) {
    const rIdx = detail.ranges.findIndex(r => r.start === detail.loadedRangeStart);
    if (rIdx >= 0 && rIdx + 1 < detail.ranges.length) {
      const nextRange = detail.ranges[rIdx + 1];
      return {
        sameSeason: false,
        nextRangeStart: nextRange.start,
        label: `Episodio ${nextRange.start}`
      };
    }
    return null;
  }
  const sIdx = detail.seasons.findIndex(s => s.number === detail.loadedSeasonNumber);
  if (sIdx >= 0 && sIdx + 1 < detail.seasons.length) {
    const nextSeason = detail.seasons[sIdx + 1].number;
    return {
      sameSeason: false,
      seasonNumber: nextSeason,
      label: `Stagione ${nextSeason} · Episodio 1`
    };
  }
  return null;
}

function renderEpisodes(detail) {
  const section = $('#detail-episodes-section');
  const list = $('#episode-list');
  const select = $('#season-select');
  const langToggle = $('#anime-lang-toggle');
  const isAnime = isAnimeAdapter(detail.adapter);
  if (!isAnime && detail.type !== 'tv' && !detail.seasons.length && !detail.episodes.length) {
    section.dataset.hasContent = '0';
    syncDetailTabs();
    return;
  }
  section.dataset.hasContent = '1';
  syncDetailTabs();

  if (isAnime && detail.hasDub && detail.hasSub) {
    langToggle.hidden = false;
    langToggle.textContent = state.animeLang === 'ita' ? 'Audio: ITA (Dub)' : 'Audio: Sub ITA';
    langToggle.onclick = () => {
      state.animeLang = state.animeLang === 'ita' ? 'jpn' : 'ita';
      save();
      renderEpisodes(detail);
    };
  } else {
    langToggle.hidden = true;
  }

  select.replaceChildren();
  if (isAnime) {
    const ranges = detail.ranges?.length ? detail.ranges : [{start: 1, end: detail.episodes.length || 1, label: 'Episodi'}];
    for (const r of ranges) {
      const opt = document.createElement('option');
      opt.value = String(r.start);
      opt.textContent = r.label;
      if (r.start === detail.loadedRangeStart) opt.selected = true;
      select.append(opt);
    }
    select.hidden = ranges.length <= 1;
    select.onchange = () => loadAnimeRange(detail, Number(select.value));
  } else {
    select.hidden = false;
    const seasons = detail.seasons.length ? detail.seasons : [{number: detail.loadedSeasonNumber || 1}];
    for (const s of seasons) {
      const opt = document.createElement('option');
      opt.value = String(s.number);
      const count = s.episodesCount ? ` (${s.episodesCount} ep.)` : '';
      opt.textContent = `Stagione ${s.number}${count}`;
      if (s.number === detail.loadedSeasonNumber) opt.selected = true;
      select.append(opt);
    }
    select.onchange = () => loadSeason(detail, Number(select.value));
  }

  list.replaceChildren();
  if (!detail.episodes.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'Nessun episodio trovato.';
    list.append(empty);
    return;
  }
  for (const ep of detail.episodes) {
    const btn = document.createElement('button');
    btn.className = 'episode-card';
    btn.type = 'button';

    const top = document.createElement('div');
    top.className = 'episode-top';

    const thumb = document.createElement('div');
    thumb.className = 'episode-thumb';
    const imgSrc = ep.image || detail.backdrop || detail.image;
    if (imgSrc) {
      const img = document.createElement('img');
      img.src = imgSrc;
      img.alt = '';
      img.loading = 'lazy';
      thumb.append(img);
    }
    const playIcon = document.createElement('span');
    playIcon.className = 'episode-play-icon';
    playIcon.textContent = '▶';
    thumb.append(playIcon);

    const epKey = (isAnime ? 'au-ep:' : 'ep:') + ep.id;
    if (state.watchedEpisodes?.[epKey]) {
      const check = document.createElement('span');
      check.className = 'ep-watched';
      check.textContent = '✓';
      thumb.append(check);
    }
    if (state.progress[epKey] > 0 && state.durations[epKey] > 0) {
      const prog = document.createElement('progress');
      prog.max = state.durations[epKey];
      prog.value = state.progress[epKey];
      thumb.append(prog);
    }

    const info = document.createElement('div');
    info.className = 'episode-info';
    const epTitle = document.createElement('strong');
    epTitle.textContent = isAnime ? ep.name : `${ep.number}. ${ep.name}`;
    const epSub = document.createElement('small');
    if (isAnime) {
      const badges = [];
      if (ep.duration) badges.push(`${ep.duration} min`);
      if (ep.videoIdIta && ep.videoIdJpn) badges.push(state.animeLang === 'ita' ? 'ITA Dub' : 'Sub ITA');
      else if (ep.videoIdIta) badges.push('ITA Dub');
      else badges.push('Sub ITA');
      epSub.textContent = badges.join(' · ');
    } else {
      epSub.textContent = ep.duration ? `${ep.duration} min` : `Stagione ${detail.loadedSeasonNumber}`;
    }
    info.append(epTitle, epSub);

    top.append(thumb, info);
    btn.append(top);
    if (ep.plot) {
      const plot = document.createElement('p');
      plot.className = 'episode-plot';
      plot.textContent = ep.plot;
      btn.append(plot);
    }
    btn.onclick = () => playDetailEpisode(detail, ep);
    list.append(btn);
  }
}

async function loadAnimeRange(detail, start) {
  if ((detail.adapter === 'animeunity-at' || detail.adapter === 'animesaturn') && Array.isArray(detail.allEpisodes)) {
    const updated = {
      ...detail,
      loadedRangeStart: start,
      episodes: detail.allEpisodes.slice(start - 1, start - 1 + 100)
    };
    activeDetail.detail = updated;
    setDetailStatus('');
    renderEpisodes(updated);
    return;
  }
  const cacheKey = `au:${detail.id}:${start}`;
  const cached = seasonCache.get(cacheKey);
  if (cached) {
    activeDetail.detail = cached;
    setDetailStatus('');
    renderEpisodes(cached);
    return;
  }
  const seq = ++detailRequestSeq;
  setDetailStatus(`Caricamento episodi da ${start}…`);
  try {
    const updated = await fetchAnimeRangeDetail(detail, start);
    seasonCache.set(cacheKey, updated);
    if (seq !== detailRequestSeq || !$('#detail-dialog').open) return;
    activeDetail.detail = updated;
    setDetailStatus('');
    renderEpisodes(updated);
  } catch (err) {
    if (seq !== detailRequestSeq) return;
    setDetailStatus(err.message || 'Impossibile caricare gli episodi.');
  }
}

function renderRelated(detail) {
  const sec = $('#detail-related-section');
  const rail = $('#detail-related-rail');
  const list = Array.isArray(detail.related) ? detail.related : [];
  if (!list.length) {
    sec.dataset.hasContent = '0';
    syncDetailTabs();
    return;
  }
  sec.dataset.hasContent = '1';
  rail.replaceChildren(...list.map(rel => card(rel)));
  syncDetailTabs();
}

async function loadSeason(detail, seasonNumber) {
  const cacheKey = `${detail.id}:${seasonNumber}`;
  const cached = seasonCache.get(cacheKey);
  if (cached) {
    activeDetail.detail = cached;
    setDetailStatus('');
    renderEpisodes(cached);
    return;
  }
  const seq = ++detailRequestSeq;
  setDetailStatus(`Caricamento Stagione ${seasonNumber}…`);
  try {
    const updated = await fetchSeasonDetail(detail, seasonNumber);
    seasonCache.set(cacheKey, updated);
    if (seq !== detailRequestSeq || !$('#detail-dialog').open) return;
    activeDetail.detail = updated;
    setDetailStatus('');
    renderEpisodes(updated);
  } catch (err) {
    if (seq !== detailRequestSeq) return;
    setDetailStatus(err.message || 'Impossibile caricare la stagione.');
  }
}

async function playDetailEpisode(detail, ep) {
  const isAnimeSaturn = detail.adapter === 'animesaturn';
  const isAnimeAt = detail.adapter === 'animeunity-at';
  const isAnime = isAnimeAdapter(detail.adapter);
  const epId = (isAnime ? 'au-ep:' : 'ep:') + ep.id;
  const videoId = detail.adapter === 'animeunity'
    ? (state.animeLang === 'ita' ? (ep.videoIdIta || ep.videoIdJpn) : (ep.videoIdJpn || ep.videoIdIta))
    : 0;
  const watchUrl = (isAnimeSaturn || isAnimeAt) ? (ep.epUrl || detail.baseUrl)
    : detail.adapter === 'animeunity' ? `${detail.baseUrl}/${videoId}`
    : `${detail.watchUrl}?e=${ep.id}`;
  const isDub = isAnimeSaturn ? Boolean(detail.hasDub)
    : isAnimeAt ? (state.animeLang === 'ita' && ep.hasDub)
    : (videoId === ep.videoIdIta && ep.videoIdIta);
  const subLabel = isAnime
    ? `Episodio ${ep.number}` + (isDub ? ' · ITA' : ' · Sub ITA')
    : `S${detail.loadedSeasonNumber}:E${ep.number} · ${ep.name}`;
  const nextInfo = getNextEpisodeInfo(detail, ep);
  state.recentEpisodes[epId] = {
    id: epId,
    adapter: detail.adapter || 'sc',
    videoId,
    dataIds: ep.dataIds || '',
    animeLang: state.animeLang,
    title: isAnime ? `${detail.name} · Ep. ${ep.number}` : `${detail.name} · S${detail.loadedSeasonNumber}:E${ep.number}`,
    kind: isAnime ? 'Anime' : (ep.name || 'Episodio'),
    seriesName: detail.name,
    subtitle: subLabel,
    watchUrl,
    titleUrl: detail.baseUrl,
    image: ep.image || detail.backdrop || detail.image,
    backdrop: ep.image || detail.backdrop || detail.image,
    updatedAt: Date.now()
  };
  state.seriesLastEpisode[String(detail.id)] = {
    epId,
    adapter: detail.adapter || 'sc',
    videoId,
    dataIds: ep.dataIds || '',
    season: detail.loadedSeasonNumber || 1,
    number: ep.number,
    name: ep.name,
    watchUrl
  };
  save();
  activePlaybackContext = {type: 'episode', detail, ep, nextInfo};
  setDetailStatus(isAnime ? `Avvio Episodio ${ep.number}…` : `Avvio S${detail.loadedSeasonNumber}:E${ep.number}…`);
  try {
    const stream = isAnimeSaturn
      ? await resolveAnimeSaturnStream(ep.epUrl, detail.baseUrl)
      : isAnimeAt
        ? await resolveAnimeAtEpisodeStream(detail.baseUrl, ep.dataIds, state.animeLang)
        : detail.adapter === 'animeunity'
          ? await resolveAnimeEpisodeStream(detail, videoId)
          : await resolveWatchStream(watchUrl, detail.baseUrl);
    setDetailStatus('');
    launchNativePlayer(stream.url, epId, state.progress[epId] || 0, stream.referer || '', {
      title: detail.name,
      subtitle: subLabel,
      hasNext: Boolean(nextInfo),
      nextLabel: nextInfo?.label || '',
      altUrl: stream.altUrl || '',
      altReferer: stream.altReferer || ''
    });
  } catch (err) {
    setDetailStatus(err.message || 'Errore durante l’avvio dell’episodio.');
  }
}

async function playEpisodeDirectly(epItem) {
  if (!window.LumaSites) return;
  activePlaybackContext = null;
  updateSyncIndicator(`Avvio ${epItem.title}…`, 40, 100);
  try {
    const stream = epItem.adapter === 'animesaturn'
      ? await resolveAnimeSaturnStream(epItem.watchUrl, epItem.titleUrl || '')
      : epItem.adapter === 'animeunity-at' && epItem.dataIds
        ? await resolveAnimeAtEpisodeStream(epItem.titleUrl, epItem.dataIds, epItem.animeLang || state.animeLang)
        : epItem.adapter === 'animeunity' && epItem.videoId
          ? await resolveAnimeEpisodeStream(epItem.titleUrl, epItem.videoId)
          : await resolveWatchStream(epItem.watchUrl, epItem.titleUrl || '');
    updateSyncIndicator('');
    launchNativePlayer(stream.url, epItem.id, state.progress[epItem.id] || 0, stream.referer || '', {
      title: epItem.seriesName || epItem.title,
      subtitle: epItem.subtitle || epItem.kind || '',
      altUrl: stream.altUrl || '',
      altReferer: stream.altReferer || ''
    });
  } catch (err) {
    updateSyncIndicator('');
  }
}

async function playDetailMovie(item, detail) {
  const watchUrl = detail?.watchUrl;
  if (!watchUrl) {
    openCatalogEntry(item);
    return;
  }
  activePlaybackContext = {type: 'movie', item, detail};
  setDetailStatus('Avvio streaming…');
  try {
    const stream = await resolveWatchStream(watchUrl, detail.baseUrl || item.url);
    setDetailStatus('');
    launchNativePlayer(stream.url, item.id, state.progress[item.id] || 0, stream.referer || '', {
      title: detail.name || item.title,
      subtitle: [detail.year, detail.runtime ? detail.runtime + ' min' : ''].filter(Boolean).join(' · ')
    });
  } catch (err) {
    setDetailStatus(err.message || 'Impossibile avviare la riproduzione.');
  }
}

async function openTitleDetail(item) {
  const dialog = $('#detail-dialog');
  const seq = ++detailRequestSeq;
  activeDetail = {item, detail: null};
  dialog.scrollTop = 0;

  const hero = $('#detail-hero');
  const bg = item.backdrop || item.image || '';
  hero.style.backgroundImage = bg ? `url("${bg.replace(/"/g, '%22')}")` : 'none';
  $('#detail-badge').textContent = item.kind === 'Serie' ? 'SERIE' : (item.kind || 'FILM').toUpperCase();
  $('#detail-title').textContent = item.title;
  renderDetailMeta({
    score: item.score,
    year: item.year,
    extra: item.seasonsCount > 0 ? (item.seasonsCount + (item.seasonsCount === 1 ? ' stagione' : ' stagioni')) : ''
  });
  $('#detail-plot').textContent = '';
  activeDetailTab = 'episodes';
  $('#detail-episodes-section').dataset.hasContent = '0';
  $('#detail-related-section').dataset.hasContent = '0';
  syncDetailTabs();
  $('#detail-play').textContent = item.kind === 'Serie' ? '▶ Riproduci Ep. 1' : '▶ Riproduci';
  updateDetailFavButton(item);
  updateDetailLikeButton(item);
  $('#detail-fav').onclick = () => {
    const selected = state.favorites.includes(item.id);
    state.favorites = selected ? state.favorites.filter(id => id !== item.id) : [...state.favorites, item.id];
    save();
    updateDetailFavButton(item);
    updateHeroFavButton();
    render();
  };
  $('#detail-like').onclick = () => {
    if (!Array.isArray(state.liked)) state.liked = [];
    const liked = state.liked.includes(item.id);
    state.liked = liked ? state.liked.filter(id => id !== item.id) : [...state.liked, item.id];
    save();
    updateDetailLikeButton(item);
  };
  $('#detail-share').onclick = () => {
    const text = item.title + (item.url ? ' · ' + item.url : '');
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => setDetailStatus('Titolo copiato negli appunti.')).catch(() => setDetailStatus(item.title));
    } else {
      setDetailStatus(item.title);
    }
  };
  $('#detail-play').onclick = () => {
    const det = activeDetail?.detail;
    const detIsAnime = det && isAnimeAdapter(det.adapter);
    if (det && (det.type === 'tv' || detIsAnime || det.episodes.length)) {
      const last = state.seriesLastEpisode?.[String(det.id)];
      const prefix = detIsAnime ? 'au-ep:' : 'ep:';
      const searchList = Array.isArray(det.allEpisodes) ? det.allEpisodes : det.episodes;
      const matchEp = last && searchList.find(e => (prefix + e.id) === last.epId);
      if (matchEp) playDetailEpisode(det, matchEp);
      else if (last?.watchUrl) playEpisodeDirectly({
        id: last.epId,
        adapter: last.adapter || det.adapter,
        videoId: last.videoId,
        dataIds: last.dataIds,
        title: detIsAnime ? `${det.name} · Ep. ${last.number}` : `${det.name} · S${last.season}:E${last.number}`,
        seriesName: det.name,
        subtitle: detIsAnime ? `Episodio ${last.number}` : `S${last.season}:E${last.number} · ${last.name || ''}`,
        watchUrl: last.watchUrl,
        titleUrl: det.baseUrl
      });
      else if (det.episodes.length) playDetailEpisode(det, det.episodes[0]);
      else setDetailStatus('Nessun episodio disponibile.');
    } else {
      playDetailMovie(item, det);
    }
  };

  function applyDetailToDom(detail) {
    activeDetail.detail = detail;
    if (detail.backdrop || detail.image) {
      const updatedBg = detail.backdrop || detail.image;
      hero.style.backgroundImage = `url("${updatedBg.replace(/"/g, '%22')}")`;
    }
    const isAnime = isAnimeAdapter(detail.adapter);
    $('#detail-badge').textContent = isAnime ? 'ANIME' : (detail.type === 'tv' ? 'SERIE' : 'FILM');
    $('#detail-title').textContent = detail.name || item.title;
    let extra = '';
    if (isAnime && detail.ranges?.length) {
      const totalEp = detail.ranges[detail.ranges.length - 1].end;
      extra = `${totalEp} episodi`;
    } else if (detail.type === 'tv' && detail.seasons.length) {
      extra = detail.seasons.length + (detail.seasons.length === 1 ? ' stagione' : ' stagioni');
    } else if (detail.runtime > 0) {
      extra = detail.runtime + ' min';
    }
    renderDetailMeta({
      score: detail.score,
      year: detail.year,
      extra,
      quality: detail.quality || 'HD',
      genres: detail.genres.length ? detail.genres.slice(0, 3).join(', ') : ''
    });
    $('#detail-plot').textContent = detail.plot || '';

    const last = state.seriesLastEpisode?.[String(detail.id)];
    if (isAnime && last) {
      $('#detail-play').textContent = `▶ Riprendi Ep. ${last.number}`;
    } else if (isAnime && detail.episodes.length) {
      $('#detail-play').textContent = `▶ Riproduci Ep. ${detail.episodes[0].number}`;
    } else if (detail.type === 'tv' && last) {
      $('#detail-play').textContent = `▶ Riprendi S${last.season}:E${last.number}`;
    } else if (detail.type === 'tv' && detail.episodes.length) {
      $('#detail-play').textContent = `▶ Riproduci S${detail.loadedSeasonNumber}:E${detail.episodes[0].number}`;
    } else {
      $('#detail-play').textContent = '▶ Riproduci';
    }

    setDetailStatus('');
    renderEpisodes(detail);
    renderRelated(detail);
  }

  const cachedDetail = detailCache.get(item.url);
  if (cachedDetail) {
    applyDetailToDom(cachedDetail);
    if (!dialog.open) dialog.showModal();
    return;
  }

  setDetailStatus('Caricamento scheda…');
  if (!dialog.open) dialog.showModal();

  if (!window.LumaSites) {
    setDetailStatus('La riproduzione da siti è disponibile nell’app Android.');
    return;
  }
  try {
    const detail = await fetchTitleDetail(item.url, new URL(item.url).origin + '/');
    detailCache.set(item.url, detail);
    if (detail.episodes.length) seasonCache.set(`${detail.id}:${detail.loadedSeasonNumber}`, detail);
    if (seq !== detailRequestSeq || !dialog.open) return;
    applyDetailToDom(detail);

    if ((!item.image && detail.image) || (!item.backdrop && detail.backdrop)) {
      stageCatalogBatch([{...item, image: item.image || detail.image, backdrop: item.backdrop || detail.backdrop}]);
      render();
    }
  } catch (err) {
    if (seq !== detailRequestSeq) return;
    setDetailStatus('');
    if (err.message === 'Dettagli del titolo non trovati.') {
      dialog.close();
      openCatalogEntry(item);
    } else {
      setDetailStatus(err.message || 'Errore nel caricamento della scheda.');
    }
  }
}

/* --- Live Site Search (Multi-Site Debounced + Manual) --- */
async function triggerLiveSearch() {
  const rawQuery = $('#search').value.trim();
  const sites = getConnectedSites();
  if (!rawQuery || !sites.length || !window.LumaSites) return;
  const seq = ++searchSeq;
  const statusEl = $('#search-status');
  statusEl.hidden = false;
  statusEl.textContent = 'Ricerca online…';
  try {
    const batches = await Promise.all(
      sites.map(s => searchSiteLive(s.origin, rawQuery, s.adapter).catch(() => []))
    );
    if (seq !== searchSeq) return;
    const found = batches.flat();
    liveSearchQuery = rawQuery.toLocaleLowerCase('it');
    liveSearchItems = found;
    if (found.length) {
      stageCatalogBatch(found);
      statusEl.textContent = `${found.length} risultati online.`;
    } else {
      statusEl.textContent = 'Nessun risultato online.';
    }
    render();
  } catch (err) {
    if (seq !== searchSeq) return;
    statusEl.textContent = err.message || 'Ricerca online non riuscita.';
  }
}

/* --- Video playback & controls --- */
function remember() {
  if (!current || video.readyState < 1 || video.ended || video.currentTime < 1) return;
  state.progress[current.id] = video.currentTime;
  if (Number.isFinite(video.duration)) state.durations[current.id] = video.duration;
  save();
}

function openVideo(item) {
  if (item.mode === 'page') {
    openCatalogEntry(item);
    return;
  }
  const stream = videoAddress(item.url);
  if (stream && window.LumaSites) {
    if (item.mode === 'embed') {
      showUnavailablePlayer(item);
      return;
    }
    launchNativePlayer(stream.href, item.id, state.progress[item.id] || 0, item.referer || '', {
      title: item.title,
      subtitle: item.kind || ''
    });
    return;
  }
  current = item;
  lastSaved = 0;
  $('#playing').textContent = item.title;
  $('#message').textContent = '';
  $('#player').showModal();
  video.src = item.url;
  video.play().catch(() => { if (!video.error) $('#message').textContent = 'Premi ▶ per avviare il video.'; });
}

function showUnavailablePlayer(item) {
  $('#playing').textContent = item.title;
  $('#message').textContent = 'Questo titolo non espone un video diretto per il lettore Luma.';
  video.hidden = true;
  $('#player').showModal();
}

video.onloadedmetadata = () => {
  const position = current && state.progress[current.id];
  if (position && position < video.duration) video.currentTime = position;
};
video.ontimeupdate = () => {
  if (Date.now() - lastSaved > 2500) { remember(); lastSaved = Date.now(); }
};
video.onpause = remember;
video.onplaying = () => { $('#message').textContent = ''; };
video.onended = () => { if (current) { delete state.progress[current.id]; save(); } };
video.onerror = () => { if (current) $('#message').textContent = 'Video non disponibile.'; };
$('#player').onclose = () => {
  remember();
  current = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.hidden = false;
  render();
};
$('#close').onclick = () => $('#player').close();
$('#detail-close').onclick = () => $('#detail-dialog').close();
$('#detail-hero-play').onclick = () => $('#detail-play').click();
$('#onboarding-add').onclick = () => { renderConnectedSites(); $('#site-dialog').showModal(); };
$('#add-direct-link').onclick = () => { $('#site-dialog').close(); $('#formDialog').showModal(); };
$('#featured').onclick = event => {
  event.stopPropagation();
  if (!heroItem) return;
  if (heroItem.mode === 'page') openTitleDetail(heroItem);
  else openVideo(heroItem);
};
$('#featured-fav').onclick = event => {
  event.stopPropagation();
  if (!heroItem) return;
  const selected = state.favorites.includes(heroItem.id);
  state.favorites = selected ? state.favorites.filter(id => id !== heroItem.id) : [...state.favorites, heroItem.id];
  save();
  updateHeroFavButton();
  render();
};
$('#featured-info').onclick = event => {
  event.stopPropagation();
  if (heroItem?.mode === 'page') openTitleDetail(heroItem);
};
$('#hero-billboard').onclick = event => {
  if (event.target.closest('button')) return;
  if (!heroItem) return;
  if (heroItem.mode === 'page') openTitleDetail(heroItem);
  else openVideo(heroItem);
};
let heroTouchStartX = 0;
$('#hero-billboard').addEventListener('touchstart', ev => {
  heroTouchStartX = ev.touches?.[0]?.clientX || 0;
}, {passive: true});
$('#hero-billboard').addEventListener('touchend', ev => {
  if (!heroTouchStartX || heroItems.length < 2) return;
  const dx = (ev.changedTouches?.[0]?.clientX || 0) - heroTouchStartX;
  heroTouchStartX = 0;
  if (Math.abs(dx) > 48) {
    heroIndex = (heroIndex + (dx < 0 ? 1 : heroItems.length - 1)) % heroItems.length;
    renderHeroSlide();
  }
}, {passive: true});

$('#brand-home').onclick = () => {
  searchOpen = false;
  tab = 'all';
  $('#search').value = '';
  $('#search-status').hidden = true;
  window.scrollTo({top: 0, behavior: 'smooth'});
  render();
};
$('#header-search-btn').onclick = () => {
  searchOpen = true;
  render();
  setTimeout(() => $('#search').focus(), 40);
};
$('#search-back').onclick = () => {
  searchOpen = false;
  $('#search').value = '';
  clearTimeout(searchDebounce);
  $('#search-status').hidden = true;
  render();
};
document.querySelectorAll('[data-bnav]').forEach(button => {
  button.onclick = () => {
    const dest = button.dataset.bnav;
    if (dest === 'search') {
      searchOpen = true;
      render();
      setTimeout(() => $('#search').focus(), 40);
      return;
    }
    searchOpen = false;
    $('#search').value = '';
    $('#search-status').hidden = true;
    tab = dest;
    window.scrollTo({top: 0, behavior: 'smooth'});
    render();
  };
});
document.querySelectorAll('[data-dtab]').forEach(button => {
  button.onclick = () => {
    activeDetailTab = button.dataset.dtab;
    syncDetailTabs();
  };
});
window.addEventListener('scroll', () => {
  const hdr = $('#app-header');
  if (hdr) hdr.classList.toggle('scrolled', window.scrollY > 12);
}, {passive: true});

$('#cancel').onclick = () => $('#formDialog').close();
$('#search').oninput = () => {
  const q = $('#search').value.trim();
  clearTimeout(searchDebounce);
  $('#search-status').hidden = true;
  render();
  if (q.length >= 2 && getPrimarySiteOrigin() && window.LumaSites) {
    searchDebounce = setTimeout(triggerLiveSearch, 360);
  }
};
$('#search').onkeydown = event => {
  if (event.key === 'Enter' && getPrimarySiteOrigin()) {
    event.preventDefault();
    clearTimeout(searchDebounce);
    triggerLiveSearch();
  }
};
$('#search-clear').onclick = () => {
  $('#search').value = '';
  clearTimeout(searchDebounce);
  $('#search-status').hidden = true;
  render();
};
$('#site-search-btn').onclick = () => { clearTimeout(searchDebounce); triggerLiveSearch(); };
$('#header-refresh').onclick = () => {
  if (getConnectedSites().length) syncAllConnectedSites('delta');
};
$('#refresh-catalog').onclick = () => {
  if (getConnectedSites().length) syncAllConnectedSites('full');
};
document.querySelectorAll('[data-tab]').forEach(button => {
  button.onclick = () => {
    searchOpen = false;
    tab = button.dataset.tab;
    window.scrollTo({top: 0, behavior: 'smooth'});
    render();
  };
});
document.querySelectorAll('[data-sort]').forEach(button => {
  button.onclick = () => { sortMode = button.dataset.sort; render(); };
});
const form = $('#form');
form.oninput = () => { form.elements.url.setCustomValidity(''); form.elements.title.setCustomValidity(''); };
form.onsubmit = event => {
  event.preventDefault();
  const title = form.elements.title.value.trim();
  const url = new URL(form.elements.url.value);
  if (!title || url.protocol !== 'https:') {
    const field = title ? form.elements.url : form.elements.title;
    field.setCustomValidity(title ? 'Inserisci un link HTTPS.' : 'Inserisci un titolo.');
    field.reportValidity(); return;
  }
  state.added.unshift({id:'local-'+Date.now(),title,kind:form.elements.kind.value,url:url.href});
  save(); form.reset(); $('#formDialog').close();
  tab = 'all'; $('#search').value = ''; render();
};
window.goBack = () => {
  const dialog = $('dialog[open]');
  if (dialog) { dialog.close(); return true; }
  if (searchOpen || $('#search').value) {
    searchOpen = false;
    $('#search').value = '';
    $('#search-status').hidden = true;
    render();
    return true;
  }
  if (tab !== 'all') { tab = 'all'; render(); return true; }
  return false;
};

function videoAddress(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch (error) {
    return null;
  }
  return null;
}

window.streamPosition = async (id, seconds, duration, playNext = false) => {
  if (seconds > 0) state.progress[id] = seconds;
  else delete state.progress[id];
  if (duration > 0) state.durations[id] = duration;
  if (duration > 0 && (seconds === 0 || seconds / duration >= 0.9)) {
    if (!state.watchedEpisodes) state.watchedEpisodes = {};
    state.watchedEpisodes[id] = true;
  }
  save();
  if ($('#detail-dialog').open && activeDetail?.detail) {
    renderEpisodes(activeDetail.detail);
  }
  render();

  if (playNext && activePlaybackContext?.type === 'episode' && activePlaybackContext.nextInfo) {
    const {detail, nextInfo} = activePlaybackContext;
    if (nextInfo.sameSeason && nextInfo.ep) {
      playDetailEpisode(detail, nextInfo.ep);
    } else if (nextInfo.nextRangeStart) {
      if ((detail.adapter === 'animeunity-at' || detail.adapter === 'animesaturn') && Array.isArray(detail.allEpisodes)) {
        const nextRangeDetail = {
          ...detail,
          loadedRangeStart: nextInfo.nextRangeStart,
          episodes: detail.allEpisodes.slice(nextInfo.nextRangeStart - 1, nextInfo.nextRangeStart - 1 + 100)
        };
        if (activeDetail) activeDetail.detail = nextRangeDetail;
        if ($('#detail-dialog').open) renderEpisodes(nextRangeDetail);
        if (nextRangeDetail.episodes.length) playDetailEpisode(nextRangeDetail, nextRangeDetail.episodes[0]);
        return;
      }
      try {
        setDetailStatus(`Caricamento episodi da ${nextInfo.nextRangeStart}…`);
        const nextRangeDetail = await fetchAnimeRangeDetail(detail, nextInfo.nextRangeStart);
        seasonCache.set(`au:${detail.id}:${nextInfo.nextRangeStart}`, nextRangeDetail);
        if (activeDetail) activeDetail.detail = nextRangeDetail;
        if ($('#detail-dialog').open) renderEpisodes(nextRangeDetail);
        if (nextRangeDetail.episodes.length) playDetailEpisode(nextRangeDetail, nextRangeDetail.episodes[0]);
      } catch (err) {
        setDetailStatus(err.message || 'Impossibile avviare il prossimo episodio.');
      }
    } else if (!nextInfo.sameSeason) {
      try {
        setDetailStatus(`Caricamento Stagione ${nextInfo.seasonNumber}…`);
        const nextSeasonDetail = await fetchSeasonDetail(detail, nextInfo.seasonNumber);
        seasonCache.set(`${detail.id}:${nextInfo.seasonNumber}`, nextSeasonDetail);
        if (activeDetail) activeDetail.detail = nextSeasonDetail;
        if ($('#detail-dialog').open) renderEpisodes(nextSeasonDetail);
        if (nextSeasonDetail.episodes.length) {
          playDetailEpisode(nextSeasonDetail, nextSeasonDetail.episodes[0]);
        }
      } catch (err) {
        setDetailStatus(err.message || 'Impossibile avviare la stagione successiva.');
      }
    }
  }
};

/* --- In-App Auto-Updater (GitHub Releases) --- */
let pendingUpdateUrl = '';

window.onUpdateAvailable = (version, notes, apkUrl, sizeBytes) => {
  pendingUpdateUrl = apkUrl || '';
  if (!pendingUpdateUrl) return;
  const mb = sizeBytes > 0 ? ` · ${(sizeBytes / (1024 * 1024)).toFixed(1)} MB` : '';
  $('#update-title').textContent = `Nuova versione ${version} disponibile${mb}`;
  $('#update-notes').textContent = notes || 'Tocca Aggiorna per installare subito la nuova versione.';
  $('#update-go').disabled = false;
  $('#update-go').textContent = 'Aggiorna';
  $('#update-prog-wrap').hidden = true;
  $('#update-banner').hidden = false;
  const msg = $('#update-check-msg');
  if (msg) { msg.textContent = `Trovata versione ${version}!`; msg.hidden = false; }
};

window.onUpdateProgress = percent => {
  $('#update-prog-wrap').hidden = false;
  $('#update-prog-fill').style.width = `${Math.max(0, Math.min(100, percent))}%`;
  $('#update-go').textContent = `${percent}%`;
  $('#update-notes').textContent = `Download aggiornamento in corso (${percent}%)…`;
};

window.onUpdateStatus = (kind, message) => {
  const goBtn = $('#update-go');
  if (kind === 'uptodate') {
    const msg = $('#update-check-msg');
    if (msg) { msg.textContent = message; msg.hidden = false; }
    return;
  }
  $('#update-notes').textContent = message;
  if (kind === 'error' || kind === 'permission') {
    goBtn.disabled = false;
    goBtn.textContent = kind === 'permission' ? 'Installa' : 'Riprova';
  } else if (kind === 'installing') {
    goBtn.disabled = false;
    goBtn.textContent = 'Installa';
  }
};

$('#update-go').onclick = () => {
  if (!pendingUpdateUrl || !window.LumaSites?.downloadUpdate) return;
  $('#update-go').disabled = true;
  $('#update-go').textContent = '0%';
  $('#update-prog-wrap').hidden = false;
  $('#update-prog-fill').style.width = '5%';
  $('#update-notes').textContent = 'Avvio download…';
  window.LumaSites.downloadUpdate(pendingUpdateUrl);
};
$('#update-dismiss').onclick = () => { $('#update-banner').hidden = true; };
$('#check-update-btn').onclick = () => {
  const msg = $('#update-check-msg');
  if (!window.LumaSites?.checkForUpdate) {
    msg.textContent = 'Disponibile solo nell’app Android.';
    msg.hidden = false;
    return;
  }
  msg.textContent = 'Controllo aggiornamenti…';
  msg.hidden = false;
  window.LumaSites.checkForUpdate(true);
};
if (window.LumaSites?.getAppVersion) {
  $('#app-version-label').textContent = 'Luma v' + window.LumaSites.getAppVersion();
}

render();
catalogReady.then(() => {
  render();
  if (getConnectedSites().length && window.LumaSites) {
    syncAllConnectedSites('delta');
  }
  if (window.LumaSites?.checkForUpdate) {
    window.LumaSites.checkForUpdate(false);
  }
}).catch(() => {
  const status = $('#catalog-progress');
  status.hidden = false;
  status.textContent = 'Archivio locale dei titoli non disponibile.';
});
