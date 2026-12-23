# Training Sync Hub — Corsa & Calcio (Garmin + Footbar → Google Drive & AI Mirror)

> Pipeline serverless in **Google Apps Script** per unificare allenamenti di **corsa** e **calcio** da **Garmin Connect Personal API** (`.fit` binari) e **Footbar API v2** in un archivio personale privato su Google Drive, pronto per analisi AI e gestibile da una Web App mobile-first.

![Google Apps Script](https://img.shields.io/badge/Google%20Apps%20Script-V8-4285F4?logo=google&logoColor=white)
![Garmin Personal API](https://img.shields.io/badge/Garmin-Personal%20API-007CC3?logo=garmin&logoColor=white)
![Footbar API v2](https://img.shields.io/badge/Footbar-API%20v2-10B981)
![Google Workspace](https://img.shields.io/badge/Google-Sheets%20%7C%20Drive%20%7C%20Docs-34A853?logo=googledrive&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

---

## Panoramica e problema risolto

Chi alterna **corsa** e **calcio** si scontra spesso con dati frammentati su piattaforme incompatibili:
- **Garmin** registra dati GPS, lap, zone cardio e serie temporali in file binari `.fit`, ma espone metriche limitate per il carico specifico del calcio.
- **Footbar** (sensore da gamba) misura volumi per fasce di velocità, alta intensità (`HSR+`), sprint e velocità massima, ma su piano gratuito (*Discovery*) impone un limite stretto di **100 chiamate API a settimana**.
- **Google Sheets** è comodo come database tabellare, ma gli assistenti AI collegati a Google Drive spesso leggono solo un'anteprima parziale dei fogli estesi, perdendo lo storico completo e i parziali.

Questo progetto risolve il problema in modo **100% serverless e privato (zero server esterni, zero costi di hosting)**:
1. Importa in modo **incrementale e manuale** (nessun trigger automatico indesiderato, così puoi ritagliare/pulire un'attività prima del sync) le sessioni Garmin e Footbar nel tuo Google Sheet personale.
2. Analizza i file binari `.fit` direttamente in JavaScript puro dentro Apps Script per estrarre lap reali, serie temporali CSV campionate e flag oggettivi su anomalie/pause.
3. Mantiene aggiornato un **Google Doc mirror (`Storico_Allenamenti_AI`)** in formato compatto pipe-delimited (`|`), permettendo a qualsiasi assistente AI con accesso al tuo Drive di leggere l'intero storico, i parziali recenti, i feedback soggettivi (RPE/tag) e il diario extra senza limiti di anteprima tabellare.

---

## Funzionalità principali

- **Parser binario `.fit` in Apps Script (`src/FitParser.gs`):**
  - Scritto in JavaScript puro (zero dipendenze esterne), supporta header 12/14 byte, file concatenati, endianness LE/BE, *Developer Data Fields*, *Compressed Timestamp Headers* e valori sentinella FIT.
  - Estrae messaggi `lap` (19), `record` (20) e `session` (18), zone FC (`hrTimeInZone_1..5`), cadenza normalizzata in SPM reali e Training Effect.
  - **Flag oggettivi automatici in `Note`** (senza mai alterare i dati grezzi): picco FC oltre soglia configurabile (`FC_MAX_THRESHOLD`), possibili spike ottici isolati (`>= 25 bpm` in `<= 5s` con rientro rapido) e pause lunghe nei lap (`>= 30s`).
  - Fallback automatico su `summaryDTO`/`splitSummaries` se un'attività non dispone di file `.fit`.
- **Integrazione Footbar API v2 parsimoniosa (`src/FootbarClient.gs`):**
  - Autenticazione OAuth 2.0 ufficiale (con supporto opzionale PKCE `S256` e verifica `state` timing-safe).
  - Ottimizzata per il piano gratuito *Discovery* (100 req / 7 giorni): confronta gli ID già importati prima di chiamare `/v2/session/detail/` e monitora le chiamate effettuate negli ultimi 7 giorni con spia semaforica in dashboard.
  - Estrae solo metriche fisiche di corsa e carico (durata, distanza, tempo attivo %, fasce di velocità, `HSR+`, numero sprint, velocità max), escludendo statistiche tecniche.
- **Deduplicazione multi-sensore in dashboard (`src/WebApp.gs`):**
  - Nello Sheet `Corsa` e `Calcio` restano tutte le righe originali distinte per `Fonte` (`Garmin` vs `Footbar`).
  - Nel riepilogo settimanale della dashboard, le sessioni di calcio registrate con entrambi i sensori entro **±90 minuti** nella stessa data vengono contate come **1 sola seduta**, separando *Campo grande* dal calcio *Indoor / Ridotto* (configurabile tramite `INDOOR_SOCCER_KEYWORDS`).
- **Web App responsive mobile-first (accesso `Solo io`):**
  - Protetta nativamente dal tuo account Google (`access: MYSELF`), `doGet` strettamente in sola lettura e azioni di sincronizzazione eseguite solo su clic esplicito (`doPost`).
  - **Panoramica:** countdown gara obiettivo opzionale (visibile solo se configurato), confronto settimana ISO in corso vs precedente, pulsanti sync (*Garmin + Footbar*, *Solo Garmin*, *Solo Footbar*, *Rigenera Riepilogo & Doc AI*), contatori archivio, stato connessioni e footer con spie di manutenzione (quota Footbar 7 gg + scadenza chiave Garmin 365 gg).
  - **Ultime 5:** accordion rapido per modificare il titolo di una sessione e salvare `Feedback_Utente` strutturato (RPE 1–10, tag di contesto/seduta e nota breve) tramite `google.script.run`, preservando sempre `Note_AI` e rigenerando il Doc AI.
  - **Diario Extra:** registro rapido per attività extra, sonno/stress, fastidi o pause, sincronizzato negli ultimi 60 giorni nel Doc AI.
- **Export CSV 5s + Google Doc AI Mirror (`src/DriveExporter.gs`, `src/DocExporter.gs`):**
  - Esporta serie temporali campionate ogni `CSV_SAMPLE_SECONDS` (default `5s`) in `Allenamenti/CSV/` con link cliccabili `RichTextValue` (indipendenti dalla lingua dello Sheet, zero errori `#ERROR!`).
  - Genera la scheda `Riepilogo` (< 20 righe: ultime 8 settimane ISO, ultimi 6 mesi, totale) e il Google Doc `Storico_Allenamenti_AI`.

---

## Architettura

### Flusso dati

```text
+--------------------+      +--------------------+
| Garmin Personal    |      | Footbar API v2     |
| API (.FIT + JSON)  |      | (OAuth 2.0 + JSON) |
+---------+----------+      +---------+----------+
          |                           |
          +-------------+-------------+
                        v
     +--------------------------------------+
     |       Google Apps Script (V8)        |
     |  SyncEngine + FitParser + Clients    |
     |  LockService + Anti-Timeout (4.5m)   |
     +------------------+-------------------+
                        |
       +----------------+----------------+
       |                |                |
       v                v                v
+--------------+ +--------------+ +---------------------+
| Google Sheet | | Google Drive | | Google Doc AI       |
| - Riepilogo  | | Allenamenti/ | | Storico_Allenamenti |
| - Corsa      | |   CSV/*.csv  | | _AI (pipe-delimited)|
| - Parziali   | | (camp. 5s)   | +----------+----------+
| - Calcio     | +--------------+            |
| - Diario     |                             v
+------+-------+                  +---------------------+
       |                          |  AI Assistant       |
       +---------> Web App <------+  (analisi storico   |
             (Solo io · Mobile)      senza troncamenti) |
                                  +---------------------+
```

### Struttura del repository

```text
.
├── .clasp.json.example        # Template configurazione clasp (copiare in .clasp.json)
├── .claspignore               # Esclude docs, test, README e file locali da clasp push
├── .gitignore                 # Esclude .clasp.json, segreti, file .fit/.csv e log
├── LICENSE                    # Licenza MIT
├── README.md                  # Documentazione del progetto
├── docs/
│   ├── AI_COACH_PROMPT.md     # Template istruzioni per configurare il tuo AI Coach
│   └── screenshots/           # Screenshot anonimizzati della Web App
└── src/
    ├── appsscript.json        # Manifest Apps Script (V8, Europe/Rome, Web App MYSELF, OAuth scopes)
    ├── Config.gs              # Costanti, gestione Script Properties (senza chiavi vuote), helper crypto/PKCE
    ├── FitParser.gs           # Parser binario Garmin .FIT puro JS + rilevazione anomalie/pause
    ├── GarminClient.gs        # Client Garmin Connect Personal API (API Key -> Bearer JWT in cache)
    ├── FootbarClient.gs       # Client OAuth 2.0 Footbar API v2 + monitoraggio quota 7 giorni
    ├── SheetWriter.gs         # Gestione schede, migrazioni sicure, ordinamento, Riepilogo, Feedback e Diario
    ├── DriveExporter.gs       # Export CSV campionati (record FIT o fallback summary) e riparazione link
    ├── DocExporter.gs         # Generazione Google Doc mirror Storico_Allenamenti_AI
    ├── SyncEngine.gs          # Orchestratore incrementale a blocchi con LockService e anti-timeout
    └── WebApp.gs              # Menu Google Sheet (onOpen), Web App responsive (doGet/doPost) e RPC UI
```

---

## Screenshot

| Desktop (Panoramica) | Mobile (Ultime 5 / Feedback) |
|---|---|
| ![Dashboard Desktop](docs/screenshots/dashboard-desktop.png) | ![Dashboard Mobile](docs/screenshots/dashboard-mobile.png) |

---

## Guida al setup (BYOK — Bring Your Own Key)

Il progetto segue il modello **Bring Your Own Key (BYOK)**: ogni utente esegue il codice sul proprio account Google, utilizzando le proprie chiavi personali e archiviando i dati esclusivamente sul proprio Google Drive.

### Prerequisiti

- **Node.js** (v18+) e **[`@google/clasp`](https://github.com/google/clasp)** (`npm install -g @google/clasp`)
- Un **account Google** (per Google Sheets, Drive, Docs e Apps Script)
- Una **Garmin Connect Personal API Key** (`GCDC_...`, gratuita da *Garmin Connect Web -> Impostazioni account -> Personal API*)
- *(Opzionale, per il calcio)* Un'app **Footbar Developer** (piano gratuito *Discovery* su <https://developers.footbar.com/apps/list/>) con **Client ID** e **Client Secret**

### 1. Clona il repository e collega il tuo progetto Apps Script

1. Crea un nuovo Google Sheet (es. `Registro_Allenamenti`) su Google Drive.
2. Apri **`Estensioni -> Apps Script`**, vai in **Impostazioni progetto**, abilita *"Mostra il file manifest `appsscript.json` nell'editor"* e copia l'**ID script**.
3. Configura `clasp` e carica i sorgenti:

```bash
git clone https://github.com/romeo0212/garmin-footbar-ai-sync.git
cd garmin-footbar-ai-sync

# Autenticazione clasp (una tantum)
clasp login

# Crea la configurazione locale (ignorata da git)
cp .clasp.json.example .clasp.json
# Su Windows PowerShell: Copy-Item .clasp.json.example .clasp.json
```

Inserisci il tuo `scriptId` dentro `.clasp.json`, poi esegui il push:

```bash
clasp push
```

### 2. Inizializza le Script Properties e pubblica la Web App

1. Ricarica il Google Sheet e apri il menu **`Sync Allenamenti -> Setup & Connessioni -> 1. Inizializza Script Properties (solo default)`**.
   - Lo script crea solo le proprietà con default non vuoti (evitando valori `""` che bloccano il salvataggio nell'editor web Apps Script) e memorizza automaticamente `SPREADSHEET_ID`.
2. Nell'editor Apps Script seleziona **`Esegui il deployment -> Nuovo deployment`**:
   - **Tipo:** `App web`
   - **Esegui come:** `Me`
   - **Chi ha accesso:** `Solo io`
3. Copia l'URL `/exec` generato e aggiungilo in **Impostazioni progetto -> Proprietà script** come **`WEBAPP_URL`**.

> Per aggiornamenti futuri dopo `clasp push`, usa **`Gestisci deployment -> Modifica (matita) -> Nuova versione`** per mantenere invariato l'URL `/exec`.

### 3. Collega Garmin Personal API e Footbar

- **Garmin:** aggiungi **`GARMIN_PERSONAL_API_KEY`** (`GCDC_...`) nelle Script Properties e verifica con **`Sync Allenamenti -> Setup & Connessioni -> 3. Verifica chiave Garmin Personal API`**.
- **Footbar (opzionale):**
  1. Nel portale Footbar imposta come **Redirect URI** esattamente il tuo **`WEBAPP_URL`** (terminante in `/exec`).
  2. Aggiungi **`FOOTBAR_CLIENT_ID`** e **`FOOTBAR_CLIENT_SECRET`** nelle Script Properties.
  3. Esegui **`Sync Allenamenti -> Setup & Connessioni -> 4. Autorizza Footbar (OAuth 2.0)`** e completa il consenso nel browser.

#### Uso solo con Garmin (senza Footbar / solo Corsa)

- **Solo Garmin + Calcio (senza Footbar):** non serve alcuna configurazione aggiuntiva. Se `FOOTBAR_CLIENT_ID` non è impostato (oppure imposti `ENABLE_FOOTBAR = false`), Footbar si disattiva automaticamente: il sync lo salta senza errori, il menu dello Sheet nasconde le voci Footbar e la Web App si adatta mostrando il pulsante unico `Avvia Sync Garmin` e la sola distanza Garmin nella card settimanale del calcio.
- **Solo Corsa (senza Calcio né Footbar):** aggiungi la Script Property `ENABLE_SOCCER = false`. Il sync importa solo le attività di corsa da Garmin, non crea la scheda `Calcio` (se assente), omette la sezione `## CALCIO` in `Storico_Allenamenti_AI` se vuota e nasconde i blocchi Calcio dalla dashboard Web App (adattando i contatori archivio a 2 colonne: `Corsa` e `Parziali`).

### 4. Tabella completa delle Script Properties

#### Obbligatorie / Connessioni API

| Proprietà | Origine | Default | Descrizione |
|---|---|---|---|
| `SPREADSHEET_ID` | Auto (`init`) | ID Sheet attivo | ID del Google Sheet destinazione |
| `WEBAPP_URL` | Manuale | — | URL `/exec` della Web App (usato anche come `redirect_uri` OAuth Footbar) |
| `GARMIN_PERSONAL_API_KEY` | Manuale | — | Chiave personale Garmin (`GCDC_...`) |
| `FOOTBAR_CLIENT_ID` | Manuale (opz.) | — | Client ID dell'app Footbar Developer |
| `FOOTBAR_CLIENT_SECRET` | Manuale (opz.) | — | Client Secret dell'app Footbar Developer |
| `FOOTBAR_REFRESH_TOKEN` | Auto (OAuth) | — | Salvato e rinnovato automaticamente dopo il consenso Footbar |
| `DRIVE_CSV_FOLDER_ID` | Auto (1° sync) | — | ID della cartella `Allenamenti/CSV/` su Drive |
| `AI_DOC_ID` | Auto (1° sync) | — | ID del Google Doc `Storico_Allenamenti_AI` |

#### Configurazione Sync, Analisi FIT e Personalizzazione Dashboard (opzionali)

| Proprietà | Origine | Default | Descrizione |
|---|---|---|---|
| `SYNC_START_DATE` | Auto (`init`) | `YYYY-01-01` (anno corrente) | Data iniziale (`YYYY-MM-DD`) da cui importare le attività |
| `ENABLE_SOCCER` | Manuale | `true` | Imposta `false` per usare il progetto solo per la corsa (disattiva calcio Garmin, Footbar, scheda `Calcio` se assente e relativi blocchi UI) |
| `ENABLE_FOOTBAR` | Manuale | `true` *(se `FOOTBAR_CLIENT_ID` è presente)* | Imposta `false` per disattivare manualmente Footbar anche se `FOOTBAR_CLIENT_ID` è configurato |
| `HISTORY_START_DATE` | Manuale | 1ª attività in archivio (o `SYNC_START_DATE`) | Data (`YYYY-MM-DD`) mostrata nell'header `"Storico dal ..."` |
| `TARGET_RACE_NAME` | Manuale | `""` *(nascosto)* | Nome gara obiettivo per il box countdown nell'header (se vuoto, il box non viene mostrato) |
| `TARGET_RACE_DATE` | Manuale | `""` *(nascosto)* | Data gara obiettivo (`YYYY-MM-DD`) usata insieme a `TARGET_RACE_NAME` |
| `FC_MAX_THRESHOLD` | Auto (`init`) | `195` | Soglia bpm oltre la quale accodare `Flag FIT: FC >...` nella colonna `Note` |
| `GARMIN_SOCCER_KEYWORDS` | Auto (`init`) | `calcio,calcetto,calciotto,partita,allenamento,soccer,football,futsal` | Parole chiave (separate da virgola) per classificare attività Garmin personalizzate come calcio |
| `INDOOR_SOCCER_KEYWORDS` | Auto (`init`) | `5-a-side,indoor,futsal` | Parole chiave (separate da virgola) per classificare il calcio indoor/ridotto nella card settimanale |
| `INDOOR_SOCCER_LABEL` | Manuale | `Indoor` | Etichetta mostrata nella card settimanale accanto al contatore del calcio indoor/ridotto |
| `GARMIN_BATCH_LIMIT` | Auto (`init`) | `15` | Numero massimo di nuove attività Garmin elaborate per singola esecuzione |
| `FOOTBAR_BATCH_LIMIT` | Auto (`init`) | `15` | Numero massimo di chiamate `/v2/session/detail/` Footbar per esecuzione |
| `CSV_SAMPLE_SECONDS` | Auto (`init`) | `5` | Intervallo di campionamento in secondi per i CSV FIT (`0`/`1` = tutti i record) |
| `AI_DOC_MAX_SPLIT_RUNS` | Auto (`init`) | `25` | Numero massimo di corse recenti di cui includere i parziali nel Doc AI |
| `GARMIN_KEY_CREATED_AT` | Auto (`init`) | Data odierna | Data creazione chiave Garmin (`YYYY-MM-DD`) per la spia scadenza 365 giorni |
| `FOOTBAR_SCOPE` | Auto (`init`) | `read` | Scope OAuth Footbar |
| `FOOTBAR_USE_PKCE` | Auto (`init`) | `false` | Imposta `true` solo se la tua app Footbar richiede PKCE `S256` |

---

## Uso quotidiano e strumenti di debug

- **Sync da PC:** dal menu dello Sheet scegli **`Sync Allenamenti -> Avvia Sync Manuale (Garmin + Footbar)`** (oppure *Solo Garmin* / *Solo Footbar*).
- **Sync da Smartphone / Browser:** salva nei segnalibri l'URL `/exec` della Web App. All'apertura carica la dashboard in sola lettura; premi il pulsante desiderato per avviare il sync o rigenerare gli output AI.
- **Re-import pulito di un'attività modificata/ritagliata:** elimina la riga corrispondente in `Corsa` o `Calcio` e rilancia il sync manuale; parziali e file CSV vengono aggiornati automaticamente senza duplicati.
- **Debug JSON senza sporcare i fogli dati:** dal menu **`Debug & Ispezione JSON`** (o via Web App con `?action=debug_garmin` / `?action=debug_footbar`, opzionale `&format=json`) puoi ispezionare classificazione, stato parsing `.fit` e payload grezzi.
- **Analisi con qualsiasi AI:** il file `Storico_Allenamenti_AI` è pensato per essere letto da qualunque assistente AI collegato a Google Drive (es. Gemini, Claude o ChatGPT con connettore Drive) oppure copiato/esportato manualmente in qualsiasi altro LLM. La colonna `Note_AI` rimane separata da `Feedback_Utente` e viene preservata tra un sync e l'altro. Per evitare errori tipici di lettura (doppi conteggi multi-sensore, troncamento dello Sheet, gestione pause e `Note_AI`), trovi un template di istruzioni pronto da personalizzare in [`docs/AI_COACH_PROMPT.md`](docs/AI_COACH_PROMPT.md).

---

## Disclaimer

Questo progetto è un software **indipendente e open source**, realizzato a scopo personale e dimostrativo. **Non è affiliato, sponsorizzato né approvato da Garmin Ltd. o Footbar SAS.** Tutti i marchi citati appartengono ai rispettivi proprietari.

L'applicazione adotta un modello **BYOK (Bring Your Own Key)**: nessun dato, token o credenziale viene inviato a server di terze parti gestiti dall'autore. Ogni utente esegue il codice nella propria istanza Google Apps Script, utilizzando le proprie API key/credenziali e archiviando i propri dati esclusivamente sul proprio Google Drive.

---

## Licenza

Distribuito con licenza **MIT**. Consulta il file [`LICENSE`](LICENSE) per i dettagli.
