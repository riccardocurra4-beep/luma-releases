'use strict';

const importedCatalog = new Map();
const dirtyCatalog = new Map();
let catalogRevision = 0;
let flushTimer = 0;
let flushing = null;

const catalogDatabase = new Promise((resolve, reject) => {
  const request = indexedDB.open('luma-catalog', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('titles', {keyPath:'url'});
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const catalogReady = catalogDatabase.then(database => new Promise((resolve, reject) => {
  const request = database.transaction('titles').objectStore('titles').getAll();
  request.onsuccess = () => {
    for (const item of request.result) {
      item._q = buildSearchKey(item);
      importedCatalog.set(item.url, item);
    }
    catalogRevision++;
    resolve();
  };
  request.onerror = () => reject(request.error);
}));

function buildSearchKey(item) {
  return [item.title, item.year, item.kind].filter(Boolean).join(' ').toLocaleLowerCase('it');
}

function mergeCatalogItem(existing, incoming) {
  if (!existing) {
    incoming._q = buildSearchKey(incoming);
    return incoming;
  }
  const mergedCategories = Array.from(new Set([
    ...(Array.isArray(existing.categories) ? existing.categories : []),
    ...(Array.isArray(incoming.categories) ? incoming.categories : [])
  ]));
  const merged = {
    ...existing,
    ...incoming,
    image: incoming.image || existing.image || '',
    backdrop: incoming.backdrop || existing.backdrop || '',
    score: incoming.score || existing.score || '',
    year: incoming.year || existing.year || '',
    seasonsCount: incoming.seasonsCount || existing.seasonsCount || 0,
    rank: incoming.rank || existing.rank || 0,
    categories: mergedCategories
  };
  merged._q = buildSearchKey(merged);
  return merged;
}

function stripTransient(item) {
  if (!('_q' in item)) return item;
  const copy = {...item};
  delete copy._q;
  return copy;
}

function stageCatalogBatch(items) {
  let added = 0;
  for (const item of items) {
    if (!item?.url) continue;
    const prev = importedCatalog.get(item.url);
    if (!prev) added++;
    const merged = mergeCatalogItem(prev, item);
    importedCatalog.set(merged.url, merged);
    dirtyCatalog.set(merged.url, merged);
  }
  if (items.length) catalogRevision++;
  if (dirtyCatalog.size >= 360) {
    flushCatalogToDb().catch(() => {});
  } else {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => { flushCatalogToDb().catch(() => {}); }, 900);
  }
  return added;
}

async function flushCatalogToDb() {
  clearTimeout(flushTimer);
  if (flushing) {
    await flushing;
    if (!dirtyCatalog.size) return;
  }
  if (!dirtyCatalog.size) return;
  const batch = [...dirtyCatalog.values()].map(stripTransient);
  dirtyCatalog.clear();
  flushing = (async () => {
    await catalogReady;
    const database = await catalogDatabase;
    await new Promise((resolve, reject) => {
      const transaction = database.transaction('titles', 'readwrite');
      const titles = transaction.objectStore('titles');
      for (const item of batch) titles.put(item);
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
  })();
  try {
    await flushing;
  } finally {
    flushing = null;
  }
}

async function storeCatalogBatch(items) {
  await catalogReady;
  const database = await catalogDatabase;
  const merged = items.map(item => mergeCatalogItem(importedCatalog.get(item.url), item));
  await new Promise((resolve, reject) => {
    const transaction = database.transaction('titles', 'readwrite');
    const titles = transaction.objectStore('titles');
    for (const item of merged) titles.put(stripTransient(item));
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
  for (const item of merged) {
    importedCatalog.set(item.url, item);
    dirtyCatalog.delete(item.url);
  }
  if (merged.length) catalogRevision++;
}
