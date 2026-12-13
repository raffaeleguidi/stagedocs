# StageDocs

Lettore offline di Google Docs per testi e scalette, pensato per il palco: una PWA
senza dipendenze che gira su tablet (o laptop) e resta utilizzabile anche in modalità
aereo, con volta pagina da tastiera o da pedale USB che invia tasti (frecce, PagGiù, Spazio).

## Funzionalità

- **Ricerca su Google Drive** dei propri Google Docs e download in locale.
- **Setlist multiple**: crea, rinomina, riordina ed elimina set; ogni set ha un
  documento **Indice** raggiungibile con un tasto.
- **Link interni**: i link tra Google Docs vengono scaricati ricorsivamente e
  intercettati nel reader, così l'indice naviga i brani anche offline.
- **Modalità Palco**: schermo intero, wake lock (lo schermo non si spegne), barre
  nascoste e testo ingrandito.
- **Paginate orizzontali** senza tagli di riga, con dimensione testo regolabile.
- **Tasti/pedale configurabili** per pagina, brano e indice.
- **Offline-first**: contenuti in IndexedDB, app shell in cache via service worker.

## Requisiti

- Un browser moderno (Chrome/Edge su Android, Safari su iPadOS) servito in **HTTPS**
  oppure da `localhost`.
- Un **Google OAuth 2.0 Client ID** con le API Drive e Docs abilitate, e gli scope:
  - `https://www.googleapis.com/auth/drive.readonly`
  - `https://www.googleapis.com/auth/documents.readonly`

La procedura completa è in [GUIDA_CONFIGURAZIONE_OAUTH.md](GUIDA_CONFIGURAZIONE_OAUTH.md).

## Avvio in locale

Non c'è nulla da compilare né da installare: sono file statici.

```bash
npx serve -l 8080 .
```

Poi apri <http://localhost:8080>, incolla il Client ID in **⚙️ Impostazioni** e premi
**Connetti Account Google**.

> L'origine autorizzata nel Google Cloud Console deve corrispondere esattamente
> all'URL da cui apri l'app (senza `/` finale), ad esempio
> `http://localhost:8080` oppure `https://tuo-dominio.it`.

## Deploy

Qualsiasi hosting statico con HTTPS va bene (GitHub Pages, Cloudflare Pages, Netlify).
Carica `index.html`, `style.css`, `app.js`, `sw.js`, `manifest.json` e apri l'URL nel
browser del tablet, quindi usa **Aggiungi a schermata Home** per installarla come app.

## Uso rapido

1. Crea un set con **+ Set**.
2. **🔍 Docs** → cerca il documento Indice → **+ Aggiungi & Scarica** (lascia attiva
   l'opzione di download ricorsivo dei link).
3. **📌 Imposta brano aperto come Indice** nella sidebar.
4. Prima di suonare, **↻ Tutto il Set** per sincronizzare tutto in locale.
5. **🎤 Modalità Palco** e via: `→` / `PagGiù` / `Spazio` per pagina, `N` / `P` per
   brano, `I` per l'indice, `Esc` per uscire.

## Struttura del progetto

```
index.html   Shell statica: topbar, sidebar, reader, footer, modali.
app.js       Tutta la logica: IndexedDB, OAuth GIS, API Drive/Docs, setlist,
             paginazione, modalità palco, scorciatoie.
style.css    CSS scritto a mano; il layout a colonne gestisce le paginate.
sw.js        Service worker cache-first per l'app shell (solo same-origin).
manifest.json  Metadati PWA.
```

Dati locali (IndexedDB `StageDocsDB`): store `docs` (testi convertiti in HTML),
`sets` (setlist), `meta` (impostazioni, set e documento attivi). Il token OAuth vive
solo in memoria e non viene mai salvato.

## Sviluppo

- Nessun build step, nessun package manager, nessun test automatico.
- Il service worker può servire file vecchi: fai un hard reload, oppure disregistra il
  SW da DevTools, oppure incrementa `CACHE_NAME` in `sw.js`.
- Se aggiungi file all'app shell, aggiorna `ASSETS` in `sw.js`.
- Interfaccia e messaggi sono in italiano: mantieni la stessa lingua per le stringhe utente.
