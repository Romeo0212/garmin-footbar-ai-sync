/**
 * GarminClient.gs
 * Client ufficiale per la Garmin Connect Personal API (https://personal.connectapi.garmin.com).
 *
 * Autenticazione:
 * - Nessuna password Garmin e nessun flusso OAuth browser.
 * - Scambia la Personal API Key (`GARMIN_PERSONAL_API_KEY`, formato `GCDC_...`)
 *   su POST /personalapitoken-service/personal-api/personal-api-key/token (header `Authorization: ApiKey ...`)
 *   con un Bearer token JWT temporaneo, salvato in CacheService con rinnovo automatico.
 *
 * Include:
 * - Importazione incrementale dal SYNC_START_DATE (default 1° gennaio dell'anno corrente).
 * - Classificazione automatica Corsa -> `Corsa` + `Parziali_Corsa` e Calcio -> `Calcio` (`Fonte = Garmin`).
 * - Filtro Calcio configurabile tramite `GARMIN_SOCCER_KEYWORDS` (supporta anche attivita "Altro" / `other`).
 * - Estrazione tollerante di zone FC (`hrTimeInZone_1..5`), cadenza in SPM reale, Training Effect e parziali.
 * - Modalita debug `debugInspectGarminActivity()` -> scheda `Debug_Garmin_JSON` / Web App `&action=debug_garmin`.
 */

/* ============================================================================
 * 1. AUTENTICAZIONE (PERSONAL API KEY -> BEARER TOKEN CON CACHE)
 * ============================================================================ */

/**
 * Decodifica il claim `exp` (secondi Unix) da un JWT senza dipendenze esterne.
 * @param {string} jwt
 * @return {number|null}
 */
function parseJwtExpirySec_(jwt) {
  try {
    const parts = String(jwt || '').split('.');
    if (parts.length < 2) return null;
    let b64 = parts[1];
    while (b64.length % 4 !== 0) {
      b64 += '=';
    }
    const rawBytes = Utilities.base64DecodeWebSafe(b64);
    const jsonStr = Utilities.newBlob(rawBytes).getDataAsString('UTF-8');
    const payload = JSON.parse(jsonStr);
    if (payload && typeof payload.exp === 'number' && isFinite(payload.exp)) {
      return Math.floor(payload.exp);
    }
  } catch (e) {
    // Non e un JWT standard o non decodificabile: usa fallback TTL
  }
  return null;
}

/**
 * Estrae il Bearer token e l'eventuale `expires_in` dalla risposta dell'endpoint token Garmin.
 * Supporta sia testo grezzo (`text/plain`, es. stringa JWT diretta restituita da Garmin)
 * sia oggetti/stringhe JSON (`application/json`).
 *
 * @param {string} bodyText
 * @return {{token: string, expiresInSec: number|null}}
 */
function parseGarminTokenResponse_(bodyText) {
  const trimmed = String(bodyText || '').trim();
  if (!trimmed) {
    return { token: '', expiresInSec: null };
  }

  let token = '';
  let expiresInSec = null;

  if (trimmed.indexOf('{') === 0 || trimmed.indexOf('"') === 0) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') {
        token = parsed.trim();
      } else if (parsed && typeof parsed === 'object') {
        token = String(
          parsed.access_token ||
            parsed.accessToken ||
            parsed.token ||
            parsed.jwt ||
            parsed.bearerToken ||
            ''
        ).trim();
        const rawExpIn = Number(parsed.expires_in || parsed.expiresIn || 0);
        if (isFinite(rawExpIn) && rawExpIn > 0) {
          expiresInSec = Math.floor(rawExpIn);
        }
      }
    } catch (e) {
      // Fallback al parsing testo grezzo sotto
    }
  }

  if (!token) {
    const cleaned = trimmed.replace(/^"|"$/g, '').replace(/^Bearer\s+/i, '').trim();
    // Evita di trattare pagine HTML di errore come token
    if (cleaned && cleaned.indexOf('<') !== 0 && !/\s/.test(cleaned)) {
      token = cleaned;
    }
  } else {
    token = token.replace(/^Bearer\s+/i, '').trim();
  }

  return { token: token, expiresInSec: expiresInSec };
}

/**
 * Restituisce un Bearer token valido per la Garmin Connect Personal API.
 * Usa CacheService per evitare chiamate ripetute allo scambio chiave -> token,
 * e rigenera automaticamente il token alla scadenza o su HTTP 401.
 *
 * Nota su `Accept: *\/*`: l'endpoint Garmin `/personal-api-key/token` restituisce `text/plain` (JWT grezzo);
 * inviare `Accept: application/json` causa HTTP 406 (NotAcceptableException) su Spring.
 *
 * @param {boolean=} forceRefresh
 * @return {string}
 */
function getGarminBearerToken(forceRefresh) {
  const apiKey = getProp(PROP_KEYS.GARMIN_PERSONAL_API_KEY);
  if (!apiKey) {
    throw new Error(
      'GARMIN_PERSONAL_API_KEY mancante nelle Script Properties. Genera la chiave (GCDC_...) da Garmin Connect Web -> Impostazioni account -> Personal API.'
    );
  }

  const cache = CacheService.getScriptCache();
  if (!forceRefresh) {
    const cached = cache.get(APP_CONFIG.GARMIN_CACHE_KEY_TOKEN);
    if (cached) {
      return cached;
    }
  } else {
    cache.remove(APP_CONFIG.GARMIN_CACHE_KEY_TOKEN);
  }

  const tokenUrl = APP_CONFIG.GARMIN.API_BASE + APP_CONFIG.GARMIN.TOKEN_PATH;
  const response = UrlFetchApp.fetch(tokenUrl, {
    method: 'post',
    headers: {
      Authorization: 'ApiKey ' + apiKey,
      Accept: '*/*'
    },
    muteHttpExceptions: true
  });

  const status = response.getResponseCode();
  const headers = response.getAllHeaders();
  const bodyText = response.getContentText();

  if (status === 429 || status === 503) {
    const retryAfter = getHeaderIgnoreCase(headers, 'Retry-After');
    throw createRateLimitError(
      'Garmin',
      status,
      'Garmin Personal API Rate Limit (HTTP ' +
        status +
        ') durante scambio API Key -> Bearer token.' +
        (retryAfter ? ' Retry-After: ' + retryAfter + 's.' : '')
    );
  }

  if (status < 200 || status >= 300) {
    throw new Error(
      'Errore autenticazione Garmin Personal API (HTTP ' +
        status +
        '). Verifica GARMIN_PERSONAL_API_KEY (GCDC_...). Dettaglio: ' +
        bodyText
    );
  }

  const parsedToken = parseGarminTokenResponse_(bodyText);
  const bearerToken = parsedToken.token;
  let expiresInSec = parsedToken.expiresInSec || 3600;

  if (!bearerToken) {
    throw new Error(
      'Risposta token Garmin non valida: token non trovato nel corpo risposta (' +
        String(bodyText || '').substring(0, 120) +
        ').'
    );
  }

  // Se il token e un JWT con claim `exp`, usa la scadenza reale del JWT
  const jwtExp = parseJwtExpirySec_(bearerToken);
  if (jwtExp) {
    const remaining = jwtExp - Math.floor(Date.now() / 1000);
    if (remaining > 60) {
      expiresInSec = remaining;
    }
  }

  // Salva in CacheService con margine di sicurezza (max 21000s = ~5h50m)
  const ttlSec = Math.min(
    APP_CONFIG.GARMIN_CACHE_MAX_TTL_SEC,
    Math.max(300, expiresInSec - APP_CONFIG.TOKEN_REFRESH_MARGIN_SEC)
  );
  cache.put(APP_CONFIG.GARMIN_CACHE_KEY_TOKEN, bearerToken, ttlSec);

  return bearerToken;
}

/**
 * Esegue una GET autenticata verso la Garmin Connect Personal API.
 * Usa `Accept: *\/*` (come il client ufficiale Python/curl) per evitare HTTP 406 su tutti i microservizi.
 * Gestisce automaticamente HTTP 401 (1 rinnovo bearer + retry), HTTP 429/503 e
 * opzionalmente 403/404 per sub-endpoint non esposti da tutti gli account/versioni.
 *
 * @param {string} path Percorso relativo (es. '/activitylist-service/activities/search/activities')
 * @param {Object=} params Query params
 * @param {{allowMissing?: boolean}=} opts
 * @return {{ok: boolean, status: number, data: Object|Array|null, errorText: string}}
 */
function garminApiGetWithMeta_(path, params, opts) {
  const options = opts || {};
  const qs = params ? buildQueryString(params) : '';
  const url = APP_CONFIG.GARMIN.API_BASE + path + (qs ? '?' + qs : '');

  for (let attempt = 0; attempt < 2; attempt++) {
    const token = getGarminBearerToken(attempt === 1);
    const response = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: '*/*'
      },
      muteHttpExceptions: true
    });

    const status = response.getResponseCode();
    const headers = response.getAllHeaders();
    const bodyText = response.getContentText();

    if (status === 401 && attempt === 0) {
      Logger.log('Garmin HTTP 401 su ' + path + ': rigenero bearer token e ritento...');
      continue;
    }

    if (status === 429 || status === 503) {
      const retryAfter = getHeaderIgnoreCase(headers, 'Retry-After');
      const msg =
        'Garmin Personal API Rate Limit raggiunto (HTTP ' +
        status +
        ').' +
        (retryAfter ? ' Retry-After: ' + retryAfter + 's.' : '') +
        ' Attendi qualche minuto e rilancia manualmente il sync.';
      throw createRateLimitError('Garmin', status, msg, { retryAfter: retryAfter });
    }

    if (status >= 200 && status < 300) {
      let parsed = null;
      if (bodyText && String(bodyText).trim() !== '') {
        try {
          parsed = JSON.parse(bodyText);
        } catch (parseErr) {
          return {
            ok: false,
            status: status,
            data: null,
            errorText: 'Risposta non JSON: ' + String(bodyText).substring(0, 200)
          };
        }
      }
      return { ok: true, status: status, data: parsed, errorText: '' };
    }

    if (options.allowMissing && (status === 403 || status === 404 || status === 204)) {
      return {
        ok: false,
        status: status,
        data: null,
        errorText: String(bodyText || '').substring(0, 300)
      };
    }

    throw new Error('Errore Garmin API GET ' + path + ' (HTTP ' + status + '): ' + bodyText);
  }

  throw new Error('Errore inatteso autenticazione Garmin su ' + path);
}

/* ============================================================================
 * 2. RECUPERO ATTIVITA, DETTAGLI, PARZIALI E ZONE FC
 * ============================================================================ */

/**
 * Estrae la data locale YYYY-MM-DD di un'attivita Garmin.
 * @param {Object} act
 * @return {string}
 */
function getGarminActivityStartRaw_(act) {
  if (!act) return '';
  const summary = act.summaryDTO || {};
  return (
    act.startTimeLocal ||
    summary.startTimeLocal ||
    act.startTimeGMT ||
    summary.startTimeGMT ||
    act.beginTimestamp ||
    ''
  );
}

/**
 * Recupera tutte le attivita Garmin a partire da startDateStr (YYYY-MM-DD).
 * Restituisce le attivita ordinate cronologicamente (dalla piu vecchia alla piu recente).
 *
 * @param {string} startDateStr Formato YYYY-MM-DD (es. '2026-01-01')
 * @param {number=} maxPages Limite di sicurezza pagine (default 20 = 1000 attivita)
 * @return {{activities: Array<Object>, apiCalls: number}}
 */
function listGarminActivitiesSince(startDateStr, maxPages) {
  const pageCap = maxPages || 20;
  const pageSize = 50;
  const all = [];
  let apiCalls = 0;

  for (let page = 0; page < pageCap; page++) {
    const startOffset = page * pageSize;
    const res = garminApiGetWithMeta_(APP_CONFIG.GARMIN.ACTIVITY_LIST_PATH, {
      start: startOffset,
      limit: pageSize,
      startDate: startDateStr
    });
    apiCalls++;

    const batch = Array.isArray(res.data)
      ? res.data
      : res.data && Array.isArray(res.data.activityList)
        ? res.data.activityList
        : [];

    if (batch.length === 0) {
      break;
    }

    let hitOlderThanStart = false;
    for (let i = 0; i < batch.length; i++) {
      const act = batch[i];
      const actDateStr = formatLocalDate(getGarminActivityStartRaw_(act));
      if (actDateStr && actDateStr < startDateStr) {
        hitOlderThanStart = true;
        continue;
      }
      all.push(act);
    }

    if (batch.length < pageSize || hitOlderThanStart) {
      break;
    }
  }

  // Ordina cronologicamente (dal piu vecchio al piu recente) per backfill ordinato
  all.sort(function (a, b) {
    const da = formatLocalDateTime(getGarminActivityStartRaw_(a));
    const db = formatLocalDateTime(getGarminActivityStartRaw_(b));
    return da < db ? -1 : da > db ? 1 : 0;
  });

  return {
    activities: all,
    apiCalls: apiCalls
  };
}

/**
 * Scarica e decomprime il file `.fit` ufficiale tramite `GET /download-service/files/activity/{activityId}`.
 * Gestisce sia archivi ZIP (contenenti `.fit`) sia file `.fit` gia non compressi.
 * In caso di errore (es. attivita manuale senza FIT o errore parsing) restituisce `{ ok: false, error }`
 * senza bloccare il sync, permettendo il fallback sul CSV di riepilogo.
 *
 * @param {string|number} activityId
 * @return {{ok: boolean, status: number, fitFileName: string, byteLength: number, laps: Array<Object>, records: Array<Object>, sessions: Array<Object>, error: string}}
 */
function downloadAndParseGarminFit_(activityId) {
  const idStr = encodeURIComponent(String(activityId));
  const url = APP_CONFIG.GARMIN.API_BASE + APP_CONFIG.GARMIN.DOWNLOAD_ACTIVITY_PREFIX + idStr;

  for (let attempt = 0; attempt < 2; attempt++) {
    const token = getGarminBearerToken(attempt === 1);
    const response = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: '*/*'
      },
      muteHttpExceptions: true
    });

    const status = response.getResponseCode();
    const headers = response.getAllHeaders();

    if (status === 401 && attempt === 0) {
      Logger.log('Garmin HTTP 401 su download FIT #' + activityId + ': rigenero bearer token e ritento...');
      continue;
    }

    if (status === 429 || status === 503) {
      const retryAfter = getHeaderIgnoreCase(headers, 'Retry-After');
      throw createRateLimitError(
        'Garmin',
        status,
        'Garmin Personal API Rate Limit raggiunto (HTTP ' +
          status +
          ') durante download FIT.' +
          (retryAfter ? ' Retry-After: ' + retryAfter + 's.' : '')
      );
    }

    if (status < 200 || status >= 300) {
      return {
        ok: false,
        status: status,
        fitFileName: '',
        byteLength: 0,
        laps: [],
        records: [],
        sessions: [],
        error: 'HTTP ' + status + ': ' + String(response.getContentText() || '').substring(0, 200)
      };
    }

    try {
      const rawBlob = response.getBlob();
      const rawBytes = toFitUint8Array_(rawBlob.getBytes());
      let fitBlob = null;
      let fitFileName = String(activityId) + '.fit';

      if (isZipMagicBytes(rawBytes)) {
        // Forza content-type application/zip per evitare "Invalid argument" in Utilities.unzip()
        const zipBlob = Utilities.newBlob(rawBlob.getBytes(), 'application/zip', String(activityId) + '.zip');
        const unzipped = Utilities.unzip(zipBlob);
        if (!Array.isArray(unzipped) || unzipped.length === 0) {
          return {
            ok: false,
            status: status,
            fitFileName: '',
            byteLength: rawBytes.length,
            laps: [],
            records: [],
            sessions: [],
            error: 'Archivio ZIP vuoto.'
          };
        }
        for (let i = 0; i < unzipped.length; i++) {
          const entryName = String(unzipped[i].getName() || '');
          if (/\.fit$/i.test(entryName)) {
            fitBlob = unzipped[i];
            fitFileName = entryName;
            break;
          }
        }
        if (!fitBlob) {
          fitBlob = unzipped[0];
          fitFileName = String(fitBlob.getName() || fitFileName);
        }
      } else if (isFitHeaderAt(rawBytes, 0)) {
        fitBlob = rawBlob;
      } else {
        return {
          ok: false,
          status: status,
          fitFileName: '',
          byteLength: rawBytes.length,
          laps: [],
          records: [],
          sessions: [],
          error: 'Formato file non riconosciuto (ne ZIP ne .FIT valido).'
        };
      }

      const parsed = parseFitBytes(fitBlob.getBytes());
      return {
        ok: parsed.ok,
        status: status,
        fitFileName: fitFileName,
        byteLength: parsed.byteLength,
        laps: parsed.laps,
        records: parsed.records,
        sessions: parsed.sessions,
        error: parsed.error || ''
      };
    } catch (parseErr) {
      Logger.log('Fallback FIT per attivita #' + activityId + ': ' + (parseErr.message || String(parseErr)));
      return {
        ok: false,
        status: status,
        fitFileName: '',
        byteLength: 0,
        laps: [],
        records: [],
        sessions: [],
        error: parseErr.message || String(parseErr)
      };
    }
  }

  return {
    ok: false,
    status: 401,
    fitFileName: '',
    byteLength: 0,
    laps: [],
    records: [],
    sessions: [],
    error: 'Errore autenticazione download FIT.'
  };
}

/**
 * Scarica il bundle completo ufficiale per una singola attivita Garmin Personal API:
 * 1) `GET /activity-service/activity/{id}` (metadati, summaryDTO, splitSummaries)
 * 2) `GET /download-service/files/activity/{id}` -> unzip + parsing `.fit` (lap 19 + record 20)
 * Nessuna chiamata agli endpoint web 404 (/splits, /typedsplits, /hrTimeInZones, /details).
 *
 * @param {string|number} activityId
 * @param {Object=} listItem Riepilogo opzionale da activitylist-service
 * @param {{includeFit?: boolean}=} opts
 * @return {Object}
 */
function getGarminActivityBundle(activityId, listItem, opts) {
  const options = opts || {};
  const idStr = encodeURIComponent(String(activityId));
  const detailPath = APP_CONFIG.GARMIN.ACTIVITY_DETAIL_PREFIX + idStr;
  const endpoints = {};

  const detailRes = garminApiGetWithMeta_(detailPath, null, { allowMissing: false });
  endpoints.activity = detailRes.status;
  const detail = detailRes.data || {};

  let fitData = null;
  if (options.includeFit !== false) {
    fitData = downloadAndParseGarminFit_(activityId);
    endpoints.fitDownload = fitData.status;
    endpoints.fitParse = fitData.ok ? 'OK' : 'FALLBACK: ' + fitData.error;
  } else {
    endpoints.fitDownload = 'skipped';
    endpoints.fitParse = 'skipped';
  }

  return {
    activityId: String(activityId),
    listItem: listItem || null,
    detail: detail,
    fit: fitData,
    endpointStatuses: endpoints
  };
}

/* ============================================================================
 * 3. CLASSIFICAZIONE CORSA vs CALCIO (CON GARMIN_SOCCER_KEYWORDS)
 * ============================================================================ */

/**
 * Estrae il `typeKey` Garmin normalizzato in minuscolo (es. 'running', 'trail_running', 'soccer', 'other').
 * @param {Object} act
 * @return {string}
 */
function getGarminActivityTypeKey(act) {
  if (!act) return '';
  const typeObj = act.activityTypeDTO || act.activityType || {};
  const raw =
    (typeof typeObj === 'object' ? typeObj.typeKey : typeObj) ||
    act.typeKey ||
    act.activityTypeKey ||
    '';
  return String(raw || '').trim().toLowerCase();
}

/**
 * Estrae il parentTypeId numerico Garmin (1 = running nella tassonomia Garmin Connect).
 * @param {Object} act
 * @return {number|null}
 */
function getGarminParentTypeId_(act) {
  if (!act) return null;
  const typeObj = act.activityTypeDTO || act.activityType || {};
  if (typeObj && typeof typeObj === 'object' && typeObj.parentTypeId !== undefined) {
    const n = Number(typeObj.parentTypeId);
    return isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Classifica un'attivita Garmin in `'run'`, `'soccer'` oppure `'other'`.
 *
 * Logica:
 * 1. Corsa controllata PRIMA del filtro parole chiave calcio, cosi una corsa chiamata
 *    "Allenamento ripetute" va sempre in `Corsa`.
 * 2. Calcio riconosciuto per tipo nativo (`soccer`, `football`, `futsal`, `team_sports`, ecc.)
 *    oppure per attivita personalizzate/copiate da "Altro" (`other`, `uncategorized`, `cardio`, ecc.)
 *    il cui titolo/descrizione contiene una delle keyword di `GARMIN_SOCCER_KEYWORDS`.
 *
 * @param {Object} act Oggetto da activitylist-service o activity-service
 * @return {{category: 'run'|'soccer'|'other', reason: string, typeKey: string}}
 */
function classifyGarminActivity(act) {
  const typeKey = getGarminActivityTypeKey(act);
  const parentTypeId = getGarminParentTypeId_(act);
  const title = String((act && (act.activityName || act.name)) || '').trim();
  const desc = String(
    (act && (act.description || (act.summaryDTO && act.summaryDTO.description))) || ''
  ).trim();

  const runningTypes = [
    'running',
    'trail_running',
    'treadmill_running',
    'track_running',
    'street_running',
    'virtual_run',
    'ultra_run',
    'obstacle_run',
    'indoor_running'
  ];

  // 1) Corsa
  if (
    runningTypes.indexOf(typeKey) !== -1 ||
    parentTypeId === 1 ||
    (/run/i.test(typeKey) && !/soccer|football|futsal/i.test(typeKey))
  ) {
    return {
      category: 'run',
      reason: 'typeKey=' + (typeKey || 'parentTypeId=1'),
      typeKey: typeKey || 'running'
    };
  }

  // 2) Calcio per tipo nativo Garmin
  const soccerTypes = [
    'soccer',
    'football',
    'futsal',
    'indoor_soccer',
    'beach_soccer',
    'team_sports'
  ];
  if (soccerTypes.indexOf(typeKey) !== -1 || /soccer|football|futsal/i.test(typeKey)) {
    return {
      category: 'soccer',
      reason: 'typeKey=' + typeKey,
      typeKey: typeKey
    };
  }

  // 3) Calcio per parole chiave configurabili (es. attivita personalizzate copiate da "Altro" / `other`)
  const keywords = getGarminSoccerKeywords();
  const haystack = (title + ' ' + desc + ' ' + typeKey).toLowerCase();
  for (let i = 0; i < keywords.length; i++) {
    const kw = keywords[i];
    if (kw && haystack.indexOf(kw) !== -1) {
      return {
        category: 'soccer',
        reason: 'keyword="' + kw + '" (typeKey=' + (typeKey || 'none') + ')',
        typeKey: typeKey || 'other'
      };
    }
  }

  return {
    category: 'other',
    reason: 'non-run e nessuna keyword calcio (typeKey=' + (typeKey || 'none') + ')',
    typeKey: typeKey || 'other'
  };
}

/* ============================================================================
 * 4. PARSING METRICHE GARMIN (CORSA, PARZIALI, CALCIO, ZONE FC, TRAINING EFFECT)
 * ============================================================================ */

/**
 * Legge il primo numero finito tra piu sorgenti (summaryDTO, detail, listItem).
 * @param {Array<Object>} sources
 * @param {Array<string>} keys
 * @return {number|null}
 */
function pickGarminNum_(sources, keys) {
  for (let s = 0; s < sources.length; s++) {
    const obj = sources[s];
    if (!obj || typeof obj !== 'object') continue;
    for (let k = 0; k < keys.length; k++) {
      const v = obj[keys[k]];
      if (v !== null && v !== undefined && v !== '' && typeof v !== 'boolean') {
        const n = Number(v);
        if (isFinite(n)) return n;
      }
    }
  }
  return null;
}

/**
 * Legge la prima stringa non vuota tra piu sorgenti.
 * @param {Array<Object>} sources
 * @param {Array<string>} keys
 * @return {string}
 */
function pickGarminStr_(sources, keys) {
  for (let s = 0; s < sources.length; s++) {
    const obj = sources[s];
    if (!obj || typeof obj !== 'object') continue;
    for (let k = 0; k < keys.length; k++) {
      const v = obj[keys[k]];
      if (v !== null && v !== undefined && String(v).trim() !== '') {
        return String(v).trim();
      }
    }
  }
  return '';
}

/**
 * Verifica se un oggetto Garmin contiene gia i campi inline `hrTimeInZone_1..5`.
 * @param {Object|null} obj
 * @return {boolean}
 */
function hasInlineHrZones_(obj) {
  if (!obj || typeof obj !== 'object') return false;
  const targets = [obj, obj.summaryDTO];
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (!t || typeof t !== 'object') continue;
    for (let z = 1; z <= 5; z++) {
      if (t['hrTimeInZone_' + z] !== undefined && t['hrTimeInZone_' + z] !== null) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Estrae i secondi trascorsi nelle 5 zone cardio (`hrTimeInZone_1..5` oppure risposta `/hrTimeInZones`).
 * @param {Object} bundle Output di getGarminActivityBundle()
 * @return {Array<{zone: number, seconds: number}>}
 */
function extractGarminHrZones(bundle) {
  const zonesMap = {};
  const detail = (bundle && bundle.detail) || {};
  const listItem = (bundle && bundle.listItem) || {};
  const sources = [detail.summaryDTO, detail, listItem];

  // 1) Campi inline hrTimeInZone_1..5
  for (let z = 1; z <= 5; z++) {
    const val = pickGarminNum_(sources, ['hrTimeInZone_' + z]);
    if (val !== null && val >= 0) {
      zonesMap[z] = val;
    }
  }

  // 2) Fallback / complemento da endpoint /hrTimeInZones
  if (Object.keys(zonesMap).length === 0 && bundle && Array.isArray(bundle.hrZones)) {
    for (let i = 0; i < bundle.hrZones.length; i++) {
      const entry = bundle.hrZones[i];
      if (!entry || typeof entry !== 'object') continue;
      const zNum = Number(entry.zoneNumber || entry.zone || i + 1);
      const secs = Number(entry.secsInZone !== undefined ? entry.secsInZone : entry.timeInZone);
      if (isFinite(zNum) && isFinite(secs) && secs >= 0) {
        zonesMap[zNum] = secs;
      }
    }
  }

  const out = [];
  for (let zn = 1; zn <= 5; zn++) {
    if (zonesMap[zn] !== undefined) {
      out.push({ zone: zn, seconds: Math.round(zonesMap[zn]) });
    }
  }
  return out;
}

/**
 * Formatta secondi come "mm:ss" per note compatte sulle zone FC.
 * @param {number} sec
 * @return {string}
 */
function formatSecCompact_(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m + ':' + String(r).padStart(2, '0');
}

/**
 * Formatta le zone FC in stringa leggibile (es. "Zone FC: Z1 2:10, Z2 12:05, Z3 25:30, Z4 8:00, Z5 0:45").
 * @param {Array<{zone: number, seconds: number}>} zones
 * @return {string}
 */
function formatGarminHrZonesNote_(zones) {
  if (!Array.isArray(zones) || zones.length === 0) return '';
  const hasAnyPositive = zones.some(function (z) {
    return z.seconds > 0;
  });
  if (!hasAnyPositive) return '';
  return (
    'Zone FC: ' +
    zones
      .map(function (z) {
        return 'Z' + z.zone + ' ' + formatSecCompact_(z.seconds);
      })
      .join(', ')
  );
}

/**
 * Normalizza la cadenza corsa Garmin in passi al minuto reali (SPM).
 * Alcuni campi Garmin (es. averageRunCadence in alcuni device/API) possono essere a meta passo (~88),
 * altri sono gia in SPM completi (~176).
 *
 * @param {number|null} rawCadence
 * @return {number|string}
 */
function normalizeGarminRunCadenceSpm(rawCadence) {
  if (rawCadence === null || rawCadence === undefined || rawCadence === '') return '';
  const val = Number(rawCadence);
  if (!isFinite(val) || val <= 0) return '';
  const spm = val < 130 ? val * 2 : val;
  return roundNumber(spm, 1);
}

/**
 * Costruisce la colonna `Note` unendo descrizione utente, Training Effect e zone cardio.
 * @param {Object} bundle
 * @param {Array<string>=} extraParts
 * @return {string}
 */
function buildGarminNotes_(bundle, extraParts) {
  const detail = (bundle && bundle.detail) || {};
  const listItem = (bundle && bundle.listItem) || {};
  const sources = [detail.summaryDTO, detail, listItem];

  const parts = [];
  const desc = pickGarminStr_(sources, ['description', 'comments'])
    .replace(/\r?\n+/g, ' ')
    .trim();
  if (desc) parts.push(desc);

  if (Array.isArray(extraParts)) {
    extraParts.forEach(function (p) {
      if (p) parts.push(p);
    });
  }

  const teAer = pickGarminNum_(sources, ['aerobicTrainingEffect', 'trainingEffect']);
  const teAnaer = pickGarminNum_(sources, ['anaerobicTrainingEffect']);
  const teLabel = pickGarminStr_(sources, ['trainingEffectLabel']);
  if (teAer !== null || teAnaer !== null) {
    let teText = 'TE ';
    if (teAer !== null) teText += 'Aer ' + roundNumber(teAer, 1);
    if (teAer !== null && teAnaer !== null) teText += ' / ';
    if (teAnaer !== null) teText += 'Anaer ' + roundNumber(teAnaer, 1);
    if (teLabel) teText += ' (' + teLabel + ')';
    parts.push(teText);
  }

  const zonesNote = formatGarminHrZonesNote_(extractGarminHrZones(bundle));
  if (zonesNote) parts.push(zonesNote);

  // Flag oggettivi dal file .fit (non alterano mai i valori grezzi)
  const fcThreshold = getIntProp(
    PROP_KEYS.FC_MAX_THRESHOLD,
    APP_CONFIG.DEFAULT_FC_MAX_THRESHOLD,
    120,
    240
  );
  const summaryMaxHr = pickGarminNum_(sources, ['maxHR', 'maxHeartRate']);
  const fitFlags = analyzeFitAnomalies(bundle && bundle.fit, {
    fcMaxThreshold: fcThreshold,
    summaryMaxHr: summaryMaxHr
  });
  for (let f = 0; f < fitFlags.length; f++) {
    parts.push(fitFlags[f]);
  }

  return parts.join(' | ');
}

/**
 * Costruisce la riga pronta per la scheda `Corsa` (17 colonne esatte, incluse `Feedback_Utente` e `Note_AI`) da un bundle Garmin.
 *
 * @param {Object} bundle Output di getGarminActivityBundle()
 * @param {string} csvCell Formula HYPERLINK o stringa vuota
 * @return {Array<*>}
 */
function buildGarminRunRow(bundle, csvCell) {
  const detail = bundle.detail || {};
  const listItem = bundle.listItem || {};
  const sources = [detail.summaryDTO, detail, listItem];

  const idAttivita = 'garmin_' + String(bundle.activityId);
  const startRaw = getGarminActivityStartRaw_(detail) || getGarminActivityStartRaw_(listItem);
  const title = pickGarminStr_(sources, ['activityName', 'name']) || 'Corsa Garmin';
  const typeKey = getGarminActivityTypeKey(detail) || getGarminActivityTypeKey(listItem) || 'running';

  const distM = pickGarminNum_(sources, ['distance']) || 0;
  const distKm = roundNumber(distM / 1000, 3);
  const durationSec = Math.round(pickGarminNum_(sources, ['duration']) || 0);
  const movingSec = Math.round(pickGarminNum_(sources, ['movingDuration']) || durationSec);
  const elapsedSec = Math.round(pickGarminNum_(sources, ['elapsedDuration']) || durationSec);
  const pace = formatPaceMinPerKm(movingSec > 0 ? movingSec : durationSec, distM);
  const elevGain = roundNumber(pickGarminNum_(sources, ['elevationGain', 'totalElevationGain']), 1);
  const hrAvg = roundNumber(pickGarminNum_(sources, ['averageHR', 'averageHeartRate']), 1);
  const hrMaxVal = pickGarminNum_(sources, ['maxHR', 'maxHeartRate']);
  const hrMax = hrMaxVal !== null ? Math.round(hrMaxVal) : '';

  const rawCadence = pickGarminNum_(sources, [
    'averageRunningCadenceInStepsPerMinute',
    'averageRunCadence',
    'averageCadence'
  ]);
  const cadenceSpm = normalizeGarminRunCadenceSpm(rawCadence);
  const note = buildGarminNotes_(bundle);

  return [
    idAttivita, // 1 ID_Attivita
    formatLocalDateTime(startRaw), // 2 Data_Ora
    title, // 3 Titolo
    typeKey, // 4 Tipo
    'Garmin', // 5 Fonte
    distKm, // 6 Distanza_km
    movingSec, // 7 Tempo_Movimento_sec
    elapsedSec, // 8 Tempo_Totale_sec
    pace, // 9 Passo_Medio
    elevGain, // 10 Dislivello_m
    hrAvg, // 11 FC_Media
    hrMax, // 12 FC_Max
    cadenceSpm, // 13 Cadenza_Media
    note, // 14 Note
    csvCell || '', // 15 File_CSV
    '', // 16 Feedback_Utente (vuota per nuove attivita; preservata sulle righe esistenti)
    '' // 17 Note_AI (vuota per nuove attivita; preservata sulle righe esistenti)
  ];
}

/**
 * Converte un singolo oggetto lap/split Garmin in una riga per `Parziali_Corsa` (11 colonne).
 * @param {string} idAttivita
 * @param {string} dateStr
 * @param {'lap'|'split_km'} tipoParziale
 * @param {number} index
 * @param {Object} item
 * @return {Array<*>}
 */
function buildSingleGarminSplitRow_(idAttivita, dateStr, tipoParziale, index, item) {
  const distM = pickGarminNum_([item], ['distance', 'totalDistance']) || 0;
  const durationSec = Math.round(pickGarminNum_([item], ['duration', 'totalElapsedTime']) || 0);
  const movingSec = Math.round(
    pickGarminNum_([item], ['movingDuration', 'totalMovingTime']) || durationSec
  );
  const elapsedSec = Math.round(
    pickGarminNum_([item], ['elapsedDuration', 'totalElapsedTime']) || durationSec
  );
  const pace = formatPaceMinPerKm(movingSec > 0 ? movingSec : durationSec, distM);
  const hrAvg = roundNumber(pickGarminNum_([item], ['averageHR', 'avgHeartRate']), 1);
  const hrMaxVal = pickGarminNum_([item], ['maxHR', 'maxHeartRate']);
  const hrMax = hrMaxVal !== null ? Math.round(hrMaxVal) : '';
  const elev = roundNumber(pickGarminNum_([item], ['elevationGain', 'totalElevationGain']), 1);

  return [
    idAttivita, // 1 ID_Attivita
    dateStr, // 2 Data
    tipoParziale, // 3 Tipo_Parziale
    index, // 4 Indice
    roundNumber(distM, 1), // 5 Distanza_m
    movingSec, // 6 Tempo_Movimento_sec
    elapsedSec, // 7 Tempo_Totale_sec
    pace, // 8 Passo
    hrAvg, // 9 FC_Media
    hrMax, // 10 FC_Max
    elev // 11 Dislivello_m
  ];
}

/**
 * Calcola il passo al km ("mm:ss") a partire dalla velocita media in m/s.
 * @param {number|null} speedMs
 * @return {string}
 */
function formatPaceFromSpeedMs_(speedMs) {
  if (speedMs === null || speedMs === undefined || !isFinite(speedMs) || speedMs <= 0) return '';
  const secPerKm = Math.round(1000 / Number(speedMs));
  if (!isFinite(secPerKm) || secPerKm <= 0) return '';
  const mins = Math.floor(secPerKm / 60);
  const secs = secPerKm % 60;
  return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
}

/**
 * Converte un singolo messaggio FIT `lap` (global msg num 19) in riga `Parziali_Corsa` (11 colonne).
 * @param {string} idAttivita
 * @param {string} dateStr
 * @param {number} index
 * @param {Object} lap
 * @return {Array<*>}
 */
function buildFitLapSplitRow_(idAttivita, dateStr, index, lap) {
  const distM = lap.distance_m !== null && lap.distance_m !== undefined ? Number(lap.distance_m) : 0;
  const timerSec =
    lap.total_timer_time_sec !== null && lap.total_timer_time_sec !== undefined
      ? Math.round(Number(lap.total_timer_time_sec))
      : 0;
  const elapsedSec =
    lap.total_elapsed_time_sec !== null && lap.total_elapsed_time_sec !== undefined
      ? Math.round(Number(lap.total_elapsed_time_sec))
      : timerSec;
  const pace =
    formatPaceFromSpeedMs_(lap.avg_speed_ms) ||
    formatPaceMinPerKm(timerSec > 0 ? timerSec : elapsedSec, distM);
  const hrAvg = lap.avg_heart_rate !== null && lap.avg_heart_rate !== undefined ? roundNumber(lap.avg_heart_rate, 1) : '';
  const hrMax = lap.max_heart_rate !== null && lap.max_heart_rate !== undefined ? Math.round(Number(lap.max_heart_rate)) : '';
  const ascent = lap.total_ascent_m !== null && lap.total_ascent_m !== undefined ? roundNumber(lap.total_ascent_m, 1) : '';

  return [
    idAttivita, // 1 ID_Attivita
    dateStr, // 2 Data
    'lap', // 3 Tipo_Parziale
    index, // 4 Indice
    roundNumber(distM, 1), // 5 Distanza_m
    timerSec, // 6 Tempo_Movimento_sec
    elapsedSec, // 7 Tempo_Totale_sec
    pace, // 8 Passo
    hrAvg, // 9 FC_Media
    hrMax, // 10 FC_Max
    ascent // 11 Dislivello_m
  ];
}

/**
 * Estrae tutte le righe `Parziali_Corsa` dai messaggi `lap` (19) del file `.fit` ufficiale;
 * in caso di fallback (FIT non disponibile), usa `detail.splitSummaries`.
 *
 * @param {Object} bundle Output di getGarminActivityBundle()
 * @return {Array<Array<*>>}
 */
function buildGarminRunSplitRows(bundle) {
  const rows = [];
  const detail = bundle.detail || {};
  const listItem = bundle.listItem || {};
  const idAttivita = 'garmin_' + String(bundle.activityId);
  const startRaw = getGarminActivityStartRaw_(detail) || getGarminActivityStartRaw_(listItem);
  const dateStr = formatLocalDate(startRaw);

  // 1) Fonte primaria: messaggi FIT `lap` (global msg num 19)
  const fitLaps = bundle.fit && bundle.fit.ok && Array.isArray(bundle.fit.laps) ? bundle.fit.laps : [];
  if (fitLaps.length > 0) {
    for (let i = 0; i < fitLaps.length; i++) {
      const lap = fitLaps[i];
      rows.push(buildFitLapSplitRow_(idAttivita, dateStr, i + 1, lap));
    }
    return rows;
  }

  // 2) Fallback: detail.splitSummaries da /activity-service/activity/{id}
  if (Array.isArray(detail.splitSummaries) && detail.splitSummaries.length > 0) {
    for (let k = 0; k < detail.splitSummaries.length; k++) {
      const ss = detail.splitSummaries[k];
      if (!ss || (Number(ss.distance) || 0) <= 0) continue;
      rows.push(buildSingleGarminSplitRow_(idAttivita, dateStr, 'lap', k + 1, ss));
    }
  }

  return rows;
}

/**
 * Costruisce la riga pronta per la scheda `Calcio` (22 colonne esatte) da un'attivita Garmin.
 * Le colonne di fasce velocita specifiche di Footbar restano vuote (`''`).
 *
 * @param {Object} bundle Output di getGarminActivityBundle()
 * @param {string} csvCell Formula HYPERLINK o stringa vuota
 * @return {Array<*>}
 */
function buildGarminSoccerRow(bundle, csvCell) {
  const detail = bundle.detail || {};
  const listItem = bundle.listItem || {};
  const sources = [detail.summaryDTO, detail, listItem];

  const idAttivita = 'garmin_' + String(bundle.activityId);
  const startRaw = getGarminActivityStartRaw_(detail) || getGarminActivityStartRaw_(listItem);
  const title = pickGarminStr_(sources, ['activityName', 'name']) || 'Calcio Garmin';
  const typeKey = getGarminActivityTypeKey(detail) || getGarminActivityTypeKey(listItem) || 'other';

  const durationSec = pickGarminNum_(sources, ['duration']) || 0;
  const elapsedSec = pickGarminNum_(sources, ['elapsedDuration']) || durationSec;
  const movingSec = pickGarminNum_(sources, ['movingDuration']) || 0;

  const durataMin =
    durationSec > 0
      ? roundNumber(durationSec / 60, 2)
      : elapsedSec > 0
        ? roundNumber(elapsedSec / 60, 2)
        : '';
  const distM = roundNumber(pickGarminNum_(sources, ['distance']), 1);
  const activePct =
    elapsedSec > 0 && movingSec > 0
      ? roundNumber(Math.min(100, (movingSec / elapsedSec) * 100), 1)
      : '';

  const maxSpeedMs = pickGarminNum_(sources, ['maxSpeed']);
  const maxSpeedKmh = maxSpeedMs !== null && maxSpeedMs > 0 ? roundNumber(maxSpeedMs * 3.6, 2) : '';

  const hrAvg = roundNumber(pickGarminNum_(sources, ['averageHR', 'averageHeartRate']), 1);
  const hrMaxVal = pickGarminNum_(sources, ['maxHR', 'maxHeartRate']);
  const hrMax = hrMaxVal !== null ? Math.round(hrMaxVal) : '';

  const extraNote = [];
  if (typeKey) extraNote.push('Tipo Garmin: ' + typeKey);
  if (movingSec > 0) extraNote.push('Movimento: ' + roundNumber(movingSec / 60, 1) + ' min');
  const note = buildGarminNotes_(bundle, extraNote);

  return [
    idAttivita, // 1 ID_Attivita
    formatLocalDateTime(startRaw), // 2 Data_Ora
    title, // 3 Titolo
    'Garmin', // 4 Fonte
    durataMin, // 5 Durata_min
    distM, // 6 Distanza_m
    activePct, // 7 Tempo_Attivo_pct
    '', // 8 Camminata_m (solo Footbar)
    '', // 9 Camminata_pct
    '', // 10 Corsa_m
    '', // 11 Corsa_pct
    '', // 12 Alta_Intensita_m
    '', // 13 Alta_Intensita_pct
    '', // 14 Sprint_m
    '', // 15 Sprint_pct
    '', // 16 HSR_Plus_m
    '', // 17 Numero_Sprint
    maxSpeedKmh, // 18 Velocita_Max_kmh
    hrAvg, // 19 FC_Media
    hrMax, // 20 FC_Max
    note, // 21 Note
    csvCell || '', // 22 File_CSV
    '', // 23 Feedback_Utente (vuota per nuove attivita; preservata sulle righe esistenti)
    '' // 24 Note_AI (vuota per nuove attivita; preservata sulle righe esistenti)
  ];
}

/* ============================================================================
 * 5. MODALITA DEBUG GARMIN (`Debug_Garmin_JSON` + `&action=debug_garmin`)
 * ============================================================================ */

/**
 * Elenca le ultime attivita Garmin con la relativa classificazione (Corsa / Calcio / Altro).
 * Utile per tarare `GARMIN_SOCCER_KEYWORDS` prima del primo backfill.
 *
 * @param {number=} limit Numero massimo attivita da elencare (default 15)
 * @return {Array<Object>}
 */
function debugListGarminActivities(limit) {
  const startInfo = getSyncStartDateInfo();
  const res = garminApiGetWithMeta_(APP_CONFIG.GARMIN.ACTIVITY_LIST_PATH, {
    start: 0,
    limit: limit || 15,
    startDate: startInfo.dateStr
  });
  const list = Array.isArray(res.data) ? res.data : [];
  const compact = list.map(function (a) {
    const cls = classifyGarminActivity(a);
    return {
      activityId: a.activityId,
      startTimeLocal: getGarminActivityStartRaw_(a),
      activityName: a.activityName || '',
      typeKey: cls.typeKey,
      classification: cls.category,
      reason: cls.reason,
      distance_m: a.distance || 0
    };
  });
  Logger.log('=== DEBUG GARMIN ACTIVITY LIST (' + compact.length + ') ===');
  Logger.log(JSON.stringify(compact, null, 2));
  return compact;
}

/**
 * Modalita DEBUG: ispeziona il JSON grezzo e il file `.fit` di UNA singola attivita Garmin
 * (stato download FIT, numero lap/record estratti, anteprima primi 3 lap, classificazione e mappatura)
 * nella scheda `Debug_Garmin_JSON`.
 *
 * @param {string|number=} activityIdOptional Se omesso ispeziona l'attivita piu recente dal SYNC_START_DATE.
 * @return {Object}
 */
function debugInspectGarminActivity(activityIdOptional) {
  let targetId = activityIdOptional
    ? String(activityIdOptional).replace(/^garmin_/i, '').trim()
    : '';
  let listItem = null;

  if (!targetId) {
    const startInfo = getSyncStartDateInfo();
    const listRes = garminApiGetWithMeta_(APP_CONFIG.GARMIN.ACTIVITY_LIST_PATH, {
      start: 0,
      limit: 5,
      startDate: startInfo.dateStr
    });
    const list = Array.isArray(listRes.data) ? listRes.data : [];
    if (list.length === 0) {
      throw new Error(
        'Nessuna attivita Garmin trovata a partire dal ' +
          startInfo.dateStr +
          '. Passa un activityId esplicito o modifica SYNC_START_DATE.'
      );
    }
    listItem = list[0];
    targetId = String(listItem.activityId);
  }

  const bundle = getGarminActivityBundle(targetId, listItem, { includeFit: true });
  const cls = classifyGarminActivity(
    bundle.detail && (bundle.detail.activityName || bundle.detail.activityTypeDTO)
      ? bundle.detail
      : listItem || bundle.detail
  );
  const hrZones = extractGarminHrZones(bundle);
  const splitRows = buildGarminRunSplitRows(bundle);

  const mappedColumns = {};
  if (cls.category === 'run') {
    const runRow = buildGarminRunRow(bundle, '');
    for (let i = 0; i < APP_CONFIG.HEADERS.CORSA.length; i++) {
      mappedColumns[APP_CONFIG.HEADERS.CORSA[i]] = runRow[i];
    }
  } else {
    const soccerRow = buildGarminSoccerRow(bundle, '');
    for (let j = 0; j < APP_CONFIG.HEADERS.CALCIO.length; j++) {
      mappedColumns[APP_CONFIG.HEADERS.CALCIO[j]] = soccerRow[j];
    }
  }

  const fit = bundle.fit || {
    ok: false,
    status: 'N/A',
    fitFileName: '',
    byteLength: 0,
    laps: [],
    records: [],
    error: ''
  };

  const fcThreshold = getIntProp(
    PROP_KEYS.FC_MAX_THRESHOLD,
    APP_CONFIG.DEFAULT_FC_MAX_THRESHOLD,
    120,
    240
  );
  const debugSummaryMaxHr = pickGarminNum_(
    [bundle.detail && bundle.detail.summaryDTO, bundle.detail, listItem],
    ['maxHR', 'maxHeartRate']
  );
  const fitFlags = analyzeFitAnomalies(bundle.fit, {
    fcMaxThreshold: fcThreshold,
    summaryMaxHr: debugSummaryMaxHr
  });

  const report = {
    activityId: targetId,
    inspectedAt: formatLocalDateTime(new Date()),
    classification: cls,
    endpointStatuses: bundle.endpointStatuses,
    fitSummary: {
      downloadStatus: fit.status,
      parsedOk: Boolean(fit.ok),
      fileName: fit.fitFileName || '',
      byteLength: fit.byteLength || 0,
      lapsCount: fit.laps ? fit.laps.length : 0,
      recordsCount: fit.records ? fit.records.length : 0,
      flags: fitFlags,
      error: fit.error || ''
    },
    fitFirst3Laps: (fit.laps || []).slice(0, 3),
    fitFirst3Records: (fit.records || []).slice(0, 3),
    hrZones: hrZones,
    splitsExtractedCount: splitRows.length,
    sampleSplitRows: splitRows.slice(0, 3),
    rawDetailTopLevelKeys: Object.keys(bundle.detail || {}),
    summaryDtoKeys: bundle.detail && bundle.detail.summaryDTO ? Object.keys(bundle.detail.summaryDTO) : [],
    mappedTargetSheet: cls.category === 'run' ? APP_CONFIG.SHEETS.CORSA : APP_CONFIG.SHEETS.CALCIO,
    mappedColumns: mappedColumns,
    rawListItem: listItem,
    rawDetail: bundle.detail
  };

  Logger.log('=== DEBUG GARMIN ATTIVITA ' + targetId + ' ===');
  Logger.log('Classificazione: ' + JSON.stringify(cls));
  Logger.log('Stato endpoint: ' + JSON.stringify(bundle.endpointStatuses));
  Logger.log('Riepilogo FIT: ' + JSON.stringify(report.fitSummary));
  Logger.log('Primi 3 lap FIT: ' + JSON.stringify(report.fitFirst3Laps, null, 2));
  Logger.log('Mappatura colonne (' + report.mappedTargetSheet + '):\n' + JSON.stringify(mappedColumns, null, 2));

  try {
    writeGarminDebugSheet(report);
  } catch (e) {
    Logger.log('Nota: impossibile scrivere scheda Debug_Garmin_JSON: ' + e.message);
  }

  return report;
}
