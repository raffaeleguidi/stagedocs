# Guida alla Configurazione — StageDocs PWA (Google Cloud OAuth & API)

Questa guida spiega come configurare **Google Cloud Console** per autorizzare la web app **StageDocs** a cercare i tuoi Google Docs, leggerne i contenuti (inclusi i link interni per la pagina Indice) e salvarli offline sul tablet.

---

## 1. Creare il progetto su Google Cloud Console

1. Apri [Google Cloud Console](https://console.cloud.google.com/).
2. Clicca sul selettore progetti in alto a sinistra e premi **Nuovo progetto**.
3. Inserisci un nome (es. `StageDocs-PWA`) e clicca su **Crea**.
4. Assicurati che il nuovo progetto sia selezionato nella barra superiore.

---

## 2. Abilitare Google Drive API e Google Docs API

1. Dal menu principale vai su **API e servizi > Libreria**.
2. Cerca **Google Drive API**, aprila e clicca su **Abilita**.
3. Torna alla **Libreria**, cerca **Google Docs API**, aprila e clicca su **Abilita**.

---

## 3. Configurare la schermata di consenso OAuth (Google Auth Platform)

1. Nel menu laterale apri **Google Auth Platform** (oppure **API e servizi > Schermata di consenso OAuth**).
2. Clicca su **Inizia** (se è la prima volta che configuri OAuth nel progetto).
3. **Informazioni sull'app:**
   - **Nome app:** `StageDocs`
   - **Email di assistenza utente:** seleziona il tuo indirizzo email.
4. **Pubblico (Audience):**
   - Scegli **Esterno** (necessario per account `@gmail.com` personali).
5. **Informazioni di contatto:** inserisci la tua email, accetta i termini e clicca su **Crea**.
6. **Aggiungere gli Utenti di test (fondamentale finché l'app resta in modalità Test):**
   - Vai nella sezione **Pubblico (Audience)** di Google Auth Platform.
   - Sotto **Utenti di test**, clicca su **+ Aggiungi utenti**.
   - Inserisci il tuo indirizzo Google (e quello di eventuali altri componenti della band).
   - *Nota:* lasciando l'app in stato **Testing**, non serve sottoporla alla verifica pubblica di Google.
7. **Configurare gli Ambiti (Data Access / Scopes):**
   - Vai su **Accesso ai dati (Data Access)** > **Aggiungi o rimuovi ambiti**.
   - Aggiungi questi due scope in sola lettura:
     - `https://www.googleapis.com/auth/drive.readonly` *(per cercare i Google Docs su Drive)*
     - `https://www.googleapis.com/auth/documents.readonly` *(per leggere testi e link interni)*
   - Salva.

---

## 4. Creare il Client ID OAuth 2.0

1. Vai su **Google Auth Platform > Client** (oppure **API e servizi > Credenziali**).
2. Clicca su **Crea client** (o **Crea credenziali > ID client OAuth**).
3. Seleziona **Tipo di applicazione: Applicazione web**.
4. Inserisci un nome (es. `StageDocs Tablet`).
5. Sotto **Origini JavaScript autorizzate** clicca su **+ Aggiungi URI** e inserisci l'indirizzo esatto da cui aprirai l'app (senza `/` finale):
   - Per test in locale: `http://localhost:8080`
   - Per hosting web (GitHub Pages, Netlify, Cloudflare Pages, ecc.): `https://tuo-dominio.it`
6. Clicca su **Crea** e copia il **Client ID** (formato: `xxxxxxxxxxxx-xxxxxxxxxxxxxxxx.apps.googleusercontent.com`).

---

## 5. Avviare e installare la PWA sul tablet

1. Ospita i file della cartella (`index.html`, `style.css`, `app.js`, `sw.js`, `manifest.json`) su un server HTTPS (es. Cloudflare Pages, GitHub Pages, Netlify) oppure in locale con:
   ```bash
   npx serve -l 8080 .
   ```
2. Apri l'URL nel browser del tablet (Chrome su Android / Safari su iPad) e usa **Aggiungi a schermata Home** per installarla come app standalone.
3. Tocca **⚙️ Impostazioni** nell'app, incolla il **Client ID**, salva e premi **Connetti Account Google**.

---

## 6. Flusso consigliato prima di salire sul palco

1. **Crea un Set** dal menu in alto (`+ Set`) e selezionalo.
2. **Carica la pagina Indice:** premi **🔍 Docs**, cerca il documento Google Docs che contiene i link ai vari brani, lascia spuntata l'opzione *"Scarica automaticamente anche tutti i Google Docs linkati all'interno"* e premi **+ Aggiungi & Scarica**.
3. Imposta il documento appena aperto come Indice del set cliccando su **📌 Imposta brano aperto come Indice** nella sidebar.
4. Prima del concerto (quando sei ancora connesso), premi **↻ Tutto il Set** per aggiornare tutti i testi in IndexedDB.
5. Attiva la modalità aereo sul tablet, premi **🎤 (Modalità Palco)** e usa i tasti o il pedale (`Freccia Destra` / `PagGiù` / `Spazio` per voltare pagina, `I` per tornare all'Indice, `N` / `P` per brano successivo/precedente).
