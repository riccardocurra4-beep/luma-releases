# Luma PWA (v1.25)

Versione **Progressive Web App (PWA)** completa di **Luma** con interfaccia identica a **Netflix**, installabile direttamente sulla schermata Home di **iPhone, iPad, Android, Windows e Mac** senza bisogno di App Store, Xcode o AltStore.

---

## Avvio rapido sul PC (Locale)
Non serve installare alcun pacchetto `npm` (zero dipendenze esterne, solo Node.js):
1. Fai doppio clic su **`avvia-luma-pwa.bat`** oppure esegui da terminale:
   ```bash
   node server.js
   ```
2. Si aprirà su **`http://localhost:3000`** (e potrai installarla subito come app desktop da Chrome/Edge cliccando l'icona di installazione nella barra indirizzi).

---

## Installazione su iPhone / iPad e Android (HTTPS gratis online)
Per installare la PWA con Service Worker su iPhone/Android serve un indirizzo **HTTPS**. Puoi pubblicare questa cartella gratuitamente in 1 minuto:

### Opzione A — Render.com (consigliato per streaming HLS lungo)
1. Carica la cartella `Luma-PWA` su un repository GitHub (anche privato).
2. Su [render.com](https://render.com) → **New +** → **Blueprint** (o **Web Service**) → seleziona il repository (usa automaticamente `render.yaml` e `node server.js`).
3. Apri il link `https://...onrender.com` generato.

### Opzione B — Vercel
1. Carica la cartella `Luma-PWA` su GitHub oppure esegui `npx vercel` nella cartella.
2. Vercel serve automaticamente `public/` e le funzioni serverless `api/fetch.js`, `api/verify.js`, `api/proxy.js`.

### Come aggiungerla alla Home
- **iPhone / iPad (Safari)**: apri il link HTTPS → tocca **Condividi** (`↑`) → **Aggiungi alla schermata Home** → **Aggiungi**. L'app si aprirà a schermo intero con icona Luma nera/rossa!
- **Android (Chrome)**: tocca il banner **Installa Luma** in alto oppure menu `⋮` → **Installa app**.
- **PC / Mac (Chrome / Edge)**: clicca l'icona **Installa** nella barra degli indirizzi.

---

## Architettura inclusa
- `public/`: App Shell completa con grafica Netflix, `manifest.webmanifest`, `sw.js` (Service Worker offline-first), `pwa-bridge.js` (bridge `LumaSites` + player fullscreen integrato) e icone `180/192/512px`.
- `server.js` + `lib/proxy-core.js` + `api/*.js`: backend zero-dipendenze che gestisce il fetch dei siti collegati (bypassando i blocchi CORS del browser con cookie e header `X-Inertia`), verifica i media e fa da proxy HLS `.m3u8` / MP4 `Range` preservando `Referer` e `User-Agent`.
