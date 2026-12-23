/**
 * Config.gs
 * Gestione centralizzata di costanti, Script Properties, utilita crittografiche (state/PKCE/token)
 * e inizializzazione guidata. Nessun secret hardcoded e nessuna proprieta vuota scritta in Script Properties.
 */

const APP_CONFIG = {
  DEFAULT_TIMEZONE: 'Europe/Rome',
  DEFAULT_GARMIN_BATCH_LIMIT: 15,
  DEFAULT_FOOTBAR_BATCH_LIMIT: 15,
  DEFAULT_CSV_SAMPLE_SECONDS: 5,
  DEFAULT_FC_MAX_THRESHOLD: 195,
  DEFAULT_GARMIN_SOCCER_KEYWORDS: 'calcio,calcetto,calciotto,partita,allenamento,soccer,football,futsal',
  DEFAULT_INDOOR_SOCCER_KEYWORDS: '5-a-side,indoor,futsal',
  DEFAULT_INDOOR_SOCCER_LABEL: 'Indoor',
  DEFAULT_FOOTBAR_SCOPE: 'read',
  DEFAULT_FOOTBAR_USE_PKCE: false,
  DEFAULT_ENABLE_SOCCER: true,
  DEFAULT_ENABLE_FOOTBAR: true,

  MAX_EXECUTION_MS: 270000, // 4.5 minuti (margine sicuro rispetto al limite GAS di 6 min)
  OAUTH_STATE_TTL_MS: 15 * 60 * 1000, // 15 minuti
  TOKEN_REFRESH_MARGIN_SEC: 300, // rinnova 5 minuti prima della scadenza
  GARMIN_CACHE_KEY_TOKEN: 'GARMIN_PERSONAL_BEARER_TOKEN_V1',
  GARMIN_CACHE_MAX_TTL_SEC: 21000, // ~5h50m (CacheService max = 21600s)

  DRIVE_ROOT_FOLDER_NAME: 'Allenamenti',
  DRIVE_CSV_SUBFOLDER_NAME: 'CSV',
  AI_DOC_NAME: 'Storico_Allenamenti_AI',
  DEFAULT_AI_DOC_MAX_SPLIT_RUNS: 25,
  DIARIO_EXTRA_DOC_DAYS: 60,

  // Obiettivo gara opzionale (configurabile via Script Properties) & manutenzione spie
  DEFAULT_TARGET_RACE_NAME: '',
  DEFAULT_TARGET_RACE_DATE: '',
  FOOTBAR_WEEKLY_LIMIT: 100,
  GARMIN_KEY_VALIDITY_DAYS: 365,

  SHEETS: {
    RIEPILOGO: 'Riepilogo',
    CORSA: 'Corsa',
    PARZIALI_CORSA: 'Parziali_Corsa',
    CALCIO: 'Calcio',
    DIARIO_EXTRA: 'Diario_Extra',
    DEBUG_GARMIN: 'Debug_Garmin_JSON',
    DEBUG_FOOTBAR: 'Debug_Footbar_JSON'
  },

  HEADERS: {
    RIEPILOGO: [
      'Periodo',
      'Corse_N',
      'Corsa_km',
      'Corsa_Tempo_min',
      'Corsa_Passo_Medio',
      'Corsa_FC_Media',
      'Calcio_Garmin_N',
      'Calcio_Footbar_N',
      'Footbar_Dist_km',
      'Footbar_HSR_Plus_m',
      'Footbar_Sprint_Tot',
      'Footbar_Vmax_kmh'
    ],
    CORSA: [
      'ID_Attivita',
      'Data_Ora',
      'Titolo',
      'Tipo',
      'Fonte',
      'Distanza_km',
      'Tempo_Movimento_sec',
      'Tempo_Totale_sec',
      'Passo_Medio',
      'Dislivello_m',
      'FC_Media',
      'FC_Max',
      'Cadenza_Media',
      'Note',
      'File_CSV',
      'Feedback_Utente',
      'Note_AI'
    ],
    PARZIALI_CORSA: [
      'ID_Attivita',
      'Data',
      'Tipo_Parziale',
      'Indice',
      'Distanza_m',
      'Tempo_Movimento_sec',
      'Tempo_Totale_sec',
      'Passo',
      'FC_Media',
      'FC_Max',
      'Dislivello_m'
    ],
    CALCIO: [
      'ID_Attivita',
      'Data_Ora',
      'Titolo',
      'Fonte',
      'Durata_min',
      'Distanza_m',
      'Tempo_Attivo_pct',
      'Camminata_m',
      'Camminata_pct',
      'Corsa_m',
      'Corsa_pct',
      'Alta_Intensita_m',
      'Alta_Intensita_pct',
      'Sprint_m',
      'Sprint_pct',
      'HSR_Plus_m',
      'Numero_Sprint',
      'Velocita_Max_kmh',
      'FC_Media',
      'FC_Max',
      'Note',
      'File_CSV',
      'Feedback_Utente',
      'Note_AI'
    ],
    DIARIO_EXTRA: ['Data', 'Categoria', 'Nota']
  },

  GARMIN: {
    API_BASE: 'https://personal.connectapi.garmin.com',
    TOKEN_PATH: '/personalapitoken-service/personal-api/personal-api-key/token',
    ACTIVITY_LIST_PATH: '/activitylist-service/activities/search/activities',
    ACTIVITY_DETAIL_PREFIX: '/activity-service/activity/',
    DOWNLOAD_ACTIVITY_PREFIX: '/download-service/files/activity/'
  },

  FOOTBAR: {
    API_BASE: 'https://api.footbar.com',
    CONSENT_URL: 'https://link.footbar.com/service-consent/',
    OAUTH_AUTHORIZE_URL: 'https://api.footbar.com/oauth/authorize/',
    TOKEN_URL: 'https://api.footbar.com/oauth/token/',
    SESSION_LIST_PATH: '/v2/session/list/',
    SESSION_DETAIL_PATH: '/v2/session/detail/'
  }
};

const PROP_KEYS = {
  // Google Sheet, Drive & AI Doc Mirror
  SPREADSHEET_ID: 'SPREADSHEET_ID',
  DRIVE_CSV_FOLDER_ID: 'DRIVE_CSV_FOLDER_ID',
  AI_DOC_ID: 'AI_DOC_ID',
  AI_DOC_MAX_SPLIT_RUNS: 'AI_DOC_MAX_SPLIT_RUNS',

  // Web App & Sync settings
  WEBAPP_TOKEN: 'WEBAPP_TOKEN',
  WEBAPP_URL: 'WEBAPP_URL',
  LAST_SYNC_AT: 'LAST_SYNC_AT',
  SYNC_START_DATE: 'SYNC_START_DATE',
  HISTORY_START_DATE: 'HISTORY_START_DATE',
  TARGET_RACE_NAME: 'TARGET_RACE_NAME',
  TARGET_RACE_DATE: 'TARGET_RACE_DATE',
  GARMIN_BATCH_LIMIT: 'GARMIN_BATCH_LIMIT',
  FOOTBAR_BATCH_LIMIT: 'FOOTBAR_BATCH_LIMIT',
  CSV_SAMPLE_SECONDS: 'CSV_SAMPLE_SECONDS',
  ENABLE_SOCCER: 'ENABLE_SOCCER',
  ENABLE_FOOTBAR: 'ENABLE_FOOTBAR',

  // Garmin Connect Personal API (nessuna password, solo Personal API Key GCDC_...)
  GARMIN_PERSONAL_API_KEY: 'GARMIN_PERSONAL_API_KEY',
  GARMIN_KEY_CREATED_AT: 'GARMIN_KEY_CREATED_AT',
  GARMIN_SOCCER_KEYWORDS: 'GARMIN_SOCCER_KEYWORDS',
  INDOOR_SOCCER_KEYWORDS: 'INDOOR_SOCCER_KEYWORDS',
  INDOOR_SOCCER_LABEL: 'INDOOR_SOCCER_LABEL',
  FC_MAX_THRESHOLD: 'FC_MAX_THRESHOLD',

  // Footbar OAuth 2.0 & contatore chiamate 7 gg
  FOOTBAR_CLIENT_ID: 'FOOTBAR_CLIENT_ID',
  FOOTBAR_CLIENT_SECRET: 'FOOTBAR_CLIENT_SECRET',
  FOOTBAR_SCOPE: 'FOOTBAR_SCOPE',
  FOOTBAR_USE_PKCE: 'FOOTBAR_USE_PKCE',
  FOOTBAR_ACCESS_TOKEN: 'FOOTBAR_ACCESS_TOKEN',
  FOOTBAR_REFRESH_TOKEN: 'FOOTBAR_REFRESH_TOKEN',
  FOOTBAR_TOKEN_EXPIRES_AT: 'FOOTBAR_TOKEN_EXPIRES_AT',
  FOOTBAR_API_CALL_TIMESTAMPS: 'FOOTBAR_API_CALL_TIMESTAMPS',

  // Stato OAuth temporaneo Footbar (CSRF + PKCE opzionale, 15 min)
  OAUTH_PENDING_FOOTBAR: 'OAUTH_PENDING_FOOTBAR'
};

/**
 * Restituisce lo store delle Script Properties.
 * @return {GoogleAppsScript.Properties.Properties}
 */
function getScriptProps_() {
  return PropertiesService.getScriptProperties();
}

/**
 * Legge una Script Property con valore di default opzionale.
 * @param {string} key
 * @param {string=} defaultValue
 * @return {string}
 */
function getProp(key, defaultValue) {
  const val = getScriptProps_().getProperty(key);
  if (val === null || val === undefined || String(val).trim() === '') {
    return defaultValue !== undefined ? String(defaultValue) : '';
  }
  return String(val).trim();
}

/**
 * Salva una Script Property solo se il valore e non vuoto; se vuoto la elimina
 * per evitare che l'editor web Apps Script blocchi il pulsante "Salva proprieta script".
 *
 * @param {string} key
 * @param {string|number|boolean|null|undefined} value
 */
function setProp(key, value) {
  if (value === null || value === undefined || String(value).trim() === '') {
    getScriptProps_().deleteProperty(key);
    return;
  }
  getScriptProps_().setProperty(key, String(value).trim());
}

/**
 * Salva piu Script Properties non vuote in un'unica operazione atomica.
 * Eventuali chiavi con valore vuoto vengono ignorate (mai scritte come "").
 *
 * @param {Object<string, string|number|boolean>} map
 */
function setProps(map) {
  const clean = {};
  Object.keys(map).forEach(function (k) {
    const v = map[k];
    if (v !== null && v !== undefined && String(v).trim() !== '') {
      clean[k] = String(v).trim();
    }
  });
  if (Object.keys(clean).length > 0) {
    getScriptProps_().setProperties(clean, false);
  }
}

/**
 * Elimina una Script Property.
 * @param {string} key
 */
function deleteProp(key) {
  getScriptProps_().deleteProperty(key);
}

/**
 * Legge una Script Property intera con default e limiti opzionali.
 * @param {string} key
 * @param {number} defaultValue
 * @param {number=} minVal
 * @param {number=} maxVal
 * @return {number}
 */
function getIntProp(key, defaultValue, minVal, maxVal) {
  const raw = getProp(key, '');
  if (raw === '') return defaultValue;
  const parsed = parseInt(raw, 10);
  if (isNaN(parsed)) return defaultValue;
  let result = parsed;
  if (minVal !== undefined && result < minVal) result = minVal;
  if (maxVal !== undefined && result > maxVal) result = maxVal;
  return result;
}

/**
 * Legge una Script Property booleana con default.
 * @param {string} key
 * @param {boolean} defaultValue
 * @return {boolean}
 */
function getBoolProp(key, defaultValue) {
  const raw = getProp(key, '').toLowerCase();
  if (raw === '') return defaultValue;
  if (raw === 'true' || raw === '1' || raw === 'yes' || raw === 'si') return true;
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  return defaultValue;
}

/**
 * Restituisce true se il modulo Calcio e abilitato (Script Property opzionale `ENABLE_SOCCER`, default true).
 * @return {boolean}
 */
function isSoccerEnabled_() {
  return getBoolProp(PROP_KEYS.ENABLE_SOCCER, APP_CONFIG.DEFAULT_ENABLE_SOCCER);
}

/**
 * Restituisce true solo se:
 * 1) `isSoccerEnabled_()` e true,
 * 2) `FOOTBAR_CLIENT_ID` e configurato,
 * 3) la Script Property opzionale `ENABLE_FOOTBAR` non e esplicitamente 'false'.
 * @return {boolean}
 */
function isFootbarEnabled_() {
  if (!isSoccerEnabled_()) return false;
  if (!getProp(PROP_KEYS.FOOTBAR_CLIENT_ID)) return false;
  return getBoolProp(PROP_KEYS.ENABLE_FOOTBAR, APP_CONFIG.DEFAULT_ENABLE_FOOTBAR);
}

/**
 * Restituisce la lista normalizzata (lowercase) delle parole chiave per riconoscere il calcio su Garmin.
 * @return {Array<string>}
 */
function getGarminSoccerKeywords() {
  const raw = getProp(PROP_KEYS.GARMIN_SOCCER_KEYWORDS, APP_CONFIG.DEFAULT_GARMIN_SOCCER_KEYWORDS);
  return raw
    .split(/[,;\n]+/)
    .map(function (s) {
      return s.trim().toLowerCase();
    })
    .filter(Boolean);
}

/**
 * Restituisce la lista normalizzata (lowercase) delle parole chiave per classificare
 * il calcio indoor/ridotto (secondario) nella dashboard settimanale.
 * @return {Array<string>}
 */
function getIndoorSoccerKeywords() {
  const raw = getProp(PROP_KEYS.INDOOR_SOCCER_KEYWORDS, APP_CONFIG.DEFAULT_INDOOR_SOCCER_KEYWORDS);
  return raw
    .split(/[,;\n]+/)
    .map(function (s) {
      return s.trim().toLowerCase().replace(/\s+/g, ' ');
    })
    .filter(Boolean);
}

/**
 * Restituisce l'etichetta UI per il calcio indoor/ridotto nella card settimanale.
 * @return {string}
 */
function getIndoorSoccerLabel() {
  return getProp(PROP_KEYS.INDOOR_SOCCER_LABEL, APP_CONFIG.DEFAULT_INDOOR_SOCCER_LABEL);
}

/**
 * Restituisce la data di default generica per SYNC_START_DATE (`YYYY-01-01` dell'anno corrente).
 * @param {Date=} nowDate
 * @return {string}
 */
function getDefaultSyncStartDate_(nowDate) {
  const d = nowDate instanceof Date ? nowDate : new Date();
  const local = formatLocalDate(d);
  const year = /^\d{4}/.test(local) ? local.substring(0, 4) : String(d.getUTCFullYear());
  return year + '-01-01';
}

/**
 * Restituisce la data iniziale configurata (YYYY-MM-DD, default `YYYY-01-01` dell'anno corrente)
 * e le relative rappresentazioni Date / ISO / Epoch.
 * @return {{dateStr: string, isoUtc: string, epochSec: number, dateObj: Date}}
 */
function getSyncStartDateInfo() {
  const dateStr = getProp(PROP_KEYS.SYNC_START_DATE, getDefaultSyncStartDate_());
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new Error(
      'SYNC_START_DATE non valida ("' + dateStr + '"). Usa il formato YYYY-MM-DD (es. 2026-01-01).'
    );
  }
  const isoUtc = dateStr + 'T00:00:00Z';
  const dateObj = new Date(isoUtc);
  return {
    dateStr: dateStr,
    isoUtc: isoUtc,
    epochSec: Math.floor(dateObj.getTime() / 1000),
    dateObj: dateObj
  };
}

/**
 * Restituisce il fuso orario dello script (default Europe/Rome).
 * @return {string}
 */
function getAppTimeZone() {
  try {
    return Session.getScriptTimeZone() || APP_CONFIG.DEFAULT_TIMEZONE;
  } catch (e) {
    return APP_CONFIG.DEFAULT_TIMEZONE;
  }
}

/**
 * Formatta un timestamp ISO/Date (o stringa Garmin "yyyy-MM-dd HH:mm:ss") come "YYYY-MM-DD HH:mm:ss".
 * @param {string|Date} input
 * @return {string}
 */
function formatLocalDateTime(input) {
  if (!input) return '';
  if (typeof input === 'string') {
    const s = input.trim();
    // Se Garmin restituisce gia startTimeLocal in formato "YYYY-MM-DD HH:mm:ss", mantienilo intatto
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
      return s;
    }
  }
  const d = input instanceof Date ? input : new Date(input);
  if (isNaN(d.getTime())) return String(input);
  return Utilities.formatDate(d, getAppTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

/**
 * Formatta un timestamp ISO/Date (o stringa Garmin "yyyy-MM-dd HH:mm:ss") come "YYYY-MM-DD".
 * @param {string|Date} input
 * @return {string}
 */
function formatLocalDate(input) {
  if (!input) return '';
  if (typeof input === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(input.trim());
    if (m && !/[zZ]$|[+-]\d{2}:?\d{2}$/.test(input.trim())) {
      return m[1];
    }
  }
  const d = input instanceof Date ? input : new Date(input);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, getAppTimeZone(), 'yyyy-MM-dd');
}

/**
 * Arrotonda un numero a N cifre decimali; restituisce '' se non valido.
 * @param {*} value
 * @param {number} decimals
 * @return {number|string}
 */
function roundNumber(value, decimals) {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  if (!isFinite(n)) return '';
  const factor = Math.pow(10, decimals || 0);
  return Math.round(n * factor) / factor;
}

/**
 * Calcola il passo al km in formato "mm:ss" (stringa) dati tempo in secondi e distanza in metri.
 * @param {number} seconds
 * @param {number} distanceMeters
 * @return {string}
 */
function formatPaceMinPerKm(seconds, distanceMeters) {
  if (!seconds || !distanceMeters || distanceMeters <= 0 || seconds <= 0) return '';
  const secPerKm = Math.round(seconds / (distanceMeters / 1000));
  if (!isFinite(secPerKm) || secPerKm <= 0) return '';
  const mins = Math.floor(secPerKm / 60);
  const secs = secPerKm % 60;
  return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
}

/**
 * Genera una stringa casuale URL-safe (base64url) tramite SHA-256.
 * Adatta per WEBAPP_TOKEN, state OAuth e PKCE code_verifier (RFC 7636).
 * @param {number=} length Lunghezza desiderata (default 64)
 * @return {string}
 */
function generateSecureRandomToken(length) {
  const targetLen = length || 64;
  let out = '';
  while (out.length < targetLen) {
    const seed =
      Utilities.getUuid() +
      ':' +
      Utilities.getUuid() +
      ':' +
      Date.now() +
      ':' +
      Math.random().toString(36);
    const digest = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      seed,
      Utilities.Charset.UTF_8
    );
    out += Utilities.base64EncodeWebSafe(digest).replace(/=+$/g, '');
  }
  return out.substring(0, targetLen);
}

/**
 * Calcola PKCE code_challenge (S256) da un code_verifier.
 * @param {string} verifier
 * @return {string}
 */
function computePkceChallengeS256(verifier) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    verifier,
    Utilities.Charset.UTF_8
  );
  return Utilities.base64EncodeWebSafe(digest).replace(/=+$/g, '');
}

/**
 * Confronto in tempo costante tra due stringhe (evita timing leak su token Web App e state OAuth).
 * @param {string} a
 * @param {string} b
 * @return {boolean}
 */
function timingSafeEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length === 0 || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Costruisce una query string URL-encoded.
 * @param {Object<string, string|number>} params
 * @return {string}
 */
function buildQueryString(params) {
  return Object.keys(params)
    .filter(function (k) {
      return params[k] !== undefined && params[k] !== null && params[k] !== '';
    })
    .map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k]));
    })
    .join('&');
}

/**
 * Legge un header HTTP in modo case-insensitive.
 * @param {Object} headers
 * @param {string} targetName
 * @return {string}
 */
function getHeaderIgnoreCase(headers, targetName) {
  if (!headers) return '';
  const lower = targetName.toLowerCase();
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === lower) {
      const val = headers[keys[i]];
      return Array.isArray(val) ? val.join(', ') : String(val);
    }
  }
  return '';
}

/**
 * Crea un errore strutturato per rate limit HTTP 429 / 503.
 * @param {string} provider
 * @param {number} statusCode
 * @param {string} message
 * @param {Object=} details
 * @return {Error}
 */
function createRateLimitError(provider, statusCode, message, details) {
  const err = new Error(message);
  err.name = 'RateLimitError';
  err.isRateLimit = true;
  err.provider = provider;
  err.statusCode = statusCode;
  err.details = details || {};
  return err;
}

/**
 * Inizializza SOLO le Script Properties che hanno un valore di default valido (mai stringhe vuote ""),
 * cosi l'editor web Apps Script permette sempre di premere "Salva proprieta script".
 * Inoltre rimuove eventuali vecchie chiavi vuote rimaste da configurazioni precedenti.
 *
 * Le chiavi segrete/opzionali (`GARMIN_PERSONAL_API_KEY`, `FOOTBAR_CLIENT_ID`, `FOOTBAR_CLIENT_SECRET`,
 * `WEBAPP_URL`, `DRIVE_CSV_FOLDER_ID`, `FOOTBAR_REFRESH_TOKEN`) vengono aggiunte solo quando hanno un valore reale.
 *
 * @return {Object} Stato diagnostico aggiornato
 */
function initConfigTemplate() {
  const propsStore = getScriptProps_();
  const existing = propsStore.getProperties();

  // Rimuove eventuali vecchie proprieta vuote "" che bloccano il salvataggio nell'editor web
  Object.keys(existing).forEach(function (k) {
    if (String(existing[k] || '').trim() === '') {
      propsStore.deleteProperty(k);
      delete existing[k];
    }
  });

  // Valori di default NON vuoti da creare solo se mancanti
  const nonEmptyDefaults = {};
  nonEmptyDefaults[PROP_KEYS.SYNC_START_DATE] = getDefaultSyncStartDate_();
  nonEmptyDefaults[PROP_KEYS.GARMIN_BATCH_LIMIT] = String(APP_CONFIG.DEFAULT_GARMIN_BATCH_LIMIT);
  nonEmptyDefaults[PROP_KEYS.FOOTBAR_BATCH_LIMIT] = String(APP_CONFIG.DEFAULT_FOOTBAR_BATCH_LIMIT);
  nonEmptyDefaults[PROP_KEYS.CSV_SAMPLE_SECONDS] = String(APP_CONFIG.DEFAULT_CSV_SAMPLE_SECONDS);
  nonEmptyDefaults[PROP_KEYS.AI_DOC_MAX_SPLIT_RUNS] = String(APP_CONFIG.DEFAULT_AI_DOC_MAX_SPLIT_RUNS);
  nonEmptyDefaults[PROP_KEYS.FC_MAX_THRESHOLD] = String(APP_CONFIG.DEFAULT_FC_MAX_THRESHOLD);
  nonEmptyDefaults[PROP_KEYS.GARMIN_SOCCER_KEYWORDS] = APP_CONFIG.DEFAULT_GARMIN_SOCCER_KEYWORDS;
  nonEmptyDefaults[PROP_KEYS.INDOOR_SOCCER_KEYWORDS] = APP_CONFIG.DEFAULT_INDOOR_SOCCER_KEYWORDS;
  nonEmptyDefaults[PROP_KEYS.FOOTBAR_SCOPE] = APP_CONFIG.DEFAULT_FOOTBAR_SCOPE;
  nonEmptyDefaults[PROP_KEYS.FOOTBAR_USE_PKCE] = String(APP_CONFIG.DEFAULT_FOOTBAR_USE_PKCE);

  // Inizializza GARMIN_KEY_CREATED_AT alla data odierna solo se mancante
  if (!existing[PROP_KEYS.GARMIN_KEY_CREATED_AT]) {
    nonEmptyDefaults[PROP_KEYS.GARMIN_KEY_CREATED_AT] = formatLocalDate(new Date());
  }

  // Se script bound a uno Sheet, cattura automaticamente il suo ID (sempre non vuoto)
  if (!existing[PROP_KEYS.SPREADSHEET_ID]) {
    try {
      const activeSs = SpreadsheetApp.getActiveSpreadsheet();
      if (activeSs && activeSs.getId()) {
        nonEmptyDefaults[PROP_KEYS.SPREADSHEET_ID] = activeSs.getId();
      }
    } catch (e) {
      // Ignora se eseguito standalone
    }
  }

  const toWrite = {};
  Object.keys(nonEmptyDefaults).forEach(function (k) {
    if (!existing[k]) {
      toWrite[k] = nonEmptyDefaults[k];
    }
  });

  if (Object.keys(toWrite).length > 0) {
    setProps(toWrite);
  }

  const status = getSetupStatus();
  Logger.log('=== CONFIGURAZIONE INIZIALIZZATA (SENZA CHIAVI VUOTE) ===');
  Logger.log(JSON.stringify(status, null, 2));
  Logger.log(
    'Aggiungi manualmente in Impostazioni progetto -> Proprieta script: GARMIN_PERSONAL_API_KEY, WEBAPP_URL, FOOTBAR_CLIENT_ID, FOOTBAR_CLIENT_SECRET.'
  );
  return status;
}

/**
 * Genera (o rigenera) il token segreto per proteggere la Web App (doGet).
 * @return {string}
 */
function generateWebAppToken() {
  const token = generateSecureRandomToken(48);
  setProp(PROP_KEYS.WEBAPP_TOKEN, token);
  Logger.log('Nuovo WEBAPP_TOKEN salvato in Script Properties.');
  const webAppUrl = getProp(PROP_KEYS.WEBAPP_URL, '');
  if (webAppUrl) {
    Logger.log('URL segnalibro telefono: ' + webAppUrl + '?token=' + token);
  } else {
    Logger.log('Imposta WEBAPP_URL dopo il deploy della Web App per ottenere URL completo.');
  }
  return token;
}

/**
 * Restituisce lo stato diagnostico della configurazione senza esporre segreti.
 * @return {Object}
 */
function getSetupStatus() {
  const startInfo = (function () {
    try {
      return getSyncStartDateInfo().dateStr;
    } catch (e) {
      return 'INVALIDA: ' + e.message;
    }
  })();

  const hasGarminKey = Boolean(getProp(PROP_KEYS.GARMIN_PERSONAL_API_KEY));
  const soccerEnabled = isSoccerEnabled_();
  const footbarEnabled = isFootbarEnabled_();
  const hasFootbarClient = Boolean(
    getProp(PROP_KEYS.FOOTBAR_CLIENT_ID) && getProp(PROP_KEYS.FOOTBAR_CLIENT_SECRET)
  );
  const hasFootbarAuth = Boolean(getProp(PROP_KEYS.FOOTBAR_REFRESH_TOKEN));

  return {
    soccerEnabled: soccerEnabled,
    footbarEnabled: footbarEnabled,
    spreadsheetIdConfigured: Boolean(getProp(PROP_KEYS.SPREADSHEET_ID)),
    driveCsvFolderConfigured: Boolean(getProp(PROP_KEYS.DRIVE_CSV_FOLDER_ID)),
    aiDocConfigured: Boolean(getProp(PROP_KEYS.AI_DOC_ID)),
    aiDocMaxSplitRuns: getIntProp(
      PROP_KEYS.AI_DOC_MAX_SPLIT_RUNS,
      APP_CONFIG.DEFAULT_AI_DOC_MAX_SPLIT_RUNS,
      1,
      200
    ),
    webAppTokenConfigured: Boolean(getProp(PROP_KEYS.WEBAPP_TOKEN)),
    webAppUrlConfigured: Boolean(getProp(PROP_KEYS.WEBAPP_URL)),
    syncStartDate: startInfo,
    historyStartDate: getProp(PROP_KEYS.HISTORY_START_DATE, ''),
    targetRaceName: getProp(PROP_KEYS.TARGET_RACE_NAME, APP_CONFIG.DEFAULT_TARGET_RACE_NAME),
    targetRaceDate: getProp(PROP_KEYS.TARGET_RACE_DATE, APP_CONFIG.DEFAULT_TARGET_RACE_DATE),
    fcMaxThreshold: getIntProp(
      PROP_KEYS.FC_MAX_THRESHOLD,
      APP_CONFIG.DEFAULT_FC_MAX_THRESHOLD,
      120,
      240
    ),
    indoorSoccerKeywords: getIndoorSoccerKeywords(),
    garminBatchLimit: getIntProp(
      PROP_KEYS.GARMIN_BATCH_LIMIT,
      APP_CONFIG.DEFAULT_GARMIN_BATCH_LIMIT,
      1,
      50
    ),
    footbarBatchLimit: getIntProp(
      PROP_KEYS.FOOTBAR_BATCH_LIMIT,
      APP_CONFIG.DEFAULT_FOOTBAR_BATCH_LIMIT,
      1,
      50
    ),
    csvSampleSeconds: getIntProp(
      PROP_KEYS.CSV_SAMPLE_SECONDS,
      APP_CONFIG.DEFAULT_CSV_SAMPLE_SECONDS,
      0,
      60
    ),
    garmin: {
      apiKeyConfigured: hasGarminKey,
      soccerKeywords: getGarminSoccerKeywords()
    },
    footbar: {
      enabled: footbarEnabled,
      clientConfigured: hasFootbarClient,
      authorized: hasFootbarAuth,
      scope: getProp(PROP_KEYS.FOOTBAR_SCOPE, APP_CONFIG.DEFAULT_FOOTBAR_SCOPE),
      usePkce: getBoolProp(PROP_KEYS.FOOTBAR_USE_PKCE, APP_CONFIG.DEFAULT_FOOTBAR_USE_PKCE)
    }
  };
}

/**
 * Salva lo stato OAuth temporaneo Footbar (CSRF state + eventuale PKCE verifier + redirectUri) per 15 minuti.
 * @param {{state: string, codeVerifier?: string, redirectUri: string}} payload
 */
function saveFootbarOAuthPendingState(payload) {
  const record = {
    provider: 'footbar',
    state: payload.state,
    codeVerifier: payload.codeVerifier || '',
    redirectUri: payload.redirectUri,
    createdAt: Date.now()
  };
  setProp(PROP_KEYS.OAUTH_PENDING_FOOTBAR, JSON.stringify(record));
}

/**
 * Legge lo stato OAuth temporaneo Footbar senza cancellarlo (scade dopo 15 minuti).
 * @return {Object|null}
 */
function getFootbarOAuthPendingState() {
  const raw = getProp(PROP_KEYS.OAUTH_PENDING_FOOTBAR, '');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed.createdAt || Date.now() - parsed.createdAt > APP_CONFIG.OAUTH_STATE_TTL_MS) {
      deleteProp(PROP_KEYS.OAUTH_PENDING_FOOTBAR);
      return null;
    }
    return parsed;
  } catch (e) {
    deleteProp(PROP_KEYS.OAUTH_PENDING_FOOTBAR);
    return null;
  }
}

/**
 * Verifica e consuma (single-use) lo stato OAuth Footbar ricevuto via callback Web App.
 * Supporta sia callback con `state` (verifica timing-safe) sia eventuale callback senza `state`
 * da link.footbar.com/service-consent/ purche esista una finestra pendente attiva (< 15 min).
 *
 * @param {string=} incomingState
 * @return {{valid: boolean, pending: Object|null, stateMatched: boolean}}
 */
function consumeFootbarOAuthPending(incomingState) {
  const pending = getFootbarOAuthPendingState();
  if (!pending) {
    return { valid: false, pending: null, stateMatched: false };
  }

  if (incomingState) {
    if (!timingSafeEqual(pending.state, incomingState)) {
      return { valid: false, pending: null, stateMatched: false };
    }
    deleteProp(PROP_KEYS.OAUTH_PENDING_FOOTBAR);
    return { valid: true, pending: pending, stateMatched: true };
  }

  // Callback senza parametro `state` (es. link.footbar.com/service-consent/ se non inoltra state)
  // Accettata solo dentro la finestra esplicita di 15 minuti avviata dall'utente
  deleteProp(PROP_KEYS.OAUTH_PENDING_FOOTBAR);
  return { valid: true, pending: pending, stateMatched: false };
}

/**
 * Calcola lo stato di scadenza della Garmin Personal API Key (validita 365 giorni).
 * Legge `GARMIN_KEY_CREATED_AT` (`YYYY-MM-DD`); se assente, la inizializza alla data odierna.
 *
 * @param {Date=} nowDate Data opzionale per test locali
 * @return {{createdAt: string, daysElapsed: number, daysRemaining: number, validityDays: number, level: 'ok'|'yellow'|'red'}}
 */
function getGarminKeyExpiryStats(nowDate) {
  const now = nowDate instanceof Date ? nowDate : new Date();
  const todayStr = formatLocalDate(now);
  let createdStr = getProp(PROP_KEYS.GARMIN_KEY_CREATED_AT, '');

  if (!/^\d{4}-\d{2}-\d{2}$/.test(createdStr)) {
    createdStr = todayStr;
    try {
      setProp(PROP_KEYS.GARMIN_KEY_CREATED_AT, createdStr);
    } catch (e) {
      // Ignora in ambienti read-only
    }
  }

  const cParts = createdStr.split('-').map(Number);
  const tParts = todayStr.split('-').map(Number);
  const createdUtc = Date.UTC(cParts[0], cParts[1] - 1, cParts[2]);
  const todayUtc = Date.UTC(tParts[0], tParts[1] - 1, tParts[2]);
  const daysElapsed = Math.max(0, Math.round((todayUtc - createdUtc) / 86400000));
  const validityDays = APP_CONFIG.GARMIN_KEY_VALIDITY_DAYS;
  const daysRemaining = Math.max(0, validityDays - daysElapsed);

  let level = 'ok';
  if (daysRemaining <= 7) level = 'red';
  else if (daysRemaining < 30) level = 'yellow';

  return {
    createdAt: createdStr,
    daysElapsed: daysElapsed,
    daysRemaining: daysRemaining,
    validityDays: validityDays,
    level: level
  };
}
