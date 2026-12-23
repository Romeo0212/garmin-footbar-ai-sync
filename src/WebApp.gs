/**
 * WebApp.gs
 * Entry point manuali del progetto:
 * 1. Menu personalizzato nel Google Sheet (`onOpen`) per uso da PC + setup Garmin/Footbar e debug JSON.
 * 2. Endpoint Web App (`doGet` + `doPost`) protetto nativamente da Google ("Solo io" / `MYSELF`)
 *    con URL pulito `.../exec` (senza `?token=` obbligatorio; eventuali vecchi `?token=` ignorati):
 *    - `doGet` (default): dashboard responsive a 3 schede (`Panoramica`, `Ultime 5`, `Diario Extra`)
 *      in sola lettura, con countdown gara obiettivo opzionale, Settimana in corso deduplicata, archivio,
 *      link rapidi, spie manutenzione e salvataggio rapido via `google.script.run`.
 *    - `doPost`: esegue le azioni solo su clic esplicito dei pulsanti (Avvia Sync, Solo Garmin,
 *      Solo Footbar, Rigenera Riepilogo & Doc AI, Importa blocco successivo).
 *    - Callback automatica OAuth 2.0 per Footbar (`https://link.footbar.com/service-consent/`).
 */

/** Favicon PNG pubblica HTTPS (Twemoji runner su jsDelivr CDN, sostituibile liberamente). */
const WEBAPP_FAVICON_URL = 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f3c3.png';

/** Tag rapidi predefiniti per il modulo `Feedback_Utente` (`Ultime 5` + post-sync). */
const FEEDBACK_CONTEXT_TAGS = ['Poco sonno', 'Gambe pesanti', 'Stress', 'Freddo', 'Caldo', 'Fastidio'];
const FEEDBACK_SESSION_TAGS = ['Qualità', 'Lungo', 'Scarico', 'Gara', 'Con amici'];

/** Categorie predefinite per la scheda `Diario_Extra`. */
const DIARIO_EXTRA_CATEGORIES = ['Altro sport', 'Sonno / Stress', 'Fastidio', 'Pausa / Viaggio', 'Altro'];

/* ============================================================================
 * 1. MENU GOOGLE SHEET (PC)
 * ============================================================================ */

/**
 * Crea il menu personalizzato all'apertura del Google Sheet.
 */
function onOpen() {
  const ui = SpreadsheetApp.getUi();
  const soccerEnabled = isSoccerEnabled_();
  const footbarEnabled = isFootbarEnabled_();

  const setupMenu = ui
    .createMenu('Setup & Connessioni')
    .addItem('1. Inizializza Script Properties (solo default)', 'menuInitConfig')
    .addItem('2. Verifica / Crea schede e cartella Drive', 'menuPrepareStorage')
    .addSeparator()
    .addItem('3. Verifica chiave Garmin Personal API', 'menuTestGarminAuth');

  if (footbarEnabled) {
    setupMenu
      .addItem('4. Autorizza Footbar (OAuth 2.0)', 'menuAuthorizeFootbar')
      .addItem('Inserisci codice OAuth Footbar (manuale)', 'menuCompleteFootbarManual');
  }

  setupMenu
    .addSeparator()
    .addItem('Stato configurazione & link telefono', 'menuShowStatus');

  const debugMenu = ui
    .createMenu('Debug & Ispezione JSON')
    .addItem('Rigenera Riepilogo & Doc AI', 'menuRebuildOutputs')
    .addSeparator()
    .addItem('Ispeziona JSON attivita Garmin', 'menuDebugGarminActivity')
    .addItem('Elenca ultime attivita Garmin (classificazione)', 'menuDebugListGarmin');

  if (footbarEnabled) {
    debugMenu
      .addSeparator()
      .addItem('Ispeziona JSON sessione Footbar', 'menuDebugFootbarSession')
      .addItem('Elenca ultime sessioni Footbar (1 chiamata)', 'menuDebugListFootbar');
  }

  const rootMenu = ui.createMenu('Sync Allenamenti');
  if (footbarEnabled) {
    rootMenu
      .addItem('Avvia Sync Manuale (Garmin + Footbar)', 'menuRunFullSync')
      .addItem('Solo Garmin (Corsa + Calcio)', 'menuRunGarminSync')
      .addItem('Solo Footbar (Calcio)', 'menuRunFootbarSync');
  } else if (soccerEnabled) {
    rootMenu.addItem('Avvia Sync Garmin (Corsa + Calcio)', 'menuRunGarminSync');
  } else {
    rootMenu.addItem('Avvia Sync Garmin (Corsa)', 'menuRunGarminSync');
  }

  rootMenu
    .addSeparator()
    .addSubMenu(setupMenu)
    .addSubMenu(debugMenu)
    .addToUi();
}

function menuRunFullSync() {
  runSyncFromMenu_('all');
}

function menuRunGarminSync() {
  runSyncFromMenu_('garmin');
}

function menuRunFootbarSync() {
  runSyncFromMenu_('footbar');
}

function runSyncFromMenu_(source) {
  const ui = SpreadsheetApp.getUi();
  try {
    const summary = runManualSync({ source: source });
    ui.alert('Sync Allenamenti', formatSyncSummaryText(summary), ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('Errore Sync', e.message || String(e), ui.ButtonSet.OK);
  }
}

function menuInitConfig() {
  const ui = SpreadsheetApp.getUi();
  const status = initConfigTemplate();
  ui.alert(
    'Script Properties inizializzate',
    'Sono state create solo le proprieta con valore di default valido (nessuna chiave vuota "" che blocca il salvataggio).\n\n' +
      'Ora apri Estensioni -> Apps Script -> Impostazioni progetto -> Proprieta script e aggiungi:\n' +
      '- GARMIN_PERSONAL_API_KEY (chiave GCDC_... da Garmin Connect Web)\n' +
      '- WEBAPP_URL (URL /exec della tua Web App)\n' +
      '- FOOTBAR_CLIENT_ID e FOOTBAR_CLIENT_SECRET\n\n' +
      'Data inizio sync: ' +
      status.syncStartDate,
    ui.ButtonSet.OK
  );
}

function menuPrepareStorage() {
  const ui = SpreadsheetApp.getUi();
  try {
    const sheets = ensureAllSheets();
    const folder = getOrCreateDriveCsvFolder();
    const sheetNames = sheets.calcio
      ? 'Corsa, Parziali_Corsa, Calcio, Diario_Extra'
      : 'Corsa, Parziali_Corsa, Diario_Extra';
    ui.alert(
      'Struttura pronta',
      'Foglio: ' +
        sheets.ss.getName() +
        '\nSchede verificate: ' +
        sheetNames +
        '\nCartella Drive CSV: ' +
        folder.getName() +
        '\nURL cartella: ' +
        folder.getUrl(),
      ui.ButtonSet.OK
    );
  } catch (e) {
    ui.alert('Errore preparazione storage', e.message || String(e), ui.ButtonSet.OK);
  }
}

function menuTestGarminAuth() {
  const ui = SpreadsheetApp.getUi();
  try {
    const token = getGarminBearerToken(true);
    ui.alert(
      'Garmin Personal API OK',
      'Scambio GARMIN_PERSONAL_API_KEY -> Bearer token riuscito!\n' +
        'Token salvato in CacheService (lunghezza: ' +
        token.length +
        ' caratteri).\n\n' +
        'Puoi ora usare "Ispeziona JSON attivita Garmin" o lanciare il sync manuale.',
      ui.ButtonSet.OK
    );
  } catch (e) {
    ui.alert('Errore Garmin Personal API', e.message || String(e), ui.ButtonSet.OK);
  }
}

function menuAuthorizeFootbar() {
  const ui = SpreadsheetApp.getUi();
  try {
    const info = getFootbarAuthUrl();
    const usesWebApp = Boolean(getProp(PROP_KEYS.WEBAPP_URL));
    const instructions = usesWebApp
      ? 'Clicca il pulsante qui sotto per aprire la pagina ufficiale di consenso Footbar (link.footbar.com/service-consent). Dopo l\'approvazione verrai reindirizzato automaticamente alla pagina di conferma della tua Web App.'
      : 'WEBAPP_URL non configurato (redirect su http://localhost). Dopo il consenso, copia il parametro "code" dalla barra indirizzi e inseriscilo dal menu "Inserisci codice OAuth Footbar (manuale)".';

    const html = HtmlService.createHtmlOutput(
      '<div style="font-family:Arial,sans-serif;padding:8px;line-height:1.5;">' +
        '<p>' +
        escapeHtml_(instructions) +
        '</p>' +
        '<p><a href="' +
        escapeHtml_(info.authUrl) +
        '" target="_blank" style="display:inline-block;padding:10px 16px;background:#0f172a;color:#fff;text-decoration:none;border-radius:6px;font-weight:bold;">Apri consenso Footbar</a></p>' +
        '<p style="font-size:12px;color:#475569;word-break:break-all;">' +
        '<strong>Redirect URI esatto:</strong> <code>' +
        escapeHtml_(info.redirectUri) +
        '</code><br>' +
        '<strong>PKCE:</strong> <code>' +
        (info.usePkce ? 'attivo (S256)' : 'disattivo (client_secret)') +
        '</code></p>' +
        '</div>'
    )
      .setWidth(480)
      .setHeight(260);

    ui.showModalDialog(html, 'Autorizza Footbar');
  } catch (e) {
    ui.alert('Errore OAuth Footbar', e.message || String(e), ui.ButtonSet.OK);
  }
}

function menuCompleteFootbarManual() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt(
    'Completa OAuth Footbar',
    'Incolla il parametro "code" (oppure l\'intero URL di redirect) ottenuto dal browser:',
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;

  const raw = String(resp.getResponseText() || '').trim();
  const code = extractCodeFromInput_(raw);
  if (!code) {
    ui.alert('Codice mancante', 'Nessun codice OAuth valido trovato nell\'input.', ui.ButtonSet.OK);
    return;
  }

  try {
    exchangeFootbarCode(code);
    ui.alert(
      'OAuth Footbar completato',
      'Footbar collegato con successo! Refresh token salvato nelle Script Properties.',
      ui.ButtonSet.OK
    );
  } catch (e) {
    ui.alert('Errore scambio codice Footbar', e.message || String(e), ui.ButtonSet.OK);
  }
}

function extractCodeFromInput_(input) {
  if (!input) return '';
  if (input.indexOf('code=') !== -1) {
    const m = /[?&]code=([^&#]+)/.exec(input);
    return m ? decodeURIComponent(m[1]) : '';
  }
  return input;
}

function menuShowStatus() {
  const ui = SpreadsheetApp.getUi();
  const st = getSetupStatus();
  const soccerEnabled = st.soccerEnabled !== false;
  const footbarEnabled = Boolean(st.footbarEnabled);
  let countsText = '';
  try {
    const c = getSheetRowCounts();
    countsText =
      '\nRighe attuali -> Corsa: ' +
      c.corsa +
      ' | Parziali_Corsa: ' +
      c.parzialiCorsa +
      (soccerEnabled ? ' | Calcio: ' + c.calcio : '') +
      ' | Diario_Extra: ' +
      c.diarioExtra;
  } catch (e) {
    countsText = '\nImpossibile leggere conteggio righe: ' + e.message;
  }

  const fbQuota = footbarEnabled ? getFootbarWeeklyCallStats() : null;
  const garminExp = getGarminKeyExpiryStats();
  const webAppUrl = getCanonicalWebAppUrl_();
  const bookmarkHint = webAppUrl
    ? '\n\nLink Web App pulito (accesso "Solo io", senza ?token=):\n' + webAppUrl
    : '\n\nLink Web App: completa il deploy Web App e imposta WEBAPP_URL nelle Script Properties.';

  const soccerStatusLines = soccerEnabled
    ? '\nKeyword Calcio Garmin: ' + st.garmin.soccerKeywords.join(', ')
    : '\nModulo Calcio: DISABILITATO (ENABLE_SOCCER=false)';
  const footbarStatusLine = footbarEnabled
    ? '\nFootbar: client=' +
      (st.footbar.clientConfigured ? 'OK' : 'MANCANTE') +
      ', OAuth=' +
      (st.footbar.authorized ? 'OK' : 'DA AUTORIZZARE') +
      ' (' +
      fbQuota.count +
      '/' +
      fbQuota.limit +
      ' chiamate ultimi 7 gg)'
    : '\nFootbar: DISABILITATO (solo Garmin)';

  ui.alert(
    'Stato Configurazione',
    'Data inizio sync: ' +
      st.syncStartDate +
      '\nUltimo aggiornamento: ' +
      (getProp(PROP_KEYS.LAST_SYNC_AT) || 'Mai eseguito') +
      '\nBatch Garmin: ' +
      st.garminBatchLimit +
      (footbarEnabled ? ' | Batch Footbar: ' + st.footbarBatchLimit : '') +
      '\nCampionamento CSV: ogni ' +
      st.csvSampleSeconds +
      's' +
      '\nGarmin Personal API Key: ' +
      (st.garmin.apiKeyConfigured ? 'OK' : 'MANCANTE') +
      ' (' +
      garminExp.daysRemaining +
      '/' +
      garminExp.validityDays +
      ' gg rimanenti)' +
      soccerStatusLines +
      footbarStatusLine +
      '\nCartella Drive CSV: ' +
      (st.driveCsvFolderConfigured ? 'OK' : 'VERRA CREATA AL PRIMO SYNC') +
      '\nDoc AI (Storico_Allenamenti_AI): ' +
      (st.aiDocConfigured ? 'OK (ultime ' + st.aiDocMaxSplitRuns + ' corse parziali)' : 'VERRA CREATO AL PRIMO SYNC') +
      countsText +
      bookmarkHint,
    ui.ButtonSet.OK
  );
}

function menuRebuildOutputs() {
  const ui = SpreadsheetApp.getUi();
  try {
    const res = rebuildOutputsOnly();
    if (res.locked) {
      ui.alert('Rigenerazione occupata', res.message, ui.ButtonSet.OK);
      return;
    }
    const o = res.outputs || {};
    const msg =
      'Link File_CSV riparati: ' +
      (o.csvLinksRepaired || 0) +
      '\nOrdinamento schede: ' +
      (o.sorted ? 'OK (piu recenti in cima)' : 'non eseguito') +
      '\nScheda Riepilogo: ' +
      (o.riepilogoUpdated ? 'aggiornata (' + o.riepilogoRows + ' righe totali)' : 'errore') +
      '\nDoc Storico_Allenamenti_AI: ' +
      (o.aiDocUpdated
        ? (o.aiDocCreated ? 'creato' : 'aggiornato') + (o.aiDocUrl ? '\n' + o.aiDocUrl : '')
        : 'ERRORE: ' + (o.aiDocError || 'n/d')) +
      '\n\nDurata: ' +
      res.durationSec +
      's (0 chiamate Garmin/Footbar).';
    ui.alert('Rigenera Riepilogo & Doc AI', msg, ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('Errore Rigenerazione', e.message || String(e), ui.ButtonSet.OK);
  }
}

function menuDebugGarminActivity() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt(
    'Debug JSON Garmin',
    'Inserisci un activityId Garmin specifico, oppure lascia VUOTO per ispezionare l\'attivita piu recente:',
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;

  try {
    const input = String(resp.getResponseText() || '').trim();
    const report = debugInspectGarminActivity(input || undefined);
    const ss = getTargetSpreadsheet();
    const debugSheet = ss.getSheetByName(APP_CONFIG.SHEETS.DEBUG_GARMIN);
    if (debugSheet) {
      ss.setActiveSheet(debugSheet);
    }
    const fit = report.fitSummary || {};
    ui.alert(
      'Debug Garmin completato',
      'Attivita #' +
        report.activityId +
        ' ispezionata.\n' +
        'Classificazione: ' +
        report.classification.category +
        ' (' +
        report.classification.reason +
        ')\n' +
        'Download .FIT: HTTP ' +
        fit.downloadStatus +
        ' (' +
        (fit.parsedOk ? 'OK' : 'FALLBACK: ' + fit.error) +
        ')\n' +
        'Lap FIT estratti: ' +
        (fit.lapsCount || 0) +
        ' | Record FIT estratti: ' +
        (fit.recordsCount || 0) +
        '\n\nConsulta la scheda "' +
        APP_CONFIG.SHEETS.DEBUG_GARMIN +
        '" per il dettaglio completo e l\'anteprima dei primi 3 lap.',
      ui.ButtonSet.OK
    );
  } catch (e) {
    ui.alert('Errore Debug Garmin', e.message || String(e), ui.ButtonSet.OK);
  }
}

function menuDebugListGarmin() {
  const ui = SpreadsheetApp.getUi();
  try {
    const items = debugListGarminActivities(15);
    if (items.length === 0) {
      ui.alert('Attivita Garmin', 'Nessuna attivita trovata dalla data configurata.', ui.ButtonSet.OK);
      return;
    }
    const lines = items.map(function (a) {
      return (
        '#' +
        a.activityId +
        ' | ' +
        formatLocalDate(a.startTimeLocal) +
        ' | [' +
        a.classification.toUpperCase() +
        '] ' +
        a.activityName +
        ' (' +
        a.typeKey +
        ')'
      );
    });
    ui.alert('Ultime attivita Garmin (' + items.length + ')', lines.join('\n'), ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('Errore lista Garmin', e.message || String(e), ui.ButtonSet.OK);
  }
}

function menuDebugFootbarSession() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt(
    'Debug JSON Footbar',
    'Inserisci un session_id Footbar specifico, oppure lascia VUOTO per ispezionare la sessione piu recente (1 chiamata list + 1 detail):',
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;

  try {
    const input = String(resp.getResponseText() || '').trim();
    const report = debugInspectFootbarSession(input || undefined);
    const ss = getTargetSpreadsheet();
    const debugSheet = ss.getSheetByName(APP_CONFIG.SHEETS.DEBUG_FOOTBAR);
    if (debugSheet) {
      ss.setActiveSheet(debugSheet);
    }
    ui.alert(
      'Debug Footbar completato',
      'Sessione #' +
        report.sessionId +
        ' ispezionata.\nChiavi JSON trovate: ' +
        report.rawTopLevelKeys.length +
        '\n\nConsulta la scheda "' +
        APP_CONFIG.SHEETS.DEBUG_FOOTBAR +
        '" per vedere il confronto campo per campo e il JSON grezzo.',
      ui.ButtonSet.OK
    );
  } catch (e) {
    ui.alert('Errore Debug Footbar', e.message || String(e), ui.ButtonSet.OK);
  }
}

function menuDebugListFootbar() {
  const ui = SpreadsheetApp.getUi();
  try {
    const items = debugListFootbarSessions();
    if (items.length === 0) {
      ui.alert('Sessioni Footbar', 'Nessuna sessione trovata dalla data configurata.', ui.ButtonSet.OK);
      return;
    }
    const lines = items.slice(0, 15).map(function (s) {
      return '#' + s.id + ' | ' + formatLocalDateTime(s.start_date) + ' | ' + (s.title || s.type || 'Calcio');
    });
    ui.alert('Ultime sessioni Footbar (' + items.length + ')', lines.join('\n'), ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('Errore lista Footbar', e.message || String(e), ui.ButtonSet.OK);
  }
}

/* ============================================================================
 * 2. METRICHE DASHBOARD (COUNTDOWN GARA OPZIONALE + SETTIMANA IN CORSO DEDUPLICATA)
 * ============================================================================ */

const ITALIAN_MONTHS_ = [
  'gennaio',
  'febbraio',
  'marzo',
  'aprile',
  'maggio',
  'giugno',
  'luglio',
  'agosto',
  'settembre',
  'ottobre',
  'novembre',
  'dicembre'
];

/**
 * Formatta una data in formato italiano compatto `DD/MM/YYYY`.
 * @param {string|Date} raw
 * @return {string}
 */
function formatItalianDate_(raw) {
  if (!raw) return '';
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    const iso = formatLocalDate(raw);
    return formatItalianDate_(iso);
  }
  const s = String(raw).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) {
    return m[3] + '/' + m[2] + '/' + m[1];
  }
  return s;
}

/**
 * Formatta una data e ora in formato italiano compatto `DD/MM/YYYY HH:mm`.
 * Restituisce `'Mai eseguito'` se vuota o non valida.
 * @param {string|Date} raw
 * @return {string}
 */
function formatItalianDateTime_(raw) {
  if (!raw) return 'Mai eseguito';
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    const iso = formatLocalDateTime(raw);
    return formatItalianDateTime_(iso);
  }
  const s = String(raw).trim();
  if (!s || /^mai eseguito$/i.test(s)) return 'Mai eseguito';
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(s);
  if (m) {
    return m[3] + '/' + m[2] + '/' + m[1] + ' ' + m[4] + ':' + m[5];
  }
  const dOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dOnly) {
    return dOnly[3] + '/' + dOnly[2] + '/' + dOnly[1];
  }
  return s;
}

/**
 * Formatta `YYYY-MM-DD` come `15 maggio 2027`.
 * @param {string} dateStr
 * @return {string}
 */
function formatItalianLongDate_(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!m) return String(dateStr || '');
  const day = Number(m[3]);
  const monthIdx = Number(m[2]) - 1;
  const monthName = ITALIAN_MONTHS_[monthIdx] || m[2];
  return day + ' ' + monthName + ' ' + m[1];
}

/**
 * Formatta un numero con separatore decimale italiano (`,`).
 * @param {number} val
 * @param {number=} decimals
 * @return {string}
 */
function formatItalianNumber_(val, decimals) {
  const n = Number(val);
  if (!isFinite(n)) return '0';
  const d = typeof decimals === 'number' ? decimals : 2;
  return n.toFixed(d).replace('.', ',');
}

/**
 * Formatta i km in stile italiano (`7,01`, `16,27`, oppure `0` se zero esatto).
 * @param {number} km
 * @return {string}
 */
function formatItalianKm_(km) {
  const n = Number(km) || 0;
  if (Math.abs(n) < 0.005) return '0';
  return formatItalianNumber_(n, 2);
}

/**
 * Converte `'2026-W51'` in `'W51'`.
 * @param {string} weekKey
 * @return {string}
 */
function shortIsoWeek_(weekKey) {
  const m = /(W\d{2})$/i.exec(String(weekKey || '').trim());
  return m ? m[1].toUpperCase() : String(weekKey || '');
}

/**
 * Determina la data iniziale dello storico mostrata nell'header della dashboard:
 * 1) Script Property `HISTORY_START_DATE` se impostata (formato YYYY-MM-DD)
 * 2) Altrimenti data della prima attivita presente in archivio (`Corsa` / `Calcio`)
 * 3) Fallback finale su `SYNC_START_DATE` (se archivio vuoto).
 *
 * @param {Array<Array<*>>} corsaRows
 * @param {Array<Array<*>>} calcioRows
 * @param {string=} fallbackSyncStartDate
 * @return {string}
 */
function resolveHistoryStartDate_(corsaRows, calcioRows, fallbackSyncStartDate) {
  const configured = getProp(PROP_KEYS.HISTORY_START_DATE, '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(configured)) {
    return configured;
  }

  let earliest = '';
  function scanRows(rows) {
    if (!Array.isArray(rows)) return;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !r[1]) continue;
      const d = formatLocalDate(r[1]);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && (!earliest || d < earliest)) {
        earliest = d;
      }
    }
  }
  scanRows(corsaRows);
  scanRows(calcioRows);

  if (earliest) return earliest;
  if (fallbackSyncStartDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackSyncStartDate)) {
    return fallbackSyncStartDate;
  }
  try {
    return getSyncStartDateInfo().dateStr;
  } catch (e) {
    return getDefaultSyncStartDate_();
  }
}

/**
 * Calcola il countdown verso la gara obiettivo configurata via Script Properties
 * (`TARGET_RACE_NAME` e `TARGET_RACE_DATE`). Restituisce `null` se uno dei due e vuoto/non valido.
 * Confronta date di calendario in UTC midnight per evitare off-by-1 legati a fuso/ora legale.
 *
 * @param {string=} targetDateStr Formato YYYY-MM-DD (opzionale, default property TARGET_RACE_DATE)
 * @param {Date=} nowDate Data di riferimento opzionale per test locali
 * @param {string=} targetNameStr Nome gara opzionale (default property TARGET_RACE_NAME)
 * @return {{name: string, targetDate: string, label: string, valueText: string, daysLeft: number, weeksLeft: number, text: string}|null}
 */
function computeRaceCountdown_(targetDateStr, nowDate, targetNameStr) {
  const raceName =
    targetNameStr !== undefined
      ? String(targetNameStr || '').trim()
      : getProp(PROP_KEYS.TARGET_RACE_NAME, APP_CONFIG.DEFAULT_TARGET_RACE_NAME);
  const targetStr =
    targetDateStr !== undefined
      ? String(targetDateStr || '').trim()
      : getProp(PROP_KEYS.TARGET_RACE_DATE, APP_CONFIG.DEFAULT_TARGET_RACE_DATE);

  if (!raceName || !/^\d{4}-\d{2}-\d{2}$/.test(targetStr)) {
    return null;
  }

  const now = nowDate instanceof Date ? nowDate : new Date();
  const todayStr = formatLocalDate(now);

  const tParts = targetStr.split('-').map(Number);
  const cParts = todayStr.split('-').map(Number);
  const targetUtc = Date.UTC(tParts[0], tParts[1] - 1, tParts[2]);
  const todayUtc = Date.UTC(cParts[0], cParts[1] - 1, cParts[2]);
  const daysLeft = Math.round((targetUtc - todayUtc) / 86400000);
  const weeksLeft = roundNumber(daysLeft / 7, 1);

  const label = (raceName + ' · ' + formatItalianLongDate_(targetStr)).toUpperCase();
  let valueText = '';
  let text = '';

  if (daysLeft > 0) {
    const dayWord = daysLeft === 1 ? 'giorno' : 'giorni';
    valueText = daysLeft + ' ' + dayWord + ' · ' + formatItalianNumber_(weeksLeft, 1) + ' sett.';
    text = valueText + ' a ' + raceName;
  } else if (daysLeft === 0) {
    valueText = 'Oggi è il giorno della gara!';
    text = 'Oggi è il giorno di ' + raceName + '!';
  } else {
    const absDays = Math.abs(daysLeft);
    valueText = 'Completata ' + absDays + (absDays === 1 ? ' giorno fa' : ' giorni fa');
    text = raceName + ' completata ' + absDays + ' giorni fa';
  }

  return {
    name: raceName,
    targetDate: targetStr,
    label: label,
    valueText: valueText,
    daysLeft: daysLeft,
    weeksLeft: weeksLeft,
    text: text
  };
}

/**
 * Converte "YYYY-MM-DD HH:mm:ss" o Date in epoch ms per il confronto temporale ±90 minuti.
 * @param {string|Date} raw
 * @return {number|null}
 */
function parseDashboardDateTimeMs_(raw) {
  if (!raw) return null;
  if (raw instanceof Date) {
    const t = raw.getTime();
    return isNaN(t) ? null : t;
  }
  const s = String(raw).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (m) {
    return Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6] || 0)
    );
  }
  const parsed = new Date(s).getTime();
  return isNaN(parsed) ? null : parsed;
}

/**
 * Verifica se un titolo contiene una delle parole chiave del calcio indoor/ridotto
 * configurate in `INDOOR_SOCCER_KEYWORDS`.
 *
 * @param {string} title
 * @param {Array<string>} keywords
 * @return {boolean}
 */
function matchesIndoorSoccerKeywords_(title, keywords) {
  const normTitle = String(title || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!normTitle || !Array.isArray(keywords)) return false;
  for (let i = 0; i < keywords.length; i++) {
    const kw = keywords[i];
    if (kw && normTitle.indexOf(kw) !== -1) {
      return true;
    }
  }
  return false;
}

/**
 * Determina se una singola riga Calcio e di tipo indoor/ridotto (titolo contenente una delle
 * parole chiave in `INDOOR_SOCCER_KEYWORDS`, oppure `Distanza_m == 0` su Garmin).
 *
 * @param {{title: string, fonte: string, distM: number}} rec
 * @param {Array<string>=} indoorKeywords
 * @return {boolean}
 */
function isIndoorSoccerRecord_(rec, indoorKeywords) {
  const kws = Array.isArray(indoorKeywords) ? indoorKeywords : getIndoorSoccerKeywords();
  if (matchesIndoorSoccerKeywords_(rec.title, kws)) {
    return true;
  }
  if (rec.fonte === 'garmin' && rec.distM <= 0) {
    return true;
  }
  return false;
}

/**
 * Deduplica le sessioni di calcio di una settimana tra `Garmin` e `Footbar`:
 * - Righe Garmin e Footbar nella stessa data con orario entro ±90 minuti contano come 1 sola sessione.
 * - Separa il conteggio tra **Campo grande** e **Indoor / Ridotto** (`INDOOR_SOCCER_KEYWORDS`).
 * - Calcola la distanza settimanale unificata prendendo Footbar se presente (> 0) per quella seduta
 *   oppure Garmin come fallback (> 0), piu gli HSR+ Footbar.
 *
 * @param {Array<Array<*>>} weekCalcioRows Righe della scheda `Calcio` appartenenti a una singola settimana ISO
 * @param {Array<string>=} indoorKeywordsOptional Override opzionale delle keyword indoor per test locali
 * @return {{totalSessions: number, outdoorCount: number, indoorCount: number, totalDistKm: number, totalHsrPlusM: number, hasFootbarSessions: boolean, footbarDistKm: number, footbarHsrPlusM: number, mergedPairs: number}}
 */
function deduplicateWeeklySoccerSessions_(weekCalcioRows, indoorKeywordsOptional) {
  const WINDOW_MS = 90 * 60 * 1000; // ±90 minuti
  const indoorKeywords = Array.isArray(indoorKeywordsOptional)
    ? indoorKeywordsOptional
    : getIndoorSoccerKeywords();
  const footbarRecs = [];
  const garminRecs = [];
  let footbarDistM = 0;
  let footbarHsrPlusM = 0;
  let garminDistM = 0;

  const rows = Array.isArray(weekCalcioRows) ? weekCalcioRows : [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || !row[0]) continue;
    const fonte = String(row[3] || '').trim().toLowerCase();
    const distM = Number(row[5]) || 0;
    const hsrM = Number(row[15]) || 0;
    const rec = {
      id: String(row[0]),
      dateStr: formatLocalDate(row[1]),
      timeMs: parseDashboardDateTimeMs_(row[1]),
      title: String(row[2] || ''),
      fonte: fonte === 'footbar' ? 'footbar' : 'garmin',
      distM: isFinite(distM) && distM > 0 ? distM : 0,
      hsrM: isFinite(hsrM) && hsrM > 0 ? hsrM : 0
    };

    if (rec.fonte === 'footbar') {
      footbarRecs.push(rec);
      footbarDistM += rec.distM;
      footbarHsrPlusM += rec.hsrM;
    } else {
      garminRecs.push(rec);
      garminDistM += rec.distM;
    }
  }

  const usedFootbarIdx = {};
  const unifiedSessions = [];
  let mergedPairs = 0;

  // Abbina ogni riga Garmin alla riga Footbar piu vicina nella stessa data entro ±90 minuti
  for (let g = 0; g < garminRecs.length; g++) {
    const gRec = garminRecs[g];
    let bestIdx = -1;
    let bestDiff = WINDOW_MS + 1;

    for (let f = 0; f < footbarRecs.length; f++) {
      if (usedFootbarIdx[f]) continue;
      const fRec = footbarRecs[f];
      if (!gRec.dateStr || gRec.dateStr !== fRec.dateStr) continue;
      if (gRec.timeMs === null || fRec.timeMs === null) continue;
      const diff = Math.abs(gRec.timeMs - fRec.timeMs);
      if (diff <= WINDOW_MS && diff < bestDiff) {
        bestDiff = diff;
        bestIdx = f;
      }
    }

    if (bestIdx !== -1) {
      usedFootbarIdx[bestIdx] = true;
      mergedPairs++;
      const fMatch = footbarRecs[bestIdx];
      // Sceglie la riga con distanza piu alta per la classificazione; per la distanza unificata preferisce Footbar se > 0, altrimenti Garmin
      const winner = fMatch.distM >= gRec.distM ? fMatch : gRec;
      const explicitIndoor =
        matchesIndoorSoccerKeywords_(gRec.title, indoorKeywords) ||
        matchesIndoorSoccerKeywords_(fMatch.title, indoorKeywords);
      unifiedSessions.push({
        isIndoor: explicitIndoor || isIndoorSoccerRecord_(winner, indoorKeywords),
        distM: fMatch.distM > 0 ? fMatch.distM : gRec.distM,
        hsrM: fMatch.hsrM
      });
    } else {
      unifiedSessions.push({
        isIndoor: isIndoorSoccerRecord_(gRec, indoorKeywords),
        distM: gRec.distM,
        hsrM: 0
      });
    }
  }

  // Aggiungi le sessioni Footbar non abbinate a Garmin
  for (let f2 = 0; f2 < footbarRecs.length; f2++) {
    if (usedFootbarIdx[f2]) continue;
    unifiedSessions.push({
      isIndoor: isIndoorSoccerRecord_(footbarRecs[f2], indoorKeywords),
      distM: footbarRecs[f2].distM,
      hsrM: footbarRecs[f2].hsrM
    });
  }

  let outdoorCount = 0;
  let indoorCount = 0;
  let unifiedDistM = 0;
  let unifiedHsrM = 0;
  for (let u = 0; u < unifiedSessions.length; u++) {
    if (unifiedSessions[u].isIndoor) indoorCount++;
    else outdoorCount++;
    unifiedDistM += unifiedSessions[u].distM || 0;
    unifiedHsrM += unifiedSessions[u].hsrM || 0;
  }

  return {
    totalSessions: unifiedSessions.length,
    outdoorCount: outdoorCount,
    indoorCount: indoorCount,
    totalDistKm: roundNumber(unifiedDistM / 1000, 2),
    garminDistKm: roundNumber(garminDistM / 1000, 2),
    totalHsrPlusM: roundNumber(unifiedHsrM, 0),
    hasFootbarSessions: footbarRecs.length > 0,
    footbarDistKm: roundNumber(footbarDistM / 1000, 2),
    footbarHsrPlusM: roundNumber(footbarHsrPlusM, 0),
    mergedPairs: mergedPairs
  };
}

/**
 * Calcola il riepilogo della settimana ISO in corso confrontato con la settimana ISO precedente.
 * Funzione pura, testabile localmente senza Google Sheets.
 *
 * @param {Array<Array<*>>} corsaRows Righe dati di `Corsa`
 * @param {Array<Array<*>>} calcioRows Righe dati di `Calcio`
 * @param {Date=} nowDate Data opzionale di riferimento per test locali
 * @return {Object}
 */
function computeCurrentWeekSummary(corsaRows, calcioRows, nowDate) {
  const now = nowDate instanceof Date ? nowDate : new Date();
  const todayStr = formatLocalDate(now);
  const tParts = todayStr.split('-').map(Number);
  const prevRefDate = new Date(Date.UTC(tParts[0], tParts[1] - 1, tParts[2] - 7));
  const currentWeekKey = getIsoWeekKey_(todayStr);
  const prevWeekKey = getIsoWeekKey_(formatLocalDate(prevRefDate));

  function summarizeRuns(rows, weekKey) {
    let count = 0;
    let km = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !r[0]) continue;
      if (getIsoWeekKey_(r[1]) !== weekKey) continue;
      count++;
      const d = Number(r[5]);
      if (isFinite(d) && d > 0) km += d;
    }
    return { count: count, km: roundNumber(km, 2) };
  }

  const corse = Array.isArray(corsaRows) ? corsaRows : [];
  const calcio = Array.isArray(calcioRows) ? calcioRows : [];

  const curRuns = summarizeRuns(corse, currentWeekKey);
  const prevRuns = summarizeRuns(corse, prevWeekKey);

  const curCalcioRows = calcio.filter(function (r) {
    return r && r[0] && getIsoWeekKey_(r[1]) === currentWeekKey;
  });
  const prevCalcioRows = calcio.filter(function (r) {
    return r && r[0] && getIsoWeekKey_(r[1]) === prevWeekKey;
  });

  const curSoccer = deduplicateWeeklySoccerSessions_(curCalcioRows);
  const prevSoccer = deduplicateWeeklySoccerSessions_(prevCalcioRows);

  return {
    currentWeekKey: currentWeekKey,
    prevWeekKey: prevWeekKey,
    currentWeekShort: shortIsoWeek_(currentWeekKey),
    prevWeekShort: shortIsoWeek_(prevWeekKey),
    runs: {
      current: curRuns,
      previous: prevRuns,
      diffKm: roundNumber(curRuns.km - prevRuns.km, 2),
      diffCount: curRuns.count - prevRuns.count
    },
    soccer: {
      current: curSoccer,
      previous: prevSoccer,
      diffTotal: curSoccer.totalSessions - prevSoccer.totalSessions,
      diffTotalDistKm: roundNumber(curSoccer.totalDistKm - prevSoccer.totalDistKm, 2),
      diffTotalHsr: roundNumber(curSoccer.totalHsrPlusM - prevSoccer.totalHsrPlusM, 0),
      diffFootbarKm: roundNumber(curSoccer.footbarDistKm - prevSoccer.footbarDistKm, 2),
      diffFootbarHsr: roundNumber(curSoccer.footbarHsrPlusM - prevSoccer.footbarHsrPlusM, 0)
    }
  };
}

/**
 * Formatta una differenza numerica con segno (+ / -) per i badge di confronto settimanale.
 * @param {number} val
 * @param {string=} unit
 * @return {string}
 */
function formatSignedDelta_(val, unit) {
  const n = Number(val) || 0;
  const suffix = unit ? ' ' + unit : '';
  if (n > 0) return '+' + n + suffix;
  if (n < 0) return String(n) + suffix;
  return '0' + suffix;
}

/* ============================================================================
 * 3. ENDPOINT WEB APP (`doGet` SOLA LETTURA + `doPost` AZIONI ESPLICITE)
 *    Accesso "Solo io" (`MYSELF`) senza `?token=` obbligatorio.
 * ============================================================================ */

/**
 * Restituisce l'URL canonico `/exec` della Web App rimuovendo eventuali segmenti `/u/0/` multi-account.
 * @return {string}
 */
function getCanonicalWebAppUrl_() {
  let raw = getProp(PROP_KEYS.WEBAPP_URL, '');
  if (!raw) {
    try {
      raw = ScriptApp.getService().getUrl() || '';
    } catch (e) {
      raw = '';
    }
  }
  return String(raw || '')
    .trim()
    .replace(/\/macros\/u\/\d+\/s\//i, '/macros/s/');
}

/**
 * Costruisce tutti i dati in sola lettura per la Dashboard Web App (0 chiamate a Garmin/Footbar).
 * @return {Object}
 */
function buildDashboardPayload_() {
  const sheets = ensureAllSheets();
  const setup = getSetupStatus();
  const soccerEnabled = isSoccerEnabled_();
  const footbarEnabled = isFootbarEnabled_();

  const corsaRows =
    sheets.corsa.getLastRow() > 1
      ? sheets.corsa
          .getRange(2, 1, sheets.corsa.getLastRow() - 1, APP_CONFIG.HEADERS.CORSA.length)
          .getValues()
      : [];
  const calcioRows =
    soccerEnabled && sheets.calcio && sheets.calcio.getLastRow() > 1
      ? sheets.calcio
          .getRange(2, 1, sheets.calcio.getLastRow() - 1, APP_CONFIG.HEADERS.CALCIO.length)
          .getValues()
      : [];

  const diaryData = readRecentDiaryEntries(sheets.diarioExtra, 10);
  const diaryEntries = diaryData.entries.map(function (entry) {
    return {
      rowNumber: entry.rowNumber,
      date: entry.date,
      dateIt: formatItalianDate_(entry.date),
      category: entry.category,
      note: entry.note
    };
  });

  const recentActivities = buildRecentActivitiesList(corsaRows, calcioRows, 5).map(function (act) {
    return Object.assign({}, act, {
      dateTimeIt: formatItalianDateTime_(act.dateTime)
    });
  });

  const counts = {
    corsa: corsaRows.length,
    parzialiCorsa: Math.max(0, sheets.parziali.getLastRow() - 1),
    calcio: calcioRows.length,
    diarioExtra: diaryData.totalCount
  };

  let sheetUrl = '';
  try {
    sheetUrl = sheets.ss.getUrl();
  } catch (e) {
    sheetUrl = '';
  }

  const aiDocId = getProp(PROP_KEYS.AI_DOC_ID, '');
  const aiDocUrl = aiDocId ? 'https://docs.google.com/document/d/' + encodeURIComponent(aiDocId) + '/edit' : '';
  const lastSyncAt = getProp(PROP_KEYS.LAST_SYNC_AT, '');

  const historyStartDate = resolveHistoryStartDate_(corsaRows, calcioRows, setup.syncStartDate);

  return {
    ok: true,
    checkedAt: formatLocalDateTime(new Date()),
    lastSyncAt: lastSyncAt || 'Mai eseguito',
    historyStartDate: historyStartDate,
    indoorSoccerLabel: getIndoorSoccerLabel(),
    modes: {
      soccerEnabled: soccerEnabled,
      footbarEnabled: footbarEnabled
    },
    countdown: computeRaceCountdown_(),
    week: computeCurrentWeekSummary(corsaRows, calcioRows),
    recentActivities: recentActivities,
    diary: {
      entries: diaryEntries,
      totalCount: diaryData.totalCount,
      todayIso: formatLocalDate(new Date())
    },
    maintenance: {
      footbarCalls: footbarEnabled ? getFootbarWeeklyCallStats() : null,
      garminKey: getGarminKeyExpiryStats()
    },
    setup: setup,
    counts: counts,
    links: {
      sheetUrl: sheetUrl,
      aiDocUrl: aiDocUrl
    },
    webAppUrl: getCanonicalWebAppUrl_()
  };
}

/* ============================================================================
 * 3B. FUNZIONI SERVER INTERATTIVE (`google.script.run`) — 0 CHIAMATE GARMIN/FOOTBAR
 * ============================================================================ */

/**
 * Salva `Titolo` e `Feedback_Utente` di un'attivita in `Corsa` o `Calcio` (senza mai toccare `Note_AI`)
 * e rigenera automaticamente `Storico_Allenamenti_AI` (e `Riepilogo` se assente).
 *
 * @param {{sheetName: string, id: string, title?: string, rpe?: number|null, tags?: Array<string>, note?: string}} payload
 * @return {Object} Oggetto JSON-serializzabile (senza Date) per `google.script.run`
 */
function saveActivityFeedback(payload) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { ok: false, error: 'Operazione gia in corso. Riprova tra qualche secondo.' };
  }

  try {
    const sheets = ensureAllSheets();
    const updated = updateActivityTitleAndFeedback(sheets, payload);

    // Assicura che Riepilogo esista e rigenera Storico_Allenamenti_AI con i nuovi Titolo / Feedback_Utente
    let precomputedRiepilogo = undefined;
    const riepSheet = sheets.ss.getSheetByName(APP_CONFIG.SHEETS.RIEPILOGO);
    if (!riepSheet || riepSheet.getLastRow() <= 1) {
      const riepRes = rebuildRiepilogoSheet(sheets);
      precomputedRiepilogo = riepRes.dataRows;
    }
    const docRes = updateAiMirrorDoc(sheets, precomputedRiepilogo);

    // Ricarica le ultime 5 attivita aggiornate per sincronizzare la UI senza ricaricare la pagina
    const soccerEnabled = isSoccerEnabled_();
    const corsaRows =
      sheets.corsa.getLastRow() > 1
        ? sheets.corsa
            .getRange(2, 1, sheets.corsa.getLastRow() - 1, APP_CONFIG.HEADERS.CORSA.length)
            .getValues()
        : [];
    const calcioRows =
      soccerEnabled && sheets.calcio && sheets.calcio.getLastRow() > 1
        ? sheets.calcio
            .getRange(2, 1, sheets.calcio.getLastRow() - 1, APP_CONFIG.HEADERS.CALCIO.length)
            .getValues()
        : [];
    const recentActivities = buildRecentActivitiesList(corsaRows, calcioRows, 5).map(function (act) {
      return Object.assign({}, act, {
        dateTimeIt: formatItalianDateTime_(act.dateTime)
      });
    });

    return {
      ok: true,
      updated: {
        sheetName: updated.sheetName,
        id: updated.id,
        title: updated.title,
        feedback: updated.feedback,
        parsedFeedback: updated.parsedFeedback
      },
      recentActivities: recentActivities,
      aiDocUpdated: Boolean(docRes && docRes.ok),
      aiDocError: docRes && !docRes.ok ? String(docRes.error || '') : ''
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  } finally {
    try {
      lock.releaseLock();
    } catch (e) {
      // Ignora
    }
  }
}

/**
 * Aggiunge una nuova nota in `Diario_Extra`, mantiene l'ordinamento decrescente per `Data`
 * e aggiorna `Storico_Allenamenti_AI` (sezione `## DIARIO_EXTRA`, ultimi 60 giorni).
 *
 * @param {{date?: string, category?: string, note: string}} payload
 * @return {Object}
 */
function addDiaryEntry(payload) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { ok: false, error: 'Operazione gia in corso. Riprova tra qualche secondo.' };
  }

  try {
    const sheets = ensureAllSheets();
    const res = appendDiaryEntryRow(sheets.diarioExtra, payload);
    const docRes = updateAiMirrorDoc(sheets);

    const entries = res.entries.map(function (entry) {
      return {
        rowNumber: entry.rowNumber,
        date: entry.date,
        dateIt: formatItalianDate_(entry.date),
        category: entry.category,
        note: entry.note
      };
    });

    return {
      ok: true,
      entries: entries,
      totalCount: res.totalCount,
      aiDocUpdated: Boolean(docRes && docRes.ok),
      aiDocError: docRes && !docRes.ok ? String(docRes.error || '') : ''
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  } finally {
    try {
      lock.releaseLock();
    } catch (e) {
      // Ignora
    }
  }
}

/**
 * Elimina una nota specifica da `Diario_Extra` e aggiorna `Storico_Allenamenti_AI`.
 *
 * @param {{rowNumber?: number, date: string, category: string, note: string}} payload
 * @return {Object}
 */
function deleteDiaryEntry(payload) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { ok: false, error: 'Operazione gia in corso. Riprova tra qualche secondo.' };
  }

  try {
    const sheets = ensureAllSheets();
    const res = deleteDiaryEntryRow(sheets.diarioExtra, payload);
    const docRes = updateAiMirrorDoc(sheets);

    const entries = res.entries.map(function (entry) {
      return {
        rowNumber: entry.rowNumber,
        date: entry.date,
        dateIt: formatItalianDate_(entry.date),
        category: entry.category,
        note: entry.note
      };
    });

    return {
      ok: true,
      deleted: Boolean(res.deleted),
      entries: entries,
      totalCount: res.totalCount,
      aiDocUpdated: Boolean(docRes && docRes.ok),
      aiDocError: docRes && !docRes.ok ? String(docRes.error || '') : ''
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  } finally {
    try {
      lock.releaseLock();
    } catch (e) {
      // Ignora
    }
  }
}

/**
 * Entry point HTTP GET della Web App (SOLA LETTURA, accesso protetto da Google "Solo io").
 * Funziona direttamente aprendo l'URL pulito `.../exec`; eventuali vecchi `?token=...` vengono ignorati.
 *
 * Modalita supportate:
 * 1) Callback OAuth Footbar: `?code=...[&state=...]` (oppure `?error=...`)
 * 2) Dashboard responsive (default): `.../exec` (NON avvia mai alcun sync!)
 * 3) Stato JSON: `?format=json` oppure `?action=status&format=json`
 * 4) Debug JSON Garmin: `?action=debug_garmin[&activity_id=123][&format=json]`
 * 5) Debug JSON Footbar: `?action=debug_footbar[&session_id=123][&format=json]`
 *
 * @param {GoogleAppsScript.Events.DoGet} e
 * @return {GoogleAppsScript.HTML.HtmlOutput|GoogleAppsScript.Content.TextOutput}
 */
function doGet(e) {
  const params = (e && e.parameter) || {};
  const format = String(params.format || 'html').toLowerCase();

  // --- A) Callback OAuth 2.0 Footbar ---
  if (params.code || params.error) {
    return handleFootbarOAuthCallback_(params);
  }

  // --- B) Azioni in sola lettura (nessun obbligo di ?token= con deploy "Solo io") ---
  const action = String(params.action || 'dashboard').toLowerCase();

  try {
    if (action === 'debug_garmin') {
      const report = debugInspectGarminActivity(params.activity_id || undefined);
      if (format === 'json') return jsonOutput_(report);
      return htmlOutput_(renderGarminDebugHtml_(report), 'Debug JSON Garmin');
    }

    if (action === 'debug_footbar') {
      const report = debugInspectFootbarSession(params.session_id || undefined);
      if (format === 'json') return jsonOutput_(report);
      return htmlOutput_(renderFootbarDebugHtml_(report), 'Debug JSON Footbar');
    }

    // Default / dashboard / status: SEMPRE sola lettura (nessun sync automatico su GET!)
    const payload = buildDashboardPayload_();
    if (format === 'json') {
      return jsonOutput_(payload);
    }

    const infoNotice =
      action === 'sync' || action === 'rebuild'
        ? 'Per sicurezza le azioni si avviano solo premendo i pulsanti qui sotto (il caricamento GET della pagina non modifica nulla).'
        : '';

    return htmlOutput_(renderDashboardHtml_(payload, infoNotice), 'Registro Allenamenti');
  } catch (err) {
    return renderErrorResponse_(
      format,
      500,
      'Errore durante il caricamento',
      err && err.message ? err.message : String(err)
    );
  }
}

/**
 * Entry point HTTP POST della Web App: esegue sync o rigenerazione SOLO su clic esplicito
 * dei pulsanti della dashboard (invio `<form method="post" target="_top">`).
 * Protetto da Google ("Solo io"); eventuali vecchi campi `token` vengono ignorati senza errori.
 *
 * @param {GoogleAppsScript.Events.DoPost} e
 * @return {GoogleAppsScript.HTML.HtmlOutput|GoogleAppsScript.Content.TextOutput}
 */
function doPost(e) {
  const params = (e && e.parameter) || {};
  const format = String(params.format || 'html').toLowerCase();
  const action = String(params.action || '').toLowerCase();

  try {
    if (action === 'rebuild') {
      const res = rebuildOutputsOnly();
      if (format === 'json') return jsonOutput_(res);
      return htmlOutput_(renderRebuildResultHtml_(res), 'Rigenera Riepilogo & Doc AI');
    }

    if (action === 'sync') {
      const source = String(params.source || 'all').toLowerCase();
      if (['all', 'garmin', 'footbar'].indexOf(source) === -1) {
        return renderErrorResponse_(
          format,
          400,
          'Parametro source non valido',
          'Valori ammessi per source: all, garmin, footbar.'
        );
      }
      const summary = runManualSync({ source: source });
      if (format === 'json') return jsonOutput_(summary);
      return htmlOutput_(renderSyncResultHtml_(summary, source), 'Risultato Sync Allenamenti');
    }

    const payload = buildDashboardPayload_();
    if (format === 'json') {
      return jsonOutput_({ ok: false, error: 'Azione POST non valida: ' + action });
    }
    return htmlOutput_(
      renderDashboardHtml_(payload, 'Azione non riconosciuta: seleziona un pulsante dalla dashboard.'),
      'Registro Allenamenti'
    );
  } catch (err) {
    return renderErrorResponse_(
      format,
      500,
      'Errore durante l\'esecuzione',
      err && err.message ? err.message : String(err)
    );
  }
}

/**
 * Gestisce il ritorno OAuth da Footbar (`https://link.footbar.com/service-consent/`).
 * @param {Object} params
 * @return {GoogleAppsScript.HTML.HtmlOutput}
 */
function handleFootbarOAuthCallback_(params) {
  const check = consumeFootbarOAuthPending(params.state || '');

  if (params.error) {
    return htmlOutput_(
      renderSimpleMessageHtml_(
        'Autorizzazione Footbar annullata',
        'Footbar ha restituito: ' +
          params.error +
          (params.error_description ? ' - ' + params.error_description : ''),
        false
      ),
      'Autorizzazione annullata'
    );
  }

  if (!check.valid || !check.pending) {
    const hint = params.code
      ? 'Nessuna sessione OAuth pendente attiva (validita 15 min) oppure state non corrispondente. ' +
        'Per collegare Footbar in 1 clic, avvia prima "Sync Allenamenti -> Setup & Connessioni -> 4. Autorizza Footbar" dal Google Sheet; ' +
        'oppure copia questo codice e incollalo in "Inserisci codice OAuth Footbar (manuale)": ' +
        params.code
      : 'Stato OAuth Footbar non valido o scaduto. Riavvia la procedura dal Google Sheet.';

    return htmlOutput_(
      renderSimpleMessageHtml_('Sessione OAuth Footbar non attiva', hint, false),
      'Errore OAuth Footbar'
    );
  }

  try {
    exchangeFootbarCode(params.code, check.pending);
    return htmlOutput_(
      renderSimpleMessageHtml_(
        'Footbar collegato!',
        'Autorizzazione completata e refresh token salvato nelle Script Properties. Ora puoi chiudere questa scheda e lanciare il sync manuale.',
        true
      ),
      'Footbar collegato'
    );
  } catch (e) {
    return htmlOutput_(
      renderSimpleMessageHtml_('Errore scambio token Footbar', e.message || String(e), false),
      'Errore OAuth Footbar'
    );
  }
}

/* ============================================================================
 * 4. RENDERING RESPONSIVE HTML / JSON (MOBILE < 640px + WIDE 2-COL >= 860px)
 * ============================================================================ */

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj, null, 2)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function htmlOutput_(html, title) {
  const out = HtmlService.createHtmlOutput(html)
    .setTitle(title || 'Registro Allenamenti')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  if (WEBAPP_FAVICON_URL && typeof out.setFaviconUrl === 'function') {
    out.setFaviconUrl(WEBAPP_FAVICON_URL);
  }
  return out;
}

/**
 * Serializza un oggetto JS per incorporarlo in sicurezza dentro un tag `<script>`.
 * @param {*} obj
 * @return {string}
 */
function safeJsonForScript_(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtml_(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function baseStyles_() {
  return (
    '<style>' +
    '*,*::before,*::after{box-sizing:border-box;}' +
    'html,body{margin:0;padding:0;}' +
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0f172a;color:#e2e8f0;padding:12px;line-height:1.4;}' +
    '.wrap{max-width:1120px;margin:0 auto;width:100%;}' +
    '.wrap-narrow{max-width:760px;margin:0 auto;width:100%;}' +
    '.card{background:#1e293b;border:1px solid #334155;border-radius:14px;padding:14px;margin-bottom:12px;min-width:0;}' +
    '.hero-card{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px 12px;}' +
    '.hero-left{min-width:0;flex:1 1 240px;}' +
    '.hero-meta{display:flex;flex-wrap:wrap;gap:4px 10px;font-size:12.5px;color:#94a3b8;margin:0;}' +
    '.hero-meta span{white-space:nowrap;}' +
    '.hero-meta strong{color:#cbd5e1;font-weight:600;}' +
    '.countdown-box{background:linear-gradient(135deg,#1e3a8a 0%,#0f172a 100%);border:1px solid #3b82f6;border-radius:12px;padding:9px 13px;min-width:0;width:100%;}' +
    '.countdown-label{font-size:10.5px;text-transform:uppercase;letter-spacing:.05em;color:#93c5fd;font-weight:700;line-height:1.3;}' +
    '.countdown-val{font-size:15px;font-weight:700;color:#f8fafc;margin-top:2px;white-space:nowrap;line-height:1.3;}' +
    '.tabs-bar{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;background:#0f172a;border:1px solid #334155;border-radius:10px;padding:3px;width:100%;flex:1 1 100%;}' +
    '.tab-btn{appearance:none;border:none;background:transparent;color:#94a3b8;font-size:12.5px;font-weight:700;padding:7px 8px;border-radius:7px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background .15s,color .15s;min-height:30px;}' +
    '.tab-btn:hover{color:#e2e8f0;}' +
    '.tab-btn.active{background:#2563eb;color:#ffffff;}' +
    '.tab-panel{display:none;}' +
    '.tab-panel.active{display:block;}' +
    '.dashboard-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:stretch;}' +
    '.dashboard-grid .card{margin-bottom:0;}' +
    '.card-week{order:1;}' +
    '.card-actions{order:2;}' +
    '.card-archive{order:3;}' +
    '.card-status{order:4;}' +
    'h1{font-size:20px;margin:0 0 5px;color:#f8fafc;line-height:1.2;}' +
    'h2{font-size:12.5px;margin:0 0 10px;color:#94a3b8;text-transform:uppercase;letter-spacing:.05em;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;}' +
    '.week-vs{font-size:12px;color:#94a3b8;font-weight:600;text-transform:none;letter-spacing:0;}' +
    '.sub{font-size:13px;color:#94a3b8;margin:0;}' +
    '.badge{display:inline-block;padding:3px 9px;border-radius:999px;font-size:10.5px;font-weight:700;margin-bottom:6px;letter-spacing:.03em;}' +
    '.ok{background:#064e3b;color:#6ee7b7;}' +
    '.warn{background:#78350f;color:#fcd34d;}' +
    '.err{background:#7f1d1d;color:#fca5a5;}' +
    '.info{background:#1e3a8a;color:#93c5fd;}' +
    '.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}' +
    '.grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;}' +
    '.kpi{background:#0f172a;border:1px solid #334155;border-radius:10px;padding:8px 6px;min-width:0;text-align:center;}' +
    '.kpi .v{font-size:19px;font-weight:700;color:#f8fafc;line-height:1.2;overflow-wrap:break-word;}' +
    '.kpi .l{font-size:11px;color:#94a3b8;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
    '.delta{display:inline-block;font-size:11px;font-weight:700;padding:2px 7px;border-radius:6px;white-space:nowrap;}' +
    '.delta-up{background:#064e3b;color:#6ee7b7;}' +
    '.delta-down{background:#451a03;color:#fcd34d;}' +
    '.delta-flat{background:#1e293b;color:#94a3b8;border:1px solid #334155;}' +
    '.week-block{background:#0f172a;border:1px solid #334155;border-radius:10px;padding:10px 12px;margin-bottom:8px;min-width:0;}' +
    '.week-block:last-child{margin-bottom:0;}' +
    '.week-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;}' +
    '.week-title{font-size:12.5px;font-weight:700;color:#cbd5e1;}' +
    '.week-main{font-size:18px;font-weight:700;color:#f8fafc;line-height:1.25;}' +
    '.week-main-sub{font-size:13.5px;font-weight:500;color:#94a3b8;}' +
    '.week-main-soccer{display:flex;align-items:center;flex-wrap:wrap;gap:5px;font-size:15px;font-weight:600;color:#f8fafc;line-height:1.3;}' +
    '.count-pill{display:inline-flex;align-items:center;justify-content:center;min-width:23px;height:21px;padding:0 6px;border-radius:999px;background:rgba(56,189,248,.16);border:1px solid rgba(56,189,248,.48);color:#38bdf8;font-size:13px;font-weight:800;line-height:1;}' +
    '.count-label{color:#f8fafc;font-weight:600;}' +
    '.week-meta{font-size:12px;color:#94a3b8;margin-top:3px;line-height:1.38;}' +
    '.week-meta strong{color:#cbd5e1;font-weight:600;}' +
    '.week-meta-prev{font-size:11.5px;color:#64748b;margin-top:2px;line-height:1.35;}' +
    '.item{padding:10px 0;border-top:1px solid #334155;}' +
    '.item:first-child{border-top:none;padding-top:0;}' +
    '.item-title{font-weight:600;color:#f8fafc;overflow-wrap:break-word;}' +
    '.item-meta{font-size:12px;color:#94a3b8;margin-top:2px;}' +
    '.tag{display:inline-block;padding:2px 7px;border-radius:6px;font-size:11px;font-weight:600;background:#334155;color:#e2e8f0;margin-right:6px;}' +
    '.tag-run{background:#115e59;color:#99f6e4;}' +
    '.tag-soccer{background:#312e81;color:#c7d2fe;}' +
    '.tag-fb-set{background:#064e3b;color:#6ee7b7;font-size:11px;padding:2px 7px;border-radius:999px;font-weight:600;}' +
    '.tag-fb-empty{background:#1e293b;border:1px solid #475569;color:#94a3b8;font-size:11px;padding:2px 7px;border-radius:999px;font-weight:600;}' +
    '.alert{background:#451a03;border:1px solid #b45309;color:#fde68a;border-radius:10px;padding:10px 12px;margin-top:10px;font-size:13px;}' +
    '.alert-err{background:#450a0a;border-color:#b91c1c;color:#fecaca;}' +
    '.alert-info{background:#172554;border-color:#2563eb;color:#bfdbfe;}' +
    '.actions{display:flex;flex-direction:column;gap:9px;min-width:0;}' +
    '.actions form{margin:0;width:100%;}' +
    '.btn{display:block;width:100%;min-height:44px;padding:11px 14px;border:none;border-radius:10px;font-size:15px;font-weight:700;cursor:pointer;text-align:center;text-decoration:none;transition:opacity .15s;min-width:0;}' +
    '.btn:disabled{opacity:.6;cursor:wait;}' +
    '.btn-primary{background:#2563eb;color:#fff;}' +
    '.btn-garmin{background:#0f766e;color:#fff;}' +
    '.btn-footbar{background:#4338ca;color:#fff;}' +
    '.btn-rebuild{background:#334155;color:#f8fafc;border:1px solid #475569;}' +
    '.btn-back{background:#0f172a;color:#e2e8f0;border:1px solid #475569;margin-top:10px;}' +
    '.btn-save{background:#059669;color:#fff;min-height:40px;padding:9px 14px;font-size:14px;}' +
    '.btn-del{appearance:none;background:#450a0a;border:1px solid #991b1b;color:#fca5a5;border-radius:7px;padding:5px 9px;font-size:11.5px;font-weight:700;cursor:pointer;flex-shrink:0;}' +
    '.btn-del:disabled{opacity:.5;cursor:wait;}' +
    '.links-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:10px;}' +
    '.link-btn{display:flex;align-items:center;justify-content:center;width:100%;min-width:0;min-height:42px;padding:9px 8px;border-radius:10px;background:#0f172a;border:1px solid #334155;color:#93c5fd;text-decoration:none;text-align:center;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
    '.link-btn.disabled{color:#64748b;pointer-events:none;}' +
    '.pill-ok{color:#6ee7b7;font-weight:700;}' +
    '.pill-warn{color:#fcd34d;font-weight:700;}' +
    '.pill-miss{color:#fca5a5;font-weight:700;}' +
    // Moduli interattivi: Accordion Ultime 5, Editor Feedback, Diario Extra
    '.acc-list{display:flex;flex-direction:column;gap:8px;}' +
    '.acc-item{background:#0f172a;border:1px solid #334155;border-radius:11px;overflow:hidden;min-width:0;}' +
    '.acc-item.open{border-color:#3b82f6;}' +
    '.acc-head{width:100%;background:transparent;border:none;color:inherit;text-align:left;padding:10px 12px;cursor:pointer;display:flex;flex-direction:column;gap:4px;}' +
    '.acc-top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;}' +
    '.acc-badges{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:11px;color:#94a3b8;}' +
    '.acc-title-row{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;}' +
    '.acc-title{font-size:14.5px;font-weight:700;color:#f8fafc;overflow-wrap:break-word;}' +
    '.acc-metric{font-size:12px;color:#94a3b8;white-space:nowrap;}' +
    '.acc-fb-preview{font-size:11.5px;color:#6ee7b7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
    '.acc-body{display:none;padding:10px 12px 12px;border-top:1px solid #1e293b;background:#0b1220;}' +
    '.acc-item.open .acc-body{display:block;}' +
    '.field-grp{margin-bottom:10px;}' +
    '.field-grp:last-child{margin-bottom:0;}' +
    '.field-lbl{display:block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:#94a3b8;margin-bottom:5px;}' +
    '.txt-in{width:100%;background:#0f172a;border:1px solid #334155;border-radius:8px;padding:8px 10px;color:#f8fafc;font-size:14px;font-family:inherit;min-height:38px;}' +
    '.txt-in:focus{outline:none;border-color:#3b82f6;}' +
    '.rpe-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px;}' +
    '.rpe-btn{appearance:none;background:#0f172a;border:1px solid #334155;border-radius:7px;color:#cbd5e1;font-size:13px;font-weight:700;min-height:34px;cursor:pointer;transition:all .12s;}' +
    '.rpe-btn.active{background:#2563eb;border-color:#60a5fa;color:#fff;}' +
    '.chip-row{display:flex;flex-wrap:wrap;gap:6px;}' +
    '.chip{appearance:none;background:#0f172a;border:1px solid #334155;border-radius:999px;color:#cbd5e1;font-size:12px;font-weight:600;padding:5px 10px;cursor:pointer;transition:all .12s;}' +
    '.chip.active{background:#1d4ed8;border-color:#60a5fa;color:#fff;}' +
    '.chip-cat.active{background:#0f766e;border-color:#2dd4bf;color:#fff;}' +
    '.save-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px;}' +
    '.save-row .btn-save{width:auto;flex:0 0 auto;min-width:150px;}' +
    '.save-msg{font-size:12px;font-weight:600;}' +
    '.save-msg.ok-msg{color:#6ee7b7;}' +
    '.save-msg.err-msg{color:#fca5a5;}' +
    '.diary-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:start;}' +
    '.diary-grid .card{margin-bottom:0;}' +
    '.diary-list{display:flex;flex-direction:column;gap:7px;}' +
    '.diary-row{background:#0f172a;border:1px solid #334155;border-radius:10px;padding:9px 11px;display:flex;justify-content:space-between;align-items:flex-start;gap:10px;}' +
    '.diary-info{min-width:0;flex:1 1 auto;}' +
    '.diary-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:#94a3b8;margin-bottom:3px;}' +
    '.diary-note{font-size:13.5px;color:#f8fafc;overflow-wrap:break-word;}' +
    '.maint-footer{margin-top:12px;background:#0b1220;border:1px solid #1e293b;border-radius:12px;padding:10px 14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:#94a3b8;}' +
    '.maint-item{display:flex;align-items:center;gap:8px;min-width:0;}' +
    '.maint-text{min-width:0;line-height:1.35;}' +
    '.dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex-shrink:0;}' +
    '.dot-ok{background:#10b981;}' +
    '.dot-yellow{background:#f59e0b;}' +
    '.dot-red{background:#ef4444;}' +
    'pre{background:#020617;border:1px solid #334155;border-radius:8px;padding:12px;overflow-x:auto;font-size:12px;color:#cbd5e1;white-space:pre-wrap;word-break:break-word;}' +
    'table{width:100%;border-collapse:collapse;font-size:13px;}' +
    'th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #334155;vertical-align:top;overflow-wrap:break-word;}' +
    'th{color:#94a3b8;font-size:11.5px;}' +
    'tr:last-child td{border-bottom:none;}' +
    '@media(min-width:640px){.countdown-box{width:auto;flex:0 0 auto;}.rpe-grid{grid-template-columns:repeat(10,minmax(0,1fr));}}' +
    // Tablet & Desktop base (860px–1379px o max-height 679px): layout compatto zero-scroll confermato su 1317x650
    '@media(min-width:860px){' +
    'body{padding:0;}' +
    '.wrap{max-width:1160px;min-height:100dvh;display:flex;flex-direction:column;justify-content:flex-start;padding:14px 20px;}' +
    '.wrap-narrow{max-width:800px;padding:20px;}' +
    '.card{padding:12px 16px;margin-bottom:10px;}' +
    '.hero-card{padding:10px 16px;gap:10px 14px;}' +
    '.badge{margin-bottom:4px;font-size:10px;padding:2px 8px;}' +
    'h1{font-size:19px;margin:0 0 3px;}' +
    'h2{font-size:12px;margin:0 0 8px;}' +
    '.countdown-box{padding:8px 14px;}' +
    '.dashboard-grid{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-areas:"week actions" "archive status";gap:10px 14px;}' +
    '.diary-grid{grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:12px 14px;}' +
    '.card-week{grid-area:week;order:0;}' +
    '.card-actions{grid-area:actions;order:0;}' +
    '.card-archive{grid-area:archive;order:0;}' +
    '.card-status{grid-area:status;order:0;}' +
    '.week-block{padding:8px 11px;margin-bottom:7px;}' +
    '.week-head{margin-bottom:3px;}' +
    '.week-main{font-size:17px;}' +
    '.week-main-sub{font-size:13px;}' +
    '.week-main-soccer{font-size:14.5px;}' +
    '.week-meta{font-size:11.5px;margin-top:2px;line-height:1.32;}' +
    '.week-meta-prev{font-size:11px;margin-top:2px;line-height:1.3;}' +
    '.actions{gap:7px;}' +
    '.btn{min-height:36px;padding:9px 14px;font-size:14px;}' +
    '.kpi{padding:8px 10px;}' +
    '.kpi .v{font-size:18px;}' +
    '.links-row{margin-top:9px;}' +
    '.link-btn{min-height:36px;padding:8px 10px;}' +
    'th{padding:4px 8px;font-size:11px;}' +
    'td{padding:5px 8px;font-size:12.5px;}' +
    '.maint-footer{margin-top:10px;padding:8px 16px;}' +
    '}' +
    // Barra tab integrata nell'header su tablet/desktop (>= 1024px) per 0px di altezza extra
    '@media(min-width:1024px){' +
    '.hero-card{flex-wrap:nowrap;}' +
    '.hero-left{flex:1 1 auto;}' +
    '.tabs-bar{width:auto;flex:0 0 auto;min-width:290px;}' +
    '.tab-btn{padding:6px 13px;font-size:12.5px;}' +
    '}' +
    // Scaling Desktop dedicato per schermi piu grandi (es. 1528x732) mantenendo zero scroll verticale anche con banner Google
    '@media(min-width:1380px) and (min-height:680px){' +
    'body{font-size:15px;}' +
    '.wrap{max-width:1280px;padding:14px 24px 12px;}' +
    '.card{padding:14px 18px;margin-bottom:11px;}' +
    '.hero-card{padding:11px 18px;gap:16px;}' +
    'h1{font-size:21px;margin:0 0 3px;}' +
    'h2{font-size:12.5px;margin:0 0 9px;}' +
    '.hero-meta{font-size:13.5px;}' +
    '.countdown-box{padding:9px 16px;}' +
    '.countdown-label{font-size:11px;}' +
    '.countdown-val{font-size:16.5px;}' +
    '.tabs-bar{min-width:330px;padding:4px;}' +
    '.tab-btn{padding:7px 15px;font-size:13.5px;}' +
    '.dashboard-grid{gap:11px 16px;}' +
    '.diary-grid{gap:12px 16px;}' +
    '.week-block{padding:9px 14px;margin-bottom:8px;}' +
    '.week-title{font-size:13.5px;}' +
    '.week-main{font-size:19px;}' +
    '.week-main-sub{font-size:14px;}' +
    '.week-main-soccer{font-size:16px;gap:6px;}' +
    '.count-pill{min-width:25px;height:23px;font-size:13.5px;}' +
    '.week-meta{font-size:13px;margin-top:3px;}' +
    '.week-meta-prev{font-size:12px;margin-top:2px;}' +
    '.actions{gap:8px;}' +
    '.btn{min-height:40px;padding:10px 16px;font-size:15px;}' +
    '.kpi{padding:10px 12px;}' +
    '.kpi .v{font-size:21px;}' +
    '.kpi .l{font-size:12px;}' +
    '.links-row{margin-top:10px;gap:10px;}' +
    '.link-btn{min-height:40px;padding:8px 12px;font-size:14px;}' +
    'th{padding:5px 8px;font-size:12px;}' +
    'td{padding:6px 8px;font-size:13.5px;}' +
    '.maint-footer{margin-top:11px;padding:9px 18px;font-size:13px;}' +
    '}' +
    '</style>'
  );
}

function actionFormScript_() {
  return (
    '<script>' +
    'function handleActionSubmit(formEl){' +
    '  var btn=formEl.querySelector("button[type=submit]");' +
    '  var label=(btn&&btn.getAttribute("data-loading"))||"Sincronizzazione in corso...";' +
    '  var allBtns=document.querySelectorAll("form button.btn");' +
    '  for(var i=0;i<allBtns.length;i++){allBtns[i].disabled=true;}' +
    '  if(btn){btn.innerText=label;}' +
    '  return true;' +
    '}' +
    '</script>'
  );
}

/**
 * Costruisce un pulsante POST esplicito sicuro (`<form method="post" target="_top">`) senza token obbligatorio.
 */
function buildPostActionForm_(webAppUrl, action, source, label, loadingLabel, btnClass) {
  const sourceInput = source
    ? '<input type="hidden" name="source" value="' + escapeHtml_(source) + '">'
    : '';
  return (
    '<form method="post" action="' +
    escapeHtml_(webAppUrl) +
    '" target="_top" onsubmit="return handleActionSubmit(this);">' +
    '<input type="hidden" name="action" value="' +
    escapeHtml_(action) +
    '">' +
    sourceInput +
    '<button type="submit" class="btn ' +
    escapeHtml_(btnClass) +
    '" data-loading="' +
    escapeHtml_(loadingLabel) +
    '">' +
    escapeHtml_(label) +
    '</button>' +
    '</form>'
  );
}

function buildBackToDashboardLink_() {
  const url = getCanonicalWebAppUrl_();
  return (
    '<a class="btn btn-back" href="' +
    escapeHtml_(url) +
    '" target="_top">Torna alla Dashboard</a>'
  );
}

function renderErrorResponse_(format, code, title, message) {
  if (format === 'json') {
    return jsonOutput_({ ok: false, status: code, error: title, message: message });
  }
  return htmlOutput_(renderSimpleMessageHtml_(title + ' (' + code + ')', message, false), title);
}

function renderSimpleMessageHtml_(title, message, isSuccess) {
  const badgeClass = isSuccess ? 'ok' : 'err';
  const badgeText = isSuccess ? 'COMPLETATO' : 'ATTENZIONE';
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    baseStyles_() +
    '</head><body><div class="wrap-narrow"><div class="card">' +
    '<div class="badge ' +
    badgeClass +
    '">' +
    badgeText +
    '</div>' +
    '<h1>' +
    escapeHtml_(title) +
    '</h1>' +
    '<p class="sub" style="color:#cbd5e1;font-size:14px;word-break:break-word;">' +
    escapeHtml_(message) +
    '</p>' +
    '</div></div></body></html>'
  );
}

function kmDeltaPillHtml_(diffKm) {
  const n = Number(diffKm) || 0;
  if (Math.abs(n) < 0.005) {
    return '<span class="delta delta-flat">= prec.</span>';
  }
  const cls = n > 0 ? 'delta-up' : 'delta-down';
  const sign = n > 0 ? '+' : '-';
  const absN = Math.abs(n);
  const rounded1 = roundNumber(absN, 1);
  const numStr = rounded1 > 0 ? formatItalianNumber_(rounded1, 1) : formatItalianNumber_(absN, 2);
  return '<span class="delta ' + cls + '">' + escapeHtml_(sign + numStr + ' km') + '</span>';
}

function sessionDeltaPillHtml_(diffSessions) {
  const n = Number(diffSessions) || 0;
  if (n === 0) {
    return '<span class="delta delta-flat">= prec.</span>';
  }
  const cls = n > 0 ? 'delta-up' : 'delta-down';
  const sign = n > 0 ? '+' : '-';
  const absN = Math.abs(n);
  const word = absN === 1 ? 'seduta' : 'sedute';
  return '<span class="delta ' + cls + '">' + escapeHtml_(sign + absN + ' ' + word) + '</span>';
}

/**
 * Renderizza la card "Questa settimana" con confronto compatto vs settimana ISO precedente
 * e calcio deduplicato (±90 min Garmin/Footbar, separando Campo grande e Indoor/Ridotto).
 * @param {Object} week
 * @param {string=} indoorLabelOptional
 * @param {{soccerEnabled?: boolean, footbarEnabled?: boolean}=} modeOpts
 * @return {string}
 */
function renderCurrentWeekCardHtml_(week, indoorLabelOptional, modeOpts) {
  const w = week || {};
  const opts = modeOpts || {};
  const soccerEnabled = opts.soccerEnabled !== undefined ? Boolean(opts.soccerEnabled) : true;
  const footbarEnabled = opts.footbarEnabled !== undefined ? Boolean(opts.footbarEnabled) : true;
  const indoorLabel = indoorLabelOptional || getIndoorSoccerLabel();
  const rCur = (w.runs && w.runs.current) || { count: 0, km: 0 };
  const rPrev = (w.runs && w.runs.previous) || { count: 0, km: 0 };
  const sCur = (w.soccer && w.soccer.current) || {
    totalSessions: 0,
    outdoorCount: 0,
    indoorCount: 0,
    totalDistKm: 0,
    totalHsrPlusM: 0,
    hasFootbarSessions: false
  };
  const sPrev = (w.soccer && w.soccer.previous) || {
    totalSessions: 0,
    outdoorCount: 0,
    indoorCount: 0,
    totalDistKm: 0,
    totalHsrPlusM: 0,
    hasFootbarSessions: false
  };

  const curWeekShort = w.currentWeekShort || shortIsoWeek_(w.currentWeekKey || '');
  const prevWeekShort = w.prevWeekShort || shortIsoWeek_(w.prevWeekKey || '');

  const curDistKm =
    !footbarEnabled && typeof sCur.garminDistKm === 'number'
      ? sCur.garminDistKm
      : typeof sCur.totalDistKm === 'number'
        ? sCur.totalDistKm
        : Number(sCur.footbarDistKm) || 0;
  const curHsrM =
    typeof sCur.totalHsrPlusM === 'number' ? sCur.totalHsrPlusM : Number(sCur.footbarHsrPlusM) || 0;
  const curShowHsr = footbarEnabled && Boolean(sCur.hasFootbarSessions || curHsrM > 0);

  const prevDistKm =
    !footbarEnabled && typeof sPrev.garminDistKm === 'number'
      ? sPrev.garminDistKm
      : typeof sPrev.totalDistKm === 'number'
        ? sPrev.totalDistKm
        : Number(sPrev.footbarDistKm) || 0;
  const prevHsrM =
    typeof sPrev.totalHsrPlusM === 'number' ? sPrev.totalHsrPlusM : Number(sPrev.footbarHsrPlusM) || 0;
  const prevShowHsr = footbarEnabled && Boolean(sPrev.hasFootbarSessions || prevHsrM > 0);

  const curSoccerDistLine =
    'Distanza: <strong>' +
    escapeHtml_(formatItalianKm_(curDistKm)) +
    ' km</strong>' +
    (curShowHsr ? ' &middot; <strong>' + escapeHtml_(curHsrM) + ' m HSR+</strong>' : '');

  let prevSoccerLine = '';
  if (prevShowHsr) {
    prevSoccerLine =
      'Prec.: ' + escapeHtml_(formatItalianKm_(prevDistKm)) + ' km &middot; ' + escapeHtml_(prevHsrM) + ' m HSR+';
  } else if (prevDistKm > 0 || sPrev.totalSessions > 0) {
    prevSoccerLine = 'Prec.: ' + escapeHtml_(formatItalianKm_(prevDistKm)) + ' km';
  } else {
    prevSoccerLine = 'Prec.: nessuna seduta';
  }

  const soccerBlockHtml = soccerEnabled
    ? '<div class="week-block">' +
      '<div class="week-head"><span class="week-title">Calcio</span>' +
      sessionDeltaPillHtml_(w.soccer ? w.soccer.diffTotal : 0) +
      '</div>' +
      '<div class="week-main week-main-soccer">' +
      '<span class="count-pill">' +
      (sCur.outdoorCount || 0) +
      '</span><span class="count-label">Campo grande</span>' +
      '<span class="week-main-sub">&middot;</span>' +
      '<span class="count-pill">' +
      (sCur.indoorCount || 0) +
      '</span><span class="count-label">' +
      escapeHtml_(indoorLabel) +
      '</span>' +
      '</div>' +
      '<div class="week-meta">' +
      curSoccerDistLine +
      '</div>' +
      '<div class="week-meta-prev">' +
      prevSoccerLine +
      '</div>' +
      '</div>'
    : '';

  return (
    '<div class="card card-week">' +
    '<h2><span>Questa settimana</span><span class="week-vs">' +
    escapeHtml_(curWeekShort) +
    ' vs ' +
    escapeHtml_(prevWeekShort) +
    '</span></h2>' +
    '<div class="week-block">' +
    '<div class="week-head"><span class="week-title">Corsa</span>' +
    kmDeltaPillHtml_(w.runs ? w.runs.diffKm : 0) +
    '</div>' +
    '<div class="week-main">' +
    escapeHtml_(formatItalianKm_(rCur.km)) +
    ' km <span class="week-main-sub">&middot; ' +
    rCur.count +
    (rCur.count === 1 ? ' uscita' : ' uscite') +
    '</span></div>' +
    '<div class="week-meta">Prec.: ' +
    escapeHtml_(formatItalianKm_(rPrev.km)) +
    ' km (' +
    rPrev.count +
    (rPrev.count === 1 ? ' uscita' : ' uscite') +
    ')</div>' +
    '</div>' +
    soccerBlockHtml +
    '</div>'
  );
}

/**
 * Renderizza il footer discreto con le spie di manutenzione (Limite Footbar 7 gg + Scadenza Garmin Key 365 gg).
 * Ogni spia usa flex con pallino `flex-shrink: 0` e un singolo `<span>` testo per evitare a-capo dopo il pallino su 360px.
 * @param {Object} maintenance
 * @param {{footbarEnabled?: boolean}=} modeOpts
 * @return {string}
 */
function renderMaintenanceFooterHtml_(maintenance, modeOpts) {
  const opts = modeOpts || {};
  const footbarEnabled = opts.footbarEnabled !== undefined ? Boolean(opts.footbarEnabled) : true;
  const fb = (maintenance && maintenance.footbarCalls) || { count: 0, limit: 100, level: 'ok' };
  const gk = (maintenance && maintenance.garminKey) || {
    createdAt: '',
    daysRemaining: 365,
    validityDays: 365,
    level: 'ok'
  };

  const fbDot = fb.level === 'red' ? 'dot-red' : fb.level === 'yellow' ? 'dot-yellow' : 'dot-ok';
  const fbTextCls = fb.level === 'red' ? 'pill-miss' : fb.level === 'yellow' ? 'pill-warn' : '';

  const gkDot = gk.level === 'red' ? 'dot-red' : gk.level === 'yellow' ? 'dot-yellow' : 'dot-ok';
  const gkTextCls = gk.level === 'red' ? 'pill-miss' : gk.level === 'yellow' ? 'pill-warn' : '';
  const gkDateIt = gk.createdAt ? formatItalianDate_(gk.createdAt) : '';
  const gkWarnNote = gk.daysRemaining < 30 ? ' · Rinnova presto' : '';

  const footbarItemHtml = footbarEnabled
    ? '<div class="maint-item">' +
      '<span class="dot ' +
      fbDot +
      '"></span>' +
      '<span class="maint-text">Footbar: <strong class="' +
      fbTextCls +
      '">' +
      fb.count +
      '/' +
      fb.limit +
      '</strong> chiamate (7 gg)</span>' +
      '</div>'
    : '';

  return (
    '<footer class="maint-footer">' +
    footbarItemHtml +
    '<div class="maint-item">' +
    '<span class="dot ' +
    gkDot +
    '"></span>' +
    '<span class="maint-text">Garmin Key: <strong class="' +
    gkTextCls +
    '">' +
    gk.daysRemaining +
    '/' +
    gk.validityDays +
    ' gg</strong>' +
    (gkDateIt ? ' (dal ' + escapeHtml_(gkDateIt) + ')' : '') +
    escapeHtml_(gkWarnNote) +
    '</span>' +
    '</div>' +
    '</footer>'
  );
}

/**
 * Genera lo script client-side per le 3 schede (`Panoramica`, `Ultime 5`, `Diario Extra`),
 * l'editor accordion del feedback attivita e il form/storico `Diario_Extra` tramite `google.script.run`.
 *
 * @param {Object} initData
 * @return {string}
 */
function dashboardInteractiveScript_(initData) {
  return (
    '<script>' +
    'window.__DASH__=' +
    safeJsonForScript_(initData) +
    ';' +
    '(function(){' +
    '  var state=window.__DASH__;' +
    '  var openActKey="";' +
    '  var selectedDiaryCat=state.diaryCategories[0]||"Altro sport";' +
    '  function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/\'/g,"&#39;");}' +
    '  function actKey(a){return a.sheetName+"::"+a.id;}' +
    '  function switchTab(tabId){' +
    '    var btns=document.querySelectorAll(".tab-btn");' +
    '    var panels=document.querySelectorAll(".tab-panel");' +
    '    for(var i=0;i<btns.length;i++){' +
    '      var active=btns[i].getAttribute("data-tab")===tabId;' +
    '      btns[i].classList.toggle("active",active);' +
    '      btns[i].setAttribute("aria-selected",active?"true":"false");' +
    '    }' +
    '    for(var j=0;j<panels.length;j++){' +
    '      panels[j].classList.toggle("active",panels[j].id==="tab-"+tabId);' +
    '    }' +
    '  }' +
    '  var tabBtns=document.querySelectorAll(".tab-btn");' +
    '  for(var t=0;t<tabBtns.length;t++){' +
    '    tabBtns[t].addEventListener("click",function(){switchTab(this.getAttribute("data-tab"));});' +
    '  }' +
    '  function renderRecentActivities(flashKey,flashText,flashIsErr){' +
    '    var container=document.getElementById("recent-activities-list");' +
    '    if(!container)return;' +
    '    var list=state.recentActivities||[];' +
    '    if(list.length===0){' +
    '      container.innerHTML="<p class=\\"sub\\">Nessuna attivita importata nello Sheet. Avvia prima un sync manuale dalla scheda Panoramica.</p>";' +
    '      return;' +
    '    }' +
    '    var html="";' +
    '    for(var i=0;i<list.length;i++){' +
    '      var a=list[i];' +
    '      var key=actKey(a);' +
    '      var isOpen=openActKey===key;' +
    '      var pf=a.parsedFeedback||{rpe:null,tags:[],note:""};' +
    '      var activeTags={};' +
    '      for(var ti=0;ti<(pf.tags||[]).length;ti++){activeTags[String(pf.tags[ti]).toLowerCase()]=pf.tags[ti];}' +
    '      var catCls=a.category==="Corsa"?"tag-run":"tag-soccer";' +
    '      var fbBadge=a.feedback?"<span class=\\"tag-fb-set\\">Feedback OK</span>":"<span class=\\"tag-fb-empty\\">+ Feedback</span>";' +
    '      var rpeHtml="";' +
    '      for(var r=1;r<=10;r++){' +
    '        rpeHtml+="<button type=\\"button\\" class=\\"rpe-btn"+(pf.rpe===r?" active":"")+"\\" data-rpe=\\""+r+"\\">"+r+"</button>";' +
    '      }' +
    '      var ctxHtml="";' +
    '      var presetLower={};' +
    '      for(var ci=0;ci<state.contextTags.length;ci++){' +
    '        var ct=state.contextTags[ci];' +
    '        presetLower[ct.toLowerCase()]=true;' +
    '        ctxHtml+="<button type=\\"button\\" class=\\"chip"+(activeTags[ct.toLowerCase()]?" active":"")+"\\" data-tag=\\""+esc(ct)+"\\">"+esc(ct)+"</button>";' +
    '      }' +
    '      var sessHtml="";' +
    '      for(var si=0;si<state.sessionTags.length;si++){' +
    '        var stg=state.sessionTags[si];' +
    '        presetLower[stg.toLowerCase()]=true;' +
    '        sessHtml+="<button type=\\"button\\" class=\\"chip"+(activeTags[stg.toLowerCase()]?" active":"")+"\\" data-tag=\\""+esc(stg)+"\\">"+esc(stg)+"</button>";' +
    '      }' +
    '      for(var tk in activeTags){' +
    '        if(activeTags.hasOwnProperty(tk)&&!presetLower[tk]){' +
    '          sessHtml+="<button type=\\"button\\" class=\\"chip active\\" data-tag=\\""+esc(activeTags[tk])+"\\">"+esc(activeTags[tk])+"</button>";' +
    '        }' +
    '      }' +
    '      var msgHtml=flashKey===key&&flashText?"<span class=\\"save-msg "+(flashIsErr?"err-msg":"ok-msg")+"\\">"+esc(flashText)+"</span>":"<span class=\\"save-msg\\"></span>";' +
    '      html+="<div class=\\"acc-item"+(isOpen?" open":"")+"\\" data-key=\\""+esc(key)+"\\">" +' +
    '        "<button type=\\"button\\" class=\\"acc-head\\" data-toggle=\\""+esc(key)+"\\">" +' +
    '          "<div class=\\"acc-top\\"><div class=\\"acc-badges\\"><span class=\\"tag "+catCls+"\\">"+esc(a.category)+"</span><span class=\\"tag\\">"+esc(a.fonte)+"</span><span>"+esc(a.dateTimeIt||a.dateTime)+"</span></div>"+fbBadge+"</div>" +' +
    '          "<div class=\\"acc-title-row\\"><span class=\\"acc-title\\">"+esc(a.title||"(senza titolo)")+"</span><span class=\\"acc-metric\\">"+esc(a.metric||"")+"</span></div>" +' +
    '          (a.feedback?"<div class=\\"acc-fb-preview\\">"+esc(a.feedback)+"</div>":"") +' +
    '        "</button>" +' +
    '        "<div class=\\"acc-body\\">" +' +
    '          "<div class=\\"field-grp\\"><label class=\\"field-lbl\\">Titolo</label><input type=\\"text\\" class=\\"txt-in act-title-in\\" value=\\""+esc(a.title||"")+"\\"></div>" +' +
    '          "<div class=\\"field-grp\\"><label class=\\"field-lbl\\">RPE (Fatica percepita 1-10)</label><div class=\\"rpe-grid\\">"+rpeHtml+"</div></div>" +' +
    '          "<div class=\\"field-grp\\"><label class=\\"field-lbl\\">Contesto</label><div class=\\"chip-row\\">"+ctxHtml+"</div></div>" +' +
    '          "<div class=\\"field-grp\\"><label class=\\"field-lbl\\">Tipo seduta</label><div class=\\"chip-row\\">"+sessHtml+"</div></div>" +' +
    '          "<div class=\\"field-grp\\"><label class=\\"field-lbl\\">Nota breve</label><input type=\\"text\\" class=\\"txt-in act-note-in\\" placeholder=\\"Sensazioni, meteo, scarpe...\\" value=\\""+esc(pf.note||"")+"\\"></div>" +' +
    '          "<div class=\\"save-row\\"><button type=\\"button\\" class=\\"btn btn-save act-save-btn\\" data-sheet=\\""+esc(a.sheetName)+"\\" data-id=\\""+esc(a.id)+"\\">Salva modifiche</button>"+msgHtml+"</div>" +' +
    '        "</div>" +' +
    '      "</div>";' +
    '    }' +
    '    container.innerHTML=html;' +
    '    bindRecentHandlers(container);' +
    '  }' +
    '  function bindRecentHandlers(container){' +
    '    var toggles=container.querySelectorAll(".acc-head");' +
    '    for(var i=0;i<toggles.length;i++){' +
    '      toggles[i].addEventListener("click",function(){' +
    '        var k=this.getAttribute("data-toggle");' +
    '        openActKey=(openActKey===k)?"":k;' +
    '        renderRecentActivities();' +
    '      });' +
    '    }' +
    '    var rpes=container.querySelectorAll(".rpe-btn");' +
    '    for(var r=0;r<rpes.length;r++){' +
    '      rpes[r].addEventListener("click",function(){' +
    '        var wasActive=this.classList.contains("active");' +
    '        var peers=this.parentNode.querySelectorAll(".rpe-btn");' +
    '        for(var p=0;p<peers.length;p++){peers[p].classList.remove("active");}' +
    '        if(!wasActive){this.classList.add("active");}' +
    '      });' +
    '    }' +
    '    var chips=container.querySelectorAll(".chip");' +
    '    for(var c=0;c<chips.length;c++){' +
    '      chips[c].addEventListener("click",function(){this.classList.toggle("active");});' +
    '    }' +
    '    var saves=container.querySelectorAll(".act-save-btn");' +
    '    for(var s=0;s<saves.length;s++){' +
    '      saves[s].addEventListener("click",function(){' +
    '        var btn=this;' +
    '        var card=btn.closest(".acc-item");' +
    '        var key=card.getAttribute("data-key");' +
    '        var msgEl=card.querySelector(".save-msg");' +
    '        var titleVal=card.querySelector(".act-title-in").value.trim();' +
    '        var noteVal=card.querySelector(".act-note-in").value.trim();' +
    '        var rpeEl=card.querySelector(".rpe-btn.active");' +
    '        var rpeVal=rpeEl?parseInt(rpeEl.getAttribute("data-rpe"),10):null;' +
    '        var activeChipEls=card.querySelectorAll(".chip.active");' +
    '        var tags=[];' +
    '        for(var k=0;k<activeChipEls.length;k++){tags.push(activeChipEls[k].getAttribute("data-tag"));}' +
    '        btn.disabled=true;btn.innerText="Salvataggio...";' +
    '        if(msgEl){msgEl.className="save-msg";msgEl.innerText="";}' +
    '        google.script.run' +
    '          .withSuccessHandler(function(res){' +
    '            if(!res||!res.ok){' +
    '              btn.disabled=false;btn.innerText="Salva modifiche";' +
    '              if(msgEl){msgEl.className="save-msg err-msg";msgEl.innerText=(res&&res.error)||"Errore salvataggio";}' +
    '              return;' +
    '            }' +
    '            if(Array.isArray(res.recentActivities)){state.recentActivities=res.recentActivities;}' +
    '            openActKey=key;' +
    '            var okTxt=res.aiDocUpdated?"Salvato su Sheet e Doc AI":"Salvato su Sheet";' +
    '            renderRecentActivities(key,okTxt,false);' +
    '          })' +
    '          .withFailureHandler(function(err){' +
    '            btn.disabled=false;btn.innerText="Salva modifiche";' +
    '            if(msgEl){msgEl.className="save-msg err-msg";msgEl.innerText=(err&&err.message)||String(err);}' +
    '          })' +
    '          .saveActivityFeedback({sheetName:btn.getAttribute("data-sheet"),id:btn.getAttribute("data-id"),title:titleVal,rpe:rpeVal,tags:tags,note:noteVal});' +
    '      });' +
    '    }' +
    '  }' +
    '  function updateDiaryStatusCount(total){' +
    '    var el=document.getElementById("diario-count-status");' +
    '    if(!el)return;' +
    '    var n=Number(total)||0;' +
    '    var suffix=el.getAttribute("data-suffix")||"";' +
    '    el.innerText=n+" "+(n===1?"nota":"note")+(suffix?" "+suffix:"");' +
    '  }' +
    '  function renderDiaryCategoryChips(){' +
    '    var row=document.getElementById("diary-cat-chips");' +
    '    if(!row)return;' +
    '    var html="";' +
    '    for(var i=0;i<state.diaryCategories.length;i++){' +
    '      var cat=state.diaryCategories[i];' +
    '      html+="<button type=\\"button\\" class=\\"chip chip-cat"+(selectedDiaryCat===cat?" active":"")+"\\" data-cat=\\""+esc(cat)+"\\">"+esc(cat)+"</button>";' +
    '    }' +
    '    row.innerHTML=html;' +
    '    var btns=row.querySelectorAll(".chip-cat");' +
    '    for(var j=0;j<btns.length;j++){' +
    '      btns[j].addEventListener("click",function(){' +
    '        selectedDiaryCat=this.getAttribute("data-cat");' +
    '        renderDiaryCategoryChips();' +
    '      });' +
    '    }' +
    '  }' +
    '  function renderDiaryList(){' +
    '    var box=document.getElementById("diary-entries-list");' +
    '    if(!box)return;' +
    '    var entries=(state.diary&&state.diary.entries)||[];' +
    '    if(entries.length===0){' +
    '      box.innerHTML="<p class=\\"sub\\">Nessuna nota nel Diario Extra. Usa il modulo per registrare sport alternativi, sonno, stress o fastidi.</p>";' +
    '      return;' +
    '    }' +
    '    var html="";' +
    '    for(var i=0;i<entries.length;i++){' +
    '      var e=entries[i];' +
    '      html+="<div class=\\"diary-row\\">" +' +
    '        "<div class=\\"diary-info\\"><div class=\\"diary-meta\\"><strong>"+esc(e.dateIt||e.date)+"</strong><span class=\\"tag\\">"+esc(e.category)+"</span></div>" +' +
    '        "<div class=\\"diary-note\\">"+esc(e.note)+"</div></div>" +' +
    '        "<button type=\\"button\\" class=\\"btn-del diary-del-btn\\" data-idx=\\""+i+"\\">Elimina</button>" +' +
    '      "</div>";' +
    '    }' +
    '    box.innerHTML=html;' +
    '    var delBtns=box.querySelectorAll(".diary-del-btn");' +
    '    for(var j=0;j<delBtns.length;j++){' +
    '      delBtns[j].addEventListener("click",function(){' +
    '        var btn=this;' +
    '        var idx=parseInt(btn.getAttribute("data-idx"),10);' +
    '        var item=entries[idx];' +
    '        if(!item)return;' +
    '        btn.disabled=true;btn.innerText="...";' +
    '        var msgEl=document.getElementById("diary-save-msg");' +
    '        google.script.run' +
    '          .withSuccessHandler(function(res){' +
    '            if(!res||!res.ok){' +
    '              btn.disabled=false;btn.innerText="Elimina";' +
    '              if(msgEl){msgEl.className="save-msg err-msg";msgEl.innerText=(res&&res.error)||"Errore eliminazione";}' +
    '              return;' +
    '            }' +
    '            state.diary.entries=res.entries||[];' +
    '            state.diary.totalCount=res.totalCount||0;' +
    '            updateDiaryStatusCount(state.diary.totalCount);' +
    '            renderDiaryList();' +
    '            if(msgEl){msgEl.className="save-msg ok-msg";msgEl.innerText=res.aiDocUpdated?"Nota eliminata · Doc AI aggiornato":"Nota eliminata";}' +
    '          })' +
    '          .withFailureHandler(function(err){' +
    '            btn.disabled=false;btn.innerText="Elimina";' +
    '            if(msgEl){msgEl.className="save-msg err-msg";msgEl.innerText=(err&&err.message)||String(err);}' +
    '          })' +
    '          .deleteDiaryEntry({rowNumber:item.rowNumber,date:item.date,category:item.category,note:item.note});' +
    '      });' +
    '    }' +
    '  }' +
    '  var diaryForm=document.getElementById("diary-add-form");' +
    '  if(diaryForm){' +
    '    diaryForm.addEventListener("submit",function(ev){' +
    '      ev.preventDefault();' +
    '      var dateVal=document.getElementById("diary-date").value;' +
    '      var noteEl=document.getElementById("diary-note");' +
    '      var noteVal=noteEl.value.trim();' +
    '      var btn=document.getElementById("diary-save-btn");' +
    '      var msgEl=document.getElementById("diary-save-msg");' +
    '      if(!noteVal){msgEl.className="save-msg err-msg";msgEl.innerText="Inserisci una nota breve.";return;}' +
    '      btn.disabled=true;btn.innerText="Salvataggio...";' +
    '      msgEl.className="save-msg";msgEl.innerText="";' +
    '      google.script.run' +
    '        .withSuccessHandler(function(res){' +
    '          btn.disabled=false;btn.innerText="Salva nel Diario";' +
    '          if(!res||!res.ok){msgEl.className="save-msg err-msg";msgEl.innerText=(res&&res.error)||"Errore salvataggio";return;}' +
    '          noteEl.value="";' +
    '          state.diary.entries=res.entries||[];' +
    '          state.diary.totalCount=res.totalCount||0;' +
    '          updateDiaryStatusCount(state.diary.totalCount);' +
    '          renderDiaryList();' +
    '          msgEl.className="save-msg ok-msg";' +
    '          msgEl.innerText=res.aiDocUpdated?"Salvato nel Diario · Doc AI aggiornato":"Salvato nel Diario";' +
    '        })' +
    '        .withFailureHandler(function(err){' +
    '          btn.disabled=false;btn.innerText="Salva nel Diario";' +
    '          msgEl.className="save-msg err-msg";msgEl.innerText=(err&&err.message)||String(err);' +
    '        })' +
    '        .addDiaryEntry({date:dateVal,category:selectedDiaryCat,note:noteVal});' +
    '    });' +
    '  }' +
    '  renderRecentActivities();' +
    '  renderDiaryCategoryChips();' +
    '  renderDiaryList();' +
    '})();' +
    '</script>'
  );
}

/**
 * Dashboard responsive a 3 schede (`Panoramica`, `Ultime 5`, `Diario Extra`).
 * Sola lettura su `doGet`: nessun sync automatico al caricamento pagina.
 *
 * @param {Object} payload Output di buildDashboardPayload_()
 * @param {string=} infoNotice
 * @return {string}
 */
function renderDashboardHtml_(payload, infoNotice) {
  const st = payload.setup;
  const c = payload.counts;
  const links = payload.links || {};
  const cd = payload.countdown !== undefined ? payload.countdown : computeRaceCountdown_();
  const postUrl = payload.webAppUrl || getCanonicalWebAppUrl_();
  const diary = payload.diary || { entries: [], totalCount: c.diarioExtra || 0, todayIso: formatLocalDate(new Date()) };
  const recentActivities = Array.isArray(payload.recentActivities) ? payload.recentActivities : [];

  const soccerEnabled =
    payload.modes && payload.modes.soccerEnabled !== undefined
      ? Boolean(payload.modes.soccerEnabled)
      : st && st.soccerEnabled !== undefined
        ? Boolean(st.soccerEnabled)
        : isSoccerEnabled_();
  const footbarEnabled =
    payload.modes && payload.modes.footbarEnabled !== undefined
      ? Boolean(payload.modes.footbarEnabled)
      : st && st.footbarEnabled !== undefined
        ? Boolean(st.footbarEnabled)
        : isFootbarEnabled_();
  const modeOpts = { soccerEnabled: soccerEnabled, footbarEnabled: footbarEnabled };

  const updatedIt = formatItalianDateTime_(payload.lastSyncAt);
  const startDateIt = formatItalianDate_(payload.historyStartDate || st.syncStartDate);
  const indoorLabel = payload.indoorSoccerLabel || getIndoorSoccerLabel();

  const actionsHtml = footbarEnabled
    ? buildPostActionForm_(
        postUrl,
        'sync',
        'all',
        'Avvia Sync (Garmin + Footbar)',
        'Sincronizzazione in corso...',
        'btn-primary'
      ) +
      buildPostActionForm_(
        postUrl,
        'sync',
        'garmin',
        'Solo Garmin',
        'Sincronizzazione Garmin in corso...',
        'btn-garmin'
      ) +
      buildPostActionForm_(
        postUrl,
        'sync',
        'footbar',
        'Solo Footbar',
        'Sincronizzazione Footbar in corso...',
        'btn-footbar'
      ) +
      buildPostActionForm_(
        postUrl,
        'rebuild',
        '',
        'Rigenera Riepilogo & Doc AI',
        'Rigenerazione in corso...',
        'btn-rebuild'
      )
    : buildPostActionForm_(
        postUrl,
        'sync',
        'garmin',
        'Avvia Sync Garmin',
        'Sincronizzazione Garmin in corso...',
        'btn-primary'
      ) +
      buildPostActionForm_(
        postUrl,
        'rebuild',
        '',
        'Rigenera Riepilogo & Doc AI',
        'Rigenerazione in corso...',
        'btn-rebuild'
      );

  const archiveKpisHtml = soccerEnabled
    ? '<div class="grid">' +
      '<div class="kpi"><div class="v">' +
      c.corsa +
      '</div><div class="l">Corsa</div></div>' +
      '<div class="kpi"><div class="v">' +
      c.calcio +
      '</div><div class="l">Calcio</div></div>' +
      '<div class="kpi"><div class="v">' +
      c.parzialiCorsa +
      '</div><div class="l">Parziali</div></div>' +
      '</div>'
    : '<div class="grid-2">' +
      '<div class="kpi"><div class="v">' +
      c.corsa +
      '</div><div class="l">Corsa</div></div>' +
      '<div class="kpi"><div class="v">' +
      c.parzialiCorsa +
      '</div><div class="l">Parziali</div></div>' +
      '</div>';

  const footbarStatusRowHtml = footbarEnabled
    ? '<tr><td>Footbar API v2</td><td>' +
      (st.footbar.authorized
        ? '<span class="pill-ok">Autorizzato</span>'
        : st.footbar.clientConfigured
          ? '<span class="pill-miss">Da autorizzare (OAuth)</span>'
          : '<span class="pill-miss">Client mancante</span>') +
      '</td></tr>'
    : '';

  const countdownHtml =
    cd && cd.name && cd.targetDate
      ? '<div class="countdown-box">' +
        '<div class="countdown-label">' +
        escapeHtml_(cd.label || cd.name) +
        '</div>' +
        '<div class="countdown-val">' +
        escapeHtml_(cd.valueText || cd.text || '') +
        '</div>' +
        '</div>'
      : '';

  const noticeHtml = infoNotice
    ? '<div class="alert alert-info">' + escapeHtml_(infoNotice) + '</div>'
    : '';
  const noUrlWarning = !postUrl
    ? '<div class="alert alert-err">WEBAPP_URL non configurato nelle Script Properties: impostalo per abilitare i pulsanti POST.</div>'
    : '';

  const sheetLinkHtml = links.sheetUrl
    ? '<a class="link-btn" href="' + escapeHtml_(links.sheetUrl) + '" target="_blank">Registro Sheet</a>'
    : '<span class="link-btn disabled">Registro Sheet</span>';

  const docLinkHtml = links.aiDocUrl
    ? '<a class="link-btn" href="' + escapeHtml_(links.aiDocUrl) + '" target="_blank">Doc AI</a>'
    : '<span class="link-btn disabled">Doc AI (n/d)</span>';

  const initState = {
    recentActivities: recentActivities,
    diary: diary,
    contextTags: FEEDBACK_CONTEXT_TAGS,
    sessionTags: FEEDBACK_SESSION_TAGS,
    diaryCategories: DIARIO_EXTRA_CATEGORIES
  };

  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    baseStyles_() +
    '</head><body><div class="wrap">' +
    // HERO HEADER + TAB BAR INTEGRATA (>= 1024px) + COUNTDOWN GARA OPZIONALE
    '<div class="card hero-card">' +
    '<div class="hero-left">' +
    '<div class="badge info">SOLO IO &middot; SOLA LETTURA</div>' +
    '<h1>Registro Allenamenti</h1>' +
    '<div class="hero-meta">' +
    '<span>Aggiornato: <strong>' +
    escapeHtml_(updatedIt) +
    '</strong></span>' +
    '<span>Storico dal ' +
    escapeHtml_(startDateIt) +
    '</span>' +
    '</div>' +
    noticeHtml +
    noUrlWarning +
    '</div>' +
    '<nav class="tabs-bar" role="tablist" aria-label="Sezioni dashboard">' +
    '<button type="button" class="tab-btn active" role="tab" aria-selected="true" data-tab="panoramica">Panoramica</button>' +
    '<button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="ultime5">Ultime 5</button>' +
    '<button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="diario">Diario Extra</button>' +
    '</nav>' +
    countdownHtml +
    '</div>' +
    // SCHEDA 1: PANORAMICA (default)
    '<section id="tab-panoramica" class="tab-panel active" role="tabpanel">' +
    '<div class="dashboard-grid">' +
    renderCurrentWeekCardHtml_(payload.week, indoorLabel, modeOpts) +
    '<div class="card card-actions"><h2>Avvia azione manuale</h2><div class="actions">' +
    actionsHtml +
    '</div></div>' +
    '<div class="card card-archive"><h2>Archivio &amp; Link rapidi</h2>' +
    archiveKpisHtml +
    '<div class="links-row">' +
    sheetLinkHtml +
    docLinkHtml +
    '</div></div>' +
    '<div class="card card-status"><h2>Stato connessioni</h2><table>' +
    '<tr><th>Servizio</th><th>Stato</th></tr>' +
    '<tr><td>Garmin Personal API</td><td>' +
    (st.garmin.apiKeyConfigured
      ? '<span class="pill-ok">Pronto (API Key OK)</span>'
      : '<span class="pill-miss">API Key mancante</span>') +
    '</td></tr>' +
    footbarStatusRowHtml +
    '<tr><td>Doc AI &amp; Diario</td><td>' +
    (st.aiDocConfigured
      ? '<span class="pill-ok">Collegato</span> (<span id="diario-count-status" data-suffix="diario">' +
        c.diarioExtra +
        (c.diarioExtra === 1 ? ' nota diario' : ' note diario') +
        '</span>)'
      : 'Verra creato al primo sync (<span id="diario-count-status" data-suffix="">' +
        c.diarioExtra +
        (c.diarioExtra === 1 ? ' nota' : ' note') +
        '</span>)') +
    '</td></tr>' +
    '</table></div>' +
    '</div>' +
    '</section>' +
    // SCHEDA 2: ULTIME 5 (modifica titolo + feedback rapido inline)
    '<section id="tab-ultime5" class="tab-panel" role="tabpanel">' +
    '<div class="card" style="margin-bottom:0;">' +
    '<h2><span>Ultime 5 attivita</span><span class="week-vs">Tocca una riga per titolo &amp; feedback</span></h2>' +
    '<div id="recent-activities-list" class="acc-list"></div>' +
    '</div>' +
    '</section>' +
    // SCHEDA 3: DIARIO EXTRA (inserimento + ultime 10 note con Elimina)
    '<section id="tab-diario" class="tab-panel" role="tabpanel">' +
    '<div class="diary-grid">' +
    '<div class="card">' +
    '<h2>Nuova nota Diario Extra</h2>' +
    '<form id="diary-add-form">' +
    '<div class="field-grp"><label class="field-lbl" for="diary-date">Data</label>' +
    '<input type="date" id="diary-date" class="txt-in" value="' +
    escapeHtml_(diary.todayIso || formatLocalDate(new Date())) +
    '" required></div>' +
    '<div class="field-grp"><label class="field-lbl">Categoria</label>' +
    '<div id="diary-cat-chips" class="chip-row"></div></div>' +
    '<div class="field-grp"><label class="field-lbl" for="diary-note">Nota</label>' +
    '<input type="text" id="diary-note" class="txt-in" placeholder="Es. Bici 45 min, sonno 6h, stretching..." required></div>' +
    '<div class="save-row"><button type="submit" id="diary-save-btn" class="btn btn-save">Salva nel Diario</button>' +
    '<span id="diary-save-msg" class="save-msg"></span></div>' +
    '</form>' +
    '</div>' +
    '<div class="card">' +
    '<h2><span>Storico recente</span><span class="week-vs">Ultime 10 note</span></h2>' +
    '<div id="diary-entries-list" class="diary-list"></div>' +
    '</div>' +
    '</div>' +
    '</section>' +
    // FOOTER SPIE DI MANUTENZIONE (tutta larghezza)
    renderMaintenanceFooterHtml_(payload.maintenance, modeOpts) +
    '</div>' +
    actionFormScript_() +
    dashboardInteractiveScript_(initState) +
    '</body></html>'
  );
}

/**
 * Renderizza la card mobile con lo stato di aggiornamento di File_CSV, `Riepilogo` e `Storico_Allenamenti_AI`.
 * @param {Object=} outputs
 * @return {string}
 */
function renderOutputsCardHtml_(outputs) {
  const o = outputs || {};
  const riepLabel = o.riepilogoUpdated
    ? 'Aggiornato (' + (o.riepilogoRows || 0) + ' righe)'
    : 'Nessuna modifica necessaria';

  let docLabel = 'Nessuna modifica necessaria';
  if (o.aiDocUpdated) {
    const verb = o.aiDocCreated ? 'Creato' : 'Aggiornato';
    docLabel = o.aiDocUrl
      ? '<a href="' +
        escapeHtml_(o.aiDocUrl) +
        '" target="_blank" style="color:#60a5fa;text-decoration:underline;">' +
        verb +
        ' (apri Doc)</a>'
      : verb;
  } else if (o.aiDocError) {
    docLabel = '<span style="color:#fca5a5;">Avviso: ' + escapeHtml_(o.aiDocError) + '</span>';
  }

  const repairedRow =
    o.csvLinksRepaired > 0
      ? '<tr><td>Link File_CSV riparati</td><td><span class="pill-ok">' +
        o.csvLinksRepaired +
        ' ricollegati</span></td></tr>'
      : '';

  return (
    '<div class="card"><h2>Output per Gemini &amp; Drive</h2>' +
    '<table>' +
    '<tr><th>Risorsa</th><th>Stato</th></tr>' +
    repairedRow +
    '<tr><td>Ordinamento schede</td><td>' +
    (o.sorted ? 'Aggiornato (piu recenti in cima)' : 'Invariato') +
    '</td></tr>' +
    '<tr><td>Scheda Riepilogo</td><td>' +
    escapeHtml_(riepLabel) +
    '</td></tr>' +
    '<tr><td>Doc Storico_Allenamenti_AI</td><td>' +
    docLabel +
    '</td></tr>' +
    '</table></div>'
  );
}

function renderSyncResultHtml_(s, source) {
  if (s.locked) {
    return (
      '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      baseStyles_() +
      '</head><body><div class="wrap-narrow"><div class="card">' +
      '<div class="badge warn">OCCUPATO</div>' +
      '<h1>Sync gia in corso</h1>' +
      '<p class="sub" style="color:#cbd5e1;">' +
      escapeHtml_(s.message) +
      '</p>' +
      buildBackToDashboardLink_() +
      '</div></div></body></html>'
    );
  }

  let badgeClass = 'ok';
  let badgeText = 'SYNC COMPLETATO';
  if (!s.ok) {
    badgeClass = 'err';
    badgeText = 'COMPLETATO CON ERRORI';
  } else if (s.garmin.rateLimited || s.footbar.rateLimited) {
    badgeClass = 'warn';
    badgeText = 'RATE LIMIT RAGGIUNTO';
  } else if (s.hasMore) {
    badgeClass = 'warn';
    badgeText = 'BLOCCO COMPLETATO (ALTRE ATTIVITA IN CODA)';
  }

  const totalRemaining = (s.garmin.remaining || 0) + (s.footbar.remaining || 0);
  const totalImported =
    (s.garmin.importedRuns || 0) +
    (s.garmin.importedSoccer || 0) +
    (s.footbar.imported || 0);

  let itemsHtml = '';
  if (s.importedItems && s.importedItems.length > 0) {
    itemsHtml = s.importedItems
      .map(function (it) {
        return (
          '<div class="item">' +
          '<div class="item-title"><span class="tag">' +
          escapeHtml_(it.category) +
          '</span><span class="tag">' +
          escapeHtml_(it.fonte) +
          '</span>' +
          escapeHtml_(it.title) +
          '</div>' +
          '<div class="item-meta">' +
          escapeHtml_(it.dateTime) +
          (it.metric ? ' &middot; ' + escapeHtml_(it.metric) : '') +
          '</div></div>'
        );
      })
      .join('');
  } else {
    itemsHtml = '<p class="sub">Nessuna nuova attivita da importare. Tutto e gia aggiornato.</p>';
  }

  let alertsHtml = '';
  (s.warnings || []).forEach(function (w) {
    alertsHtml += '<div class="alert">' + escapeHtml_(w) + '</div>';
  });
  (s.errors || []).forEach(function (e) {
    alertsHtml += '<div class="alert alert-err">' + escapeHtml_(e) + '</div>';
  });

  const postUrl = getCanonicalWebAppUrl_();
  const nextBlockHtml = s.hasMore
    ? '<div style="margin-top:12px;">' +
      buildPostActionForm_(
        postUrl,
        'sync',
        source || s.source || 'all',
        'Importa blocco successivo (' + totalRemaining + ' rimanenti)',
        'Sincronizzazione blocco successivo...',
        'btn-primary'
      ) +
      '</div>'
    : '';

  // Feedback lampo post-sync sull'ultima attivita importata (se >= 1 importata)
  let quickFeedbackCardHtml = '';
  let quickFeedbackScript = '';
  if (s.importedItems && s.importedItems.length > 0) {
    const sortedImported = s.importedItems.slice().sort(function (a, b) {
      const da = String(a.dateTime || '');
      const db = String(b.dateTime || '');
      return da > db ? -1 : da < db ? 1 : 0;
    });
    const latest = sortedImported[0];
    const targetSheetName =
      latest.category === 'Corsa' ? APP_CONFIG.SHEETS.CORSA : APP_CONFIG.SHEETS.CALCIO;

    let rpeButtons = '';
    for (let r = 1; r <= 10; r++) {
      rpeButtons += '<button type="button" class="rpe-btn" data-rpe="' + r + '">' + r + '</button>';
    }
    const ctxChips = FEEDBACK_CONTEXT_TAGS.map(function (t) {
      return '<button type="button" class="chip" data-tag="' + escapeHtml_(t) + '">' + escapeHtml_(t) + '</button>';
    }).join('');
    const sessChips = FEEDBACK_SESSION_TAGS.map(function (t) {
      return '<button type="button" class="chip" data-tag="' + escapeHtml_(t) + '">' + escapeHtml_(t) + '</button>';
    }).join('');

    quickFeedbackCardHtml =
      '<div class="card" id="post-sync-fb-card">' +
      '<h2><span>Aggiungi feedback rapido all\'ultima attivita importata</span></h2>' +
      '<p class="sub" style="margin-bottom:10px;"><span class="tag ' +
      (latest.category === 'Corsa' ? 'tag-run' : 'tag-soccer') +
      '">' +
      escapeHtml_(latest.category) +
      '</span><span class="tag">' +
      escapeHtml_(latest.fonte) +
      '</span>' +
      escapeHtml_(formatItalianDateTime_(latest.dateTime)) +
      (latest.metric ? ' &middot; ' + escapeHtml_(latest.metric) : '') +
      '</p>' +
      '<div class="field-grp"><label class="field-lbl" for="ps-title">Titolo</label>' +
      '<input type="text" id="ps-title" class="txt-in" value="' +
      escapeHtml_(latest.title || '') +
      '"></div>' +
      '<div class="field-grp"><label class="field-lbl">RPE (Fatica percepita 1-10)</label>' +
      '<div class="rpe-grid">' +
      rpeButtons +
      '</div></div>' +
      '<div class="field-grp"><label class="field-lbl">Contesto</label>' +
      '<div class="chip-row">' +
      ctxChips +
      '</div></div>' +
      '<div class="field-grp"><label class="field-lbl">Tipo seduta</label>' +
      '<div class="chip-row">' +
      sessChips +
      '</div></div>' +
      '<div class="field-grp"><label class="field-lbl" for="ps-note">Nota breve</label>' +
      '<input type="text" id="ps-note" class="txt-in" placeholder="Sensazioni, meteo, scarpe..."></div>' +
      '<div class="save-row"><button type="button" id="ps-save-btn" class="btn btn-save">Salva feedback</button>' +
      '<span id="ps-save-msg" class="save-msg"></span></div>' +
      '</div>';

    quickFeedbackScript =
      '<script>' +
      '(function(){' +
      '  var target=' +
      safeJsonForScript_({ sheetName: targetSheetName, id: String(latest.id || '') }) +
      ';' +
      '  var box=document.getElementById("post-sync-fb-card");' +
      '  if(!box)return;' +
      '  var rpes=box.querySelectorAll(".rpe-btn");' +
      '  for(var i=0;i<rpes.length;i++){' +
      '    rpes[i].addEventListener("click",function(){' +
      '      var was=this.classList.contains("active");' +
      '      for(var j=0;j<rpes.length;j++){rpes[j].classList.remove("active");}' +
      '      if(!was){this.classList.add("active");}' +
      '    });' +
      '  }' +
      '  var chips=box.querySelectorAll(".chip");' +
      '  for(var c=0;c<chips.length;c++){' +
      '    chips[c].addEventListener("click",function(){this.classList.toggle("active");});' +
      '  }' +
      '  var saveBtn=document.getElementById("ps-save-btn");' +
      '  var msgEl=document.getElementById("ps-save-msg");' +
      '  saveBtn.addEventListener("click",function(){' +
      '    var titleVal=document.getElementById("ps-title").value.trim();' +
      '    var noteVal=document.getElementById("ps-note").value.trim();' +
      '    var activeRpe=box.querySelector(".rpe-btn.active");' +
      '    var rpeVal=activeRpe?parseInt(activeRpe.getAttribute("data-rpe"),10):null;' +
      '    var activeChips=box.querySelectorAll(".chip.active");' +
      '    var tags=[];' +
      '    for(var k=0;k<activeChips.length;k++){tags.push(activeChips[k].getAttribute("data-tag"));}' +
      '    saveBtn.disabled=true;saveBtn.innerText="Salvataggio...";' +
      '    msgEl.className="save-msg";msgEl.innerText="";' +
      '    google.script.run' +
      '      .withSuccessHandler(function(res){' +
      '        saveBtn.disabled=false;saveBtn.innerText="Salva feedback";' +
      '        if(!res||!res.ok){msgEl.className="save-msg err-msg";msgEl.innerText=(res&&res.error)||"Errore salvataggio";return;}' +
      '        msgEl.className="save-msg ok-msg";' +
      '        msgEl.innerText=res.aiDocUpdated?"Salvato su Sheet e Doc AI":"Salvato su Sheet";' +
      '      })' +
      '      .withFailureHandler(function(err){' +
      '        saveBtn.disabled=false;saveBtn.innerText="Salva feedback";' +
      '        msgEl.className="save-msg err-msg";msgEl.innerText=(err&&err.message)||String(err);' +
      '      })' +
      '      .saveActivityFeedback({sheetName:target.sheetName,id:target.id,title:titleVal,rpe:rpeVal,tags:tags,note:noteVal});' +
      '  });' +
      '})();' +
      '</script>';
  }

  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    baseStyles_() +
    '</head><body><div class="wrap-narrow">' +
    '<div class="card">' +
    '<div class="badge ' +
    badgeClass +
    '">' +
    badgeText +
    '</div>' +
    '<h1>Sync Allenamenti (' +
    totalImported +
    ' nuove)</h1>' +
    '<p class="sub">Fonte: ' +
    escapeHtml_(source || s.source || 'all') +
    ' &middot; Dal ' +
    escapeHtml_(s.syncStartDate) +
    ' &middot; ' +
    escapeHtml_(s.finishedAt) +
    ' &middot; ' +
    escapeHtml_(s.durationSec) +
    's</p>' +
    alertsHtml +
    nextBlockHtml +
    buildBackToDashboardLink_() +
    '</div>' +
    quickFeedbackCardHtml +
    '<div class="card"><h2>Riepilogo</h2><div class="grid-2">' +
    '<div class="kpi"><div class="v">' +
    s.garmin.importedRuns +
    '</div><div class="l">Corse Garmin (' +
    s.garmin.importedSplits +
    ' parziali)</div></div>' +
    (s.footbarEnabled !== false
      ? '<div class="kpi"><div class="v">' +
        s.footbar.imported +
        '</div><div class="l">Calcio Footbar (' +
        s.footbar.detailApiCalls +
        ' detail API)</div></div>'
      : '') +
    (s.soccerEnabled !== false
      ? '<div class="kpi"><div class="v">' +
        s.garmin.importedSoccer +
        '</div><div class="l">Calcio Garmin</div></div>'
      : '') +
    '<div class="kpi"><div class="v">' +
    s.garmin.csvExported +
    '</div><div class="l">File CSV su Drive</div></div>' +
    '<div class="kpi"><div class="v">' +
    (s.garmin.skippedAlreadyImported + s.footbar.skippedAlreadyImported) +
    '</div><div class="l">Gia presenti (saltate)</div></div>' +
    '<div class="kpi"><div class="v">' +
    totalRemaining +
    '</div><div class="l">In coda (prossimo blocco)</div></div>' +
    '</div></div>' +
    renderOutputsCardHtml_(s.outputs) +
    '<div class="card"><h2>Attivita importate</h2>' +
    itemsHtml +
    '</div>' +
    '</div>' +
    actionFormScript_() +
    quickFeedbackScript +
    '</body></html>'
  );
}

function renderRebuildResultHtml_(res) {
  if (res.locked) {
    return (
      '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      baseStyles_() +
      '</head><body><div class="wrap-narrow"><div class="card">' +
      '<div class="badge warn">OCCUPATO</div>' +
      '<h1>Operazione gia in corso</h1>' +
      '<p class="sub" style="color:#cbd5e1;">' +
      escapeHtml_(res.message) +
      '</p>' +
      buildBackToDashboardLink_() +
      '</div></div></body></html>'
    );
  }

  let alertsHtml = '';
  (res.warnings || []).forEach(function (w) {
    alertsHtml += '<div class="alert">' + escapeHtml_(w) + '</div>';
  });

  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    baseStyles_() +
    '</head><body><div class="wrap-narrow">' +
    '<div class="card">' +
    '<div class="badge ' +
    (res.ok ? 'ok' : 'warn') +
    '">' +
    (res.ok ? 'RIGENERAZIONE COMPLETATA' : 'COMPLETATA CON AVVISI') +
    '</div>' +
    '<h1>Riepilogo &amp; Doc AI aggiornati</h1>' +
    '<p class="sub">' +
    escapeHtml_(res.finishedAt) +
    ' &middot; ' +
    escapeHtml_(res.durationSec) +
    's &middot; 0 chiamate Garmin/Footbar</p>' +
    alertsHtml +
    buildBackToDashboardLink_() +
    '</div>' +
    renderOutputsCardHtml_(res.outputs) +
    '</div></body></html>'
  );
}

function renderGarminDebugHtml_(report) {
  const mappedRows = Object.keys(report.mappedColumns || {})
    .map(function (col) {
      return (
        '<tr><td>' +
        escapeHtml_(col) +
        '</td><td>' +
        escapeHtml_(report.mappedColumns[col]) +
        '</td></tr>'
      );
    })
    .join('');

  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    baseStyles_() +
    '</head><body><div class="wrap-narrow">' +
    '<div class="card"><div class="badge ok">DEBUG GARMIN</div>' +
    '<h1>Attivita #' +
    escapeHtml_(report.activityId) +
    '</h1>' +
    '<p class="sub">Classificazione: <strong>' +
    escapeHtml_(report.classification.category) +
    '</strong> (' +
    escapeHtml_(report.classification.reason) +
    ') &middot; Scheda: ' +
    escapeHtml_(report.mappedTargetSheet) +
    '</p>' +
    buildBackToDashboardLink_() +
    '</div>' +
    '<div class="card"><h2>Stato endpoint &amp; parsing .FIT</h2><pre>' +
    escapeHtml_(
      JSON.stringify(
        {
          endpointStatuses: report.endpointStatuses,
          fitSummary: report.fitSummary,
          splitsExtractedCount: report.splitsExtractedCount,
          hrZones: report.hrZones
        },
        null,
        2
      )
    ) +
    '</pre></div>' +
    '<div class="card"><h2>Anteprima primi 3 lap FIT</h2><pre>' +
    escapeHtml_(JSON.stringify(report.fitFirst3Laps || [], null, 2)) +
    '</pre></div>' +
    '<div class="card"><h2>Mappatura scheda ' +
    escapeHtml_(report.mappedTargetSheet) +
    '</h2><table><tr><th>Colonna</th><th>Valore</th></tr>' +
    mappedRows +
    '</table></div>' +
    '<div class="card"><h2>JSON grezzo /activity-service/activity/{id}</h2><pre>' +
    escapeHtml_(JSON.stringify(report.rawDetail || {}, null, 2)) +
    '</pre></div></div></body></html>'
  );
}

function renderFootbarDebugHtml_(report) {
  const mappedRows = Object.keys(report.mappedColumns || {})
    .map(function (col) {
      return (
        '<tr><td>' +
        escapeHtml_(col) +
        '</td><td>' +
        escapeHtml_(report.mappedColumns[col]) +
        '</td></tr>'
      );
    })
    .join('');

  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    baseStyles_() +
    '</head><body><div class="wrap-narrow">' +
    '<div class="card"><div class="badge ok">DEBUG FOOTBAR</div>' +
    '<h1>Sessione #' +
    escapeHtml_(report.sessionId) +
    '</h1>' +
    '<p class="sub">Chiavi top-level (' +
    (report.rawTopLevelKeys || []).length +
    '): ' +
    escapeHtml_((report.rawTopLevelKeys || []).join(', ')) +
    '</p>' +
    buildBackToDashboardLink_() +
    '</div>' +
    '<div class="card"><h2>Mappatura scheda Calcio</h2><table><tr><th>Colonna</th><th>Valore</th></tr>' +
    mappedRows +
    '</table></div>' +
    '<div class="card"><h2>Campi sorgente rilevati dal parser</h2><pre>' +
    escapeHtml_(JSON.stringify(report.matchedFields || {}, null, 2)) +
    '</pre></div>' +
    '<div class="card"><h2>JSON grezzo Footbar</h2><pre>' +
    escapeHtml_(JSON.stringify(report.rawDetail || {}, null, 2)) +
    '</pre></div></div></body></html>'
  );
}
