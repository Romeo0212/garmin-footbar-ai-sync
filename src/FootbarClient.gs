/**
 * FootbarClient.gs
 * Client OAuth 2.0 e API v2 ufficiali Footbar (api.footbar.com / link.footbar.com).
 *
 * Allineato al link ufficiale di consenso della dashboard sviluppatori Footbar:
 *   https://link.footbar.com/service-consent/?client_id=...&redirect_uri=...&response_type=code&scope=read
 * Supporta opzionalmente PKCE S256 (tramite Script Property FOOTBAR_USE_PKCE=true) e state CSRF.
 *
 * Progettato per il piano gratuito Discovery (100 richieste/settimana):
 * - Usa /v2/session/list/ paginato (20 sessioni per chiamata) per elencare gli ID.
 * - Chiama /v2/session/detail/?id=<id> SOLO per sessioni non ancora presenti in `Calcio`.
 * - Parser tollerante per variazioni di schema tra versioni API Footbar.
 * - Estrae SOLO metriche di corsa e carico fisico (esclude tocchi, passaggi, tiri, statistiche tecniche).
 * - Include modalita di debug per ispezionare il JSON grezzo di una singola sessione.
 */

/**
 * Genera l'URL ufficiale di consenso OAuth 2.0 Footbar (`https://link.footbar.com/service-consent/`)
 * assicurando che `redirect_uri` corrisponda esattamente a `WEBAPP_URL` (`/exec`).
 * Salva state (ed eventuale PKCE code_verifier se FOOTBAR_USE_PKCE=true) in Script Properties per 15 minuti.
 *
 * @param {string=} redirectUriOverride
 * @return {{authUrl: string, redirectUri: string, state: string, usePkce: boolean}}
 */
function getFootbarAuthUrl(redirectUriOverride) {
  const clientId = getProp(PROP_KEYS.FOOTBAR_CLIENT_ID);
  if (!clientId) {
    throw new Error('FOOTBAR_CLIENT_ID mancante nelle Script Properties.');
  }

  const webAppUrl = getProp(PROP_KEYS.WEBAPP_URL);
  const redirectUri = String(redirectUriOverride || webAppUrl || 'http://localhost').trim();
  const scope = getProp(PROP_KEYS.FOOTBAR_SCOPE, APP_CONFIG.DEFAULT_FOOTBAR_SCOPE);
  const usePkce = getBoolProp(PROP_KEYS.FOOTBAR_USE_PKCE, APP_CONFIG.DEFAULT_FOOTBAR_USE_PKCE);

  const state = generateSecureRandomToken(32);
  let codeVerifier = '';

  const queryParams = {
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scope,
    state: state
  };

  if (usePkce) {
    codeVerifier = generateSecureRandomToken(64);
    queryParams.code_challenge = computePkceChallengeS256(codeVerifier);
    queryParams.code_challenge_method = 'S256';
  }

  saveFootbarOAuthPendingState({
    state: state,
    codeVerifier: codeVerifier,
    redirectUri: redirectUri
  });

  const baseAuthUrl = APP_CONFIG.FOOTBAR.CONSENT_URL;
  const authUrl = baseAuthUrl + '?' + buildQueryString(queryParams);
  Logger.log('=== AUTORIZZAZIONE FOOTBAR (OAuth 2.0) ===');
  Logger.log('Endpoint consenso: ' + baseAuthUrl);
  Logger.log('Redirect URI esatto: ' + redirectUri);
  Logger.log('Scope: ' + scope + ' | PKCE: ' + usePkce);
  Logger.log('Apri questo URL nel browser entro 15 minuti:\n' + authUrl);

  return {
    authUrl: authUrl,
    redirectUri: redirectUri,
    state: state,
    usePkce: usePkce
  };
}

/**
 * Scambia il codice OAuth Footbar con access_token e refresh_token tramite /oauth/token/.
 * Invia `code_verifier` solo se l'autorizzazione e stata avviata con PKCE (`FOOTBAR_USE_PKCE=true`).
 *
 * @param {string} code
 * @param {{codeVerifier?: string, redirectUri?: string}=} pendingOverride
 * @return {{scope: string, expiresAt: number}}
 */
function exchangeFootbarCode(code, pendingOverride) {
  const clientId = getProp(PROP_KEYS.FOOTBAR_CLIENT_ID);
  const clientSecret = getProp(PROP_KEYS.FOOTBAR_CLIENT_SECRET);
  if (!clientId || !clientSecret) {
    throw new Error('FOOTBAR_CLIENT_ID o FOOTBAR_CLIENT_SECRET mancanti nelle Script Properties.');
  }
  if (!code || String(code).trim() === '') {
    throw new Error('Codice OAuth Footbar vuoto.');
  }

  const pending = pendingOverride || getFootbarOAuthPendingState() || {};
  const redirectUri = String(
    pending.redirectUri || getProp(PROP_KEYS.WEBAPP_URL) || 'http://localhost'
  ).trim();
  const codeVerifier = pending.codeVerifier || '';

  const payload = {
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code: String(code).trim(),
    redirect_uri: redirectUri
  };
  if (codeVerifier) {
    payload.code_verifier = codeVerifier;
  }

  const response = UrlFetchApp.fetch(APP_CONFIG.FOOTBAR.TOKEN_URL, {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: payload,
    muteHttpExceptions: true
  });

  const status = response.getResponseCode();
  const bodyText = response.getContentText();
  if (status < 200 || status >= 300) {
    let hint = '';
    if (/code_verifier|pkce|challenge/i.test(bodyText)) {
      hint =
        ' Suggerimento: prova a invertire la Script Property FOOTBAR_USE_PKCE (true/false) e ripetere Autorizza Footbar.';
    } else if (/redirect_uri/i.test(bodyText)) {
      hint =
        ' Suggerimento: verifica che WEBAPP_URL (' +
        redirectUri +
        ') coincida carattere per carattere con il Redirect URI registrato su developers.footbar.com.';
    }
    throw new Error('Errore scambio token Footbar (HTTP ' + status + '): ' + bodyText + hint);
  }

  const data = JSON.parse(bodyText);
  if (!data.access_token) {
    throw new Error('Risposta token Footbar incompleta: access_token mancante.');
  }

  const expiresIn = Number(data.expires_in) || 3600;
  const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;

  const propsToSave = {};
  propsToSave[PROP_KEYS.FOOTBAR_ACCESS_TOKEN] = data.access_token;
  if (data.refresh_token) {
    propsToSave[PROP_KEYS.FOOTBAR_REFRESH_TOKEN] = data.refresh_token;
  }
  propsToSave[PROP_KEYS.FOOTBAR_TOKEN_EXPIRES_AT] = String(expiresAt);
  setProps(propsToSave);
  deleteProp(PROP_KEYS.OAUTH_PENDING_FOOTBAR);

  Logger.log('Footbar autorizzato con successo! Scadenza access token: ' + new Date(expiresAt * 1000));
  return {
    scope: data.scope || '',
    expiresAt: expiresAt
  };
}

/**
 * Helper manuale da lanciare dall'editor Apps Script se usi redirect_uri = http://localhost.
 * Nota: usa il code_verifier generato dall'ultima chiamata a getFootbarAuthUrl() entro 15 min.
 * @param {string} code
 */
function completeFootbarAuth(code) {
  return exchangeFootbarCode(code);
}

/**
 * Restituisce un access token Footbar valido, rinnovandolo automaticamente tramite refresh_token.
 * @param {boolean=} forceRefresh
 * @return {string}
 */
function getFootbarAccessToken(forceRefresh) {
  const accessToken = getProp(PROP_KEYS.FOOTBAR_ACCESS_TOKEN);
  const expiresAt = parseInt(getProp(PROP_KEYS.FOOTBAR_TOKEN_EXPIRES_AT, '0'), 10);
  const nowSec = Math.floor(Date.now() / 1000);

  if (!forceRefresh && accessToken && expiresAt > nowSec + APP_CONFIG.TOKEN_REFRESH_MARGIN_SEC) {
    return accessToken;
  }

  const clientId = getProp(PROP_KEYS.FOOTBAR_CLIENT_ID);
  const clientSecret = getProp(PROP_KEYS.FOOTBAR_CLIENT_SECRET);
  const refreshToken = getProp(PROP_KEYS.FOOTBAR_REFRESH_TOKEN);

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Footbar non ancora autorizzato. Configura FOOTBAR_CLIENT_ID/SECRET ed esegui la procedura OAuth Footbar.'
    );
  }

  const response = UrlFetchApp.fetch(APP_CONFIG.FOOTBAR.TOKEN_URL, {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: {
      grant_type: 'refresh_token',
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken
    },
    muteHttpExceptions: true
  });

  const status = response.getResponseCode();
  const bodyText = response.getContentText();
  if (status === 429 || status === 503) {
    const retryAfter = getHeaderIgnoreCase(response.getAllHeaders(), 'Retry-After');
    throw createRateLimitError(
      'Footbar',
      status,
      'Footbar Rate Limit (HTTP ' +
        status +
        ') durante refresh token.' +
        (retryAfter ? ' Retry-After: ' + retryAfter + 's.' : '')
    );
  }
  if (status < 200 || status >= 300) {
    throw new Error('Errore refresh token Footbar (HTTP ' + status + '): ' + bodyText);
  }

  const data = JSON.parse(bodyText);
  const expiresIn = Number(data.expires_in) || 3600;
  const newExpiresAt = Math.floor(Date.now() / 1000) + expiresIn;

  const propsToSave = {};
  propsToSave[PROP_KEYS.FOOTBAR_ACCESS_TOKEN] = data.access_token;
  if (data.refresh_token) {
    propsToSave[PROP_KEYS.FOOTBAR_REFRESH_TOKEN] = data.refresh_token;
  }
  propsToSave[PROP_KEYS.FOOTBAR_TOKEN_EXPIRES_AT] = String(newExpiresAt);
  setProps(propsToSave);

  return data.access_token;
}

/**
 * Registra il timestamp (epoch ms) di una chiamata HTTP effettiva verso le API Footbar
 * in Script Properties (`FOOTBAR_API_CALL_TIMESTAMPS`), ripulendo quelli piu vecchi di 7 giorni.
 * @param {number=} nowMs Timestamp opzionale per test locali
 * @return {number} Numero totale chiamate negli ultimi 7 giorni dopo la registrazione
 */
function recordFootbarApiCall_(nowMs) {
  const now = typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : Date.now();
  const cutoff = now - 7 * 86400 * 1000;
  let arr = [];
  const raw = getProp(PROP_KEYS.FOOTBAR_API_CALL_TIMESTAMPS, '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        arr = parsed.filter(function (ts) {
          return typeof ts === 'number' && isFinite(ts) && ts >= cutoff;
        });
      }
    } catch (e) {
      arr = [];
    }
  }
  arr.push(now);
  try {
    setProp(PROP_KEYS.FOOTBAR_API_CALL_TIMESTAMPS, JSON.stringify(arr));
  } catch (e) {
    // Non bloccare il sync se Script Properties e temporaneamente non scrivibile
  }
  return arr.length;
}

/**
 * Restituisce il conteggio delle chiamate HTTP Footbar negli ultimi 7 giorni su 100 (piano Discovery).
 * Ripulisce anche eventuali timestamp scaduti (> 7 gg).
 *
 * @param {number=} nowMs Timestamp opzionale per test locali
 * @return {{count: number, limit: number, level: 'ok'|'yellow'|'red'}}
 */
function getFootbarWeeklyCallStats(nowMs) {
  const now = typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : Date.now();
  const cutoff = now - 7 * 86400 * 1000;
  const raw = getProp(PROP_KEYS.FOOTBAR_API_CALL_TIMESTAMPS, '');
  let arr = [];
  let hadExpired = false;

  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (let i = 0; i < parsed.length; i++) {
          const ts = parsed[i];
          if (typeof ts === 'number' && isFinite(ts) && ts >= cutoff) {
            arr.push(ts);
          } else {
            hadExpired = true;
          }
        }
      }
    } catch (e) {
      arr = [];
    }
  }

  if (hadExpired) {
    try {
      if (arr.length > 0) {
        setProp(PROP_KEYS.FOOTBAR_API_CALL_TIMESTAMPS, JSON.stringify(arr));
      } else {
        deleteProp(PROP_KEYS.FOOTBAR_API_CALL_TIMESTAMPS);
      }
    } catch (e) {
      // Ignora
    }
  }

  const count = arr.length;
  const limit = APP_CONFIG.FOOTBAR_WEEKLY_LIMIT;
  let level = 'ok';
  if (count >= 90) level = 'red';
  else if (count >= 70) level = 'yellow';

  return {
    count: count,
    limit: limit,
    level: level
  };
}

/**
 * Esegue una GET autenticata verso Footbar API (accetta sia path relativo sia URL assoluto `next`).
 * Registra ogni chiamata HTTP nel contatore 7 giorni per il piano Discovery (100 req/settimana).
 * Gestisce 401 (1 refresh + retry) e 429/503 (RateLimitError con Retry-After).
 *
 * @param {string} urlOrPath
 * @param {Object=} params
 * @return {Object}
 */
function footbarApiGet_(urlOrPath, params) {
  let url = /^https?:\/\//i.test(urlOrPath)
    ? urlOrPath
    : APP_CONFIG.FOOTBAR.API_BASE + urlOrPath;

  if (params && Object.keys(params).length > 0) {
    const qs = buildQueryString(params);
    if (qs) {
      url += (url.indexOf('?') === -1 ? '?' : '&') + qs;
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const token = getFootbarAccessToken(attempt === 1);
    const response = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json'
      },
      muteHttpExceptions: true
    });
    recordFootbarApiCall_();

    const status = response.getResponseCode();
    const headers = response.getAllHeaders();
    const bodyText = response.getContentText();

    if (status === 401 && attempt === 0) {
      Logger.log('Footbar HTTP 401: forzo refresh token e ritento...');
      continue;
    }

    if (status === 429 || status === 503) {
      const retryAfter = getHeaderIgnoreCase(headers, 'Retry-After');
      const msg =
        'Footbar Rate Limit / quota temporanea raggiunta (HTTP ' +
        status +
        ').' +
        (retryAfter ? ' Retry-After: ' + retryAfter + 's.' : '') +
        ' Attendi prima di rilanciare manualmente il sync.';
      throw createRateLimitError('Footbar', status, msg, { retryAfter: retryAfter });
    }

    if (status < 200 || status >= 300) {
      throw new Error('Errore Footbar API GET ' + url + ' (HTTP ' + status + '): ' + bodyText);
    }

    return JSON.parse(bodyText);
  }

  throw new Error('Errore inatteso autenticazione Footbar su ' + url);
}

/**
 * Recupera l'elenco delle sessioni Footbar a partire da startDateIso tramite /v2/session/list/.
 * Consuma 1 sola chiamata API ogni 20 sessioni (parsimonioso per piano Discovery).
 * NON chiama mai /v2/session/detail/.
 *
 * @param {string} startDateIso Timestamp ISO UTC (es. '2026-01-01T00:00:00Z')
 * @param {number=} maxPages Limite di sicurezza pagine (default 20 = 400 sessioni)
 * @return {{sessions: Array<Object>, apiCalls: number}}
 */
function listFootbarSessionsSince(startDateIso, maxPages) {
  const pageCap = maxPages || 20;
  const sessions = [];
  let apiCalls = 0;

  let nextUrl = APP_CONFIG.FOOTBAR.SESSION_LIST_PATH;
  let params = { start_date_after: startDateIso };

  for (let page = 0; page < pageCap && nextUrl; page++) {
    const data = footbarApiGet_(nextUrl, params);
    apiCalls++;

    // Tollerante: supporta sia risposta paginata DRF { results, next } sia array diretto
    const batch = Array.isArray(data)
      ? data
      : Array.isArray(data.results)
        ? data.results
        : Array.isArray(data.sessions)
          ? data.sessions
          : [];

    for (let i = 0; i < batch.length; i++) {
      sessions.push(batch[i]);
    }

    // L'URL `next` restituito da Footbar contiene gia i query params originali
    nextUrl = !Array.isArray(data) && data.next ? String(data.next) : null;
    params = null;
  }

  // Ordina cronologicamente (dal piu vecchio al piu recente)
  sessions.sort(function (a, b) {
    const ta = new Date(a.start_date || a.startDate || 0).getTime();
    const tb = new Date(b.start_date || b.startDate || 0).getTime();
    return ta - tb;
  });

  return {
    sessions: sessions,
    apiCalls: apiCalls
  };
}

/**
 * Spacchetta la risposta di `/v2/session/detail/?id=<id>` che Footbar API v2 avvolge
 * in una busta DRF paginata `{ count, next, previous, results: [ { ... } ] }`.
 *
 * @param {Object|Array|null} raw
 * @return {Object}
 */
function unwrapFootbarSessionDetail_(raw) {
  if (!raw || typeof raw !== 'object') return {};
  if (
    Array.isArray(raw.results) &&
    raw.results.length > 0 &&
    raw.results[0] &&
    typeof raw.results[0] === 'object'
  ) {
    return raw.results[0];
  }
  if (Array.isArray(raw) && raw.length > 0 && raw[0] && typeof raw[0] === 'object') {
    return raw[0];
  }
  return raw;
}

/**
 * Scarica il dettaglio di una singola sessione Footbar: GET /v2/session/detail/?id=<id>.
 * Spacchetta automaticamente la busta `{ count, next, previous, results: [ ... ] }`.
 * Chiamare SOLO dopo aver verificato che `footbar_<id>` non esista gia sullo Sheet!
 *
 * @param {string|number} sessionId
 * @return {Object} Oggetto sessione reale (spacchettato da `results[0]`)
 */
function getFootbarSessionDetail(sessionId) {
  const raw = footbarApiGet_(APP_CONFIG.FOOTBAR.SESSION_DETAIL_PATH, {
    id: String(sessionId)
  });
  if (raw && Array.isArray(raw.results) && raw.results.length === 0) {
    throw new Error('Sessione Footbar #' + sessionId + ' non trovata (results vuoto).');
  }
  return unwrapFootbarSessionDetail_(raw);
}

/* ============================================================================
 * PARSER TOLLERANTE FOOTBAR (SOLO CORSA & CARICO FISICO - NO STAT TECNICHE)
 * ============================================================================ */

/**
 * Legge un percorso annidato (es. "speed_zones.walk_distance") da un oggetto.
 * @param {Object} obj
 * @param {string} path
 * @return {*}
 */
function getNestedValue_(obj, path) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, path)) {
    return obj[path];
  }
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length; i++) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return undefined;
    }
    cur = cur[parts[i]];
  }
  return cur;
}

/**
 * Restituisce il primo numero finito trovato tra una lista di percorsi candidati.
 * @param {Object} obj
 * @param {Array<string>} paths
 * @return {{value: number|null, matchedKey: string|null}}
 */
function pickFirstNumber_(obj, paths) {
  for (let i = 0; i < paths.length; i++) {
    const val = getNestedValue_(obj, paths[i]);
    if (val !== null && val !== undefined && val !== '' && typeof val !== 'boolean') {
      const n = Number(val);
      if (isFinite(n)) {
        return { value: n, matchedKey: paths[i] };
      }
    }
  }
  return { value: null, matchedKey: null };
}

/**
 * Restituisce la prima stringa non vuota trovata tra una lista di percorsi candidati.
 * @param {Object} obj
 * @param {Array<string>} paths
 * @return {string}
 */
function pickFirstString_(obj, paths) {
  for (let i = 0; i < paths.length; i++) {
    const val = getNestedValue_(obj, paths[i]);
    if (val !== null && val !== undefined && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return '';
}

/**
 * Converte un rapporto 0..1 oppure una percentuale 0..100 in percentuale 0..100.
 * @param {number|null} val
 * @return {number|null}
 */
function normalizeRatioOrPct_(val) {
  if (val === null || val === undefined || !isFinite(val)) return null;
  if (val >= 0 && val <= 1) {
    return val * 100;
  }
  return val;
}

/**
 * Somma eventuali array `distance_5min` se le distanze aggregate per zona mancano nello schema.
 * @param {Object} detail
 * @return {{walk: number|null, run: number|null, high: number|null, sprint: number|null}}
 */
function tryAggregateDistance5Min_(detail) {
  const result = { walk: null, run: null, high: null, sprint: null };
  const arr = detail && (detail.distance_5min || detail.distance5min);
  if (!Array.isArray(arr) || arr.length === 0) return result;

  let hasWalk = false;
  let hasRun = false;
  let hasHigh = false;
  let hasSprint = false;
  let sumWalk = 0;
  let sumRun = 0;
  let sumHigh = 0;
  let sumSprint = 0;

  for (let i = 0; i < arr.length; i++) {
    const slice = arr[i];
    if (!slice || typeof slice !== 'object') continue;
    const w = pickFirstNumber_(slice, ['walk', 'walk_distance', 'walking', 'walk_speed_distance']).value;
    const r = pickFirstNumber_(slice, ['run', 'run_distance', 'running', 'low_speed_distance']).value;
    const m = pickFirstNumber_(slice, ['med_speed_distance', 'medium_speed_distance']).value;
    const h = pickFirstNumber_(slice, ['high', 'high_speed', 'high_speed_distance']).value;
    const s = pickFirstNumber_(slice, ['sprint', 'sprint_distance', 'sprinting']).value;

    if (w !== null) {
      sumWalk += w;
      hasWalk = true;
    }
    if (r !== null || m !== null) {
      sumRun += (r || 0) + (m || 0);
      hasRun = true;
    }
    if (h !== null) {
      sumHigh += h;
      hasHigh = true;
    }
    if (s !== null) {
      sumSprint += s;
      hasSprint = true;
    }
  }

  if (hasWalk) result.walk = sumWalk;
  if (hasRun) result.run = sumRun;
  if (hasHigh) result.high = sumHigh;
  if (hasSprint) result.sprint = sumSprint;
  return result;
}

/**
 * Parser tollerante del JSON Footbar (v2 e varianti) verso la riga della scheda `Calcio`.
 * Esclude volutamente tocchi, passaggi, tiri, dribbling e tutte le metriche tecniche calcistiche.
 *
 * @param {Object} rawDetail JSON di /v2/session/detail/
 * @param {Object=} listItem Oggetto opzionale da /v2/session/list/ come fallback per metadati
 * @return {{row: Array<*>, diagnostics: Object}}
 */
function parseFootbarSessionDetail(rawDetail, listItem) {
  const detail = unwrapFootbarSessionDetail_(rawDetail);
  const summary = listItem || {};
  const diagnostics = {
    matchedFields: {},
    notes: []
  };

  const sessionId =
    pickFirstString_(detail, ['id', 'session_id']) ||
    pickFirstString_(summary, ['id', 'session_id']);
  const idAttivita = 'footbar_' + sessionId;

  const startDateRaw =
    pickFirstString_(detail, ['start_date', 'startDate', 'started_at']) ||
    pickFirstString_(summary, ['start_date', 'startDate', 'started_at']);
  const stopDateRaw =
    pickFirstString_(detail, ['stop_date', 'stopDate', 'end_date', 'ended_at']) ||
    pickFirstString_(summary, ['stop_date', 'stopDate', 'end_date', 'ended_at']);

  const sessionType =
    pickFirstString_(detail, ['type', 'session_type', 'match_type', 'category']) ||
    pickFirstString_(summary, ['type', 'session_type', 'match_type', 'category']);

  const title =
    pickFirstString_(detail, ['title', 'name']) ||
    pickFirstString_(summary, ['title', 'name']) ||
    (sessionType ? 'Calcio Footbar (' + sessionType + ')' : 'Calcio Footbar');

  // 1) Durata (playing_time in secondi in Footbar API v2 -> minuti)
  const playingTimePick = pickFirstNumber_(detail, [
    'playing_time',
    'active_duration',
    'duration',
    'total_time',
    'stats.playing_time',
    'physical.playing_time'
  ]);
  let playingTimeSec = playingTimePick.value;
  diagnostics.matchedFields.duration = playingTimePick.matchedKey;

  if (playingTimeSec === null) {
    const listPt = pickFirstNumber_(summary, ['playing_time', 'duration']);
    if (listPt.value !== null) {
      playingTimeSec = listPt.value;
      diagnostics.matchedFields.duration = 'listItem.' + listPt.matchedKey;
    }
  }
  if (playingTimeSec === null && startDateRaw && stopDateRaw) {
    const diffSec = (new Date(stopDateRaw).getTime() - new Date(startDateRaw).getTime()) / 1000;
    if (isFinite(diffSec) && diffSec > 0) {
      playingTimeSec = diffSec;
      diagnostics.matchedFields.duration = 'computed(stop_date - start_date)';
    }
  }
  const durataMin = playingTimeSec !== null ? roundNumber(playingTimeSec / 60, 2) : '';

  // 2) Tempo attivo % (Footbar v2: `activity` = 0..1; fallback: time_active / playing_time o time_running / playing_time)
  const activityPick = pickFirstNumber_(detail, [
    'activity',
    'active_time_pct',
    'time_active_pct',
    'active_ratio',
    'stats.activity',
    'physical.activity'
  ]);
  let tempoAttivoPct = null;
  if (activityPick.value !== null) {
    tempoAttivoPct = normalizeRatioOrPct_(activityPick.value);
    diagnostics.matchedFields.tempoAttivoPct = activityPick.matchedKey;
  } else {
    const activeSecPick = pickFirstNumber_(detail, [
      'time_active',
      'active_time',
      'time_running',
      'running_time'
    ]);
    if (activeSecPick.value !== null && playingTimeSec && playingTimeSec > 0) {
      tempoAttivoPct = Math.min(100, (activeSecPick.value / playingTimeSec) * 100);
      diagnostics.matchedFields.tempoAttivoPct =
        'computed(' + activeSecPick.matchedKey + '/playing_time)';
    }
  }

  // 3) Distanze per fasce di velocita (in metri)
  const fallback5Min = tryAggregateDistance5Min_(detail);

  // Camminata
  const walkPick = pickFirstNumber_(detail, [
    'walk_speed_distance',
    'walk_distance',
    'walking_distance',
    'distance_walk',
    'distance_walking',
    'speed_zones.walk_speed_distance',
    'speed_zones.walk_distance',
    'speed_zones.walk',
    'zones.walk'
  ]);
  let walkM = walkPick.value;
  diagnostics.matchedFields.camminataM = walkPick.matchedKey;
  if (walkM === null && fallback5Min.walk !== null) {
    walkM = fallback5Min.walk;
    diagnostics.matchedFields.camminataM = 'sum(distance_5min.walk)';
  }

  // Corsa (Footbar v2 distingue low_speed_distance + med_speed_distance; fallback a run_distance)
  const lowPick = pickFirstNumber_(detail, [
    'low_speed_distance',
    'jog_speed_distance',
    'jog_distance',
    'jogging_distance',
    'speed_zones.low_speed_distance'
  ]);
  const medPick = pickFirstNumber_(detail, [
    'med_speed_distance',
    'medium_speed_distance',
    'moderate_speed_distance',
    'speed_zones.med_speed_distance',
    'speed_zones.medium_speed_distance'
  ]);

  let runM = null;
  if (lowPick.value !== null || medPick.value !== null) {
    runM = (lowPick.value || 0) + (medPick.value || 0);
    diagnostics.matchedFields.corsaM = [lowPick.matchedKey, medPick.matchedKey]
      .filter(Boolean)
      .join(' + ');
  } else {
    const runPick = pickFirstNumber_(detail, [
      'run_speed_distance',
      'run_distance',
      'running_distance',
      'distance_run',
      'distance_running',
      'speed_zones.run_distance',
      'speed_zones.run',
      'zones.run'
    ]);
    if (runPick.value !== null) {
      runM = runPick.value;
      diagnostics.matchedFields.corsaM = runPick.matchedKey;
    } else if (fallback5Min.run !== null) {
      runM = fallback5Min.run;
      diagnostics.matchedFields.corsaM = 'sum(distance_5min.run)';
    }
  }

  // Sprint (>23 km/h default adulto)
  const sprintDistPick = pickFirstNumber_(detail, [
    'sprint_distance',
    'sprinting_distance',
    'distance_sprint',
    'distance_sprinting',
    'very_high_speed_distance',
    'speed_zones.sprint_distance',
    'speed_zones.sprint',
    'zones.sprint'
  ]);
  let sprintM = sprintDistPick.value;
  diagnostics.matchedFields.sprintM = sprintDistPick.matchedKey;
  if (sprintM === null && fallback5Min.sprint !== null) {
    sprintM = fallback5Min.sprint;
    diagnostics.matchedFields.sprintM = 'sum(distance_5min.sprint)';
  }

  // HSR+ (high_speed_distance + sprint_distance)
  const hsrPlusPick = pickFirstNumber_(detail, [
    'hsr_plus',
    'hsr_plus_distance',
    'high_speed_running_plus',
    'stats.hsr_plus'
  ]);
  let hsrPlusM = hsrPlusPick.value;
  diagnostics.matchedFields.hsrPlusM = hsrPlusPick.matchedKey;

  // Alta intensita (17-23 km/h default adulto)
  const highPick = pickFirstNumber_(detail, [
    'high_speed_distance',
    'high_intensity_distance',
    'hsr_distance',
    'high_speed_running_distance',
    'distance_high_speed',
    'speed_zones.high_speed_distance',
    'speed_zones.high_speed',
    'zones.high_intensity'
  ]);
  let highM = highPick.value;
  diagnostics.matchedFields.altaIntensitaM = highPick.matchedKey;
  if (highM === null && fallback5Min.high !== null) {
    highM = fallback5Min.high;
    diagnostics.matchedFields.altaIntensitaM = 'sum(distance_5min.high)';
  }
  if (highM === null && hsrPlusM !== null && sprintM !== null) {
    highM = Math.max(0, hsrPlusM - sprintM);
    diagnostics.matchedFields.altaIntensitaM = 'computed(hsr_plus - sprint_distance)';
  }

  // Fallback HSR+ = Alta Intensita + Sprint
  if (hsrPlusM === null && (highM !== null || sprintM !== null)) {
    hsrPlusM = (highM || 0) + (sprintM || 0);
    diagnostics.matchedFields.hsrPlusM = 'computed(high_speed_distance + sprint_distance)';
  }

  // 4) Distanza totale (metri)
  const distPick = pickFirstNumber_(detail, [
    'distance',
    'total_distance',
    'distance_total',
    'stats.distance',
    'physical.distance'
  ]);
  let totalDistM = distPick.value;
  diagnostics.matchedFields.distanzaM = distPick.matchedKey;

  const sumZonesM = (walkM || 0) + (runM || 0) + (highM || 0) + (sprintM || 0);
  if (totalDistM === null && sumZonesM > 0) {
    totalDistM = sumZonesM;
    diagnostics.matchedFields.distanzaM = 'computed(sum_zones)';
  }

  // 5) Percentuali per fascia di velocita (se presenti esplicitamente, altrimenti calcolate su distanza totale)
  const denomM = totalDistM && totalDistM > 0 ? totalDistM : sumZonesM > 0 ? sumZonesM : 0;

  function resolveZonePct(explicitPaths, zoneMeters, diagKey) {
    const explicit = pickFirstNumber_(detail, explicitPaths);
    if (explicit.value !== null) {
      diagnostics.matchedFields[diagKey] = explicit.matchedKey;
      return normalizeRatioOrPct_(explicit.value);
    }
    if (zoneMeters !== null && denomM > 0) {
      diagnostics.matchedFields[diagKey] = 'computed(zone_m / total_m)';
      return (zoneMeters / denomM) * 100;
    }
    return null;
  }

  const walkPct = resolveZonePct(
    [
      'walk_speed_pct',
      'walk_pct',
      'walking_pct',
      'distance_5min_summary.walk',
      'distance_5min_summary.walking'
    ],
    walkM,
    'camminataPct'
  );
  const runPct = resolveZonePct(
    [
      'run_speed_pct',
      'run_pct',
      'running_pct',
      'distance_5min_summary.run',
      'distance_5min_summary.running'
    ],
    runM,
    'corsaPct'
  );
  const highPct = resolveZonePct(
    [
      'high_speed_pct',
      'high_intensity_pct',
      'hsr_pct',
      'distance_5min_summary.high_speed',
      'distance_5min_summary.high_intensity'
    ],
    highM,
    'altaIntensitaPct'
  );
  const sprintPct = resolveZonePct(
    [
      'sprint_speed_pct',
      'sprint_pct',
      'sprinting_pct',
      'distance_5min_summary.sprint',
      'distance_5min_summary.sprinting'
    ],
    sprintM,
    'sprintPct'
  );

  // 6) Numero sprint
  let sprintCount = null;
  const sprintCountPick = pickFirstNumber_(detail, [
    'sprint_count',
    'sprints_count',
    'nb_sprints',
    'sprint_nb',
    'sprints_nb',
    'stats.sprint_count'
  ]);
  if (sprintCountPick.value !== null) {
    sprintCount = Math.round(sprintCountPick.value);
    diagnostics.matchedFields.numeroSprint = sprintCountPick.matchedKey;
  } else if (Array.isArray(detail.sprints)) {
    sprintCount = detail.sprints.length;
    diagnostics.matchedFields.numeroSprint = 'sprints.length';
  } else if (typeof detail.sprints === 'number' && isFinite(detail.sprints)) {
    sprintCount = Math.round(detail.sprints);
    diagnostics.matchedFields.numeroSprint = 'sprints';
  }

  // 7) Velocita massima reale (km/h)
  // Nota: in Footbar API v2 `sprint_speed` e in m/s (SI), quindi * 3.6 -> km/h.
  // Se il payload espone `real_max_speed` o `max_speed`, rileviamo automaticamente m/s vs km/h.
  const maxSpeedPick = pickFirstNumber_(detail, [
    'real_max_speed',
    'sprint_speed',
    'max_speed',
    'top_speed',
    'peak_speed',
    'stats.sprint_speed',
    'stats.max_speed'
  ]);
  let maxSpeedKmh = null;
  if (maxSpeedPick.value !== null && maxSpeedPick.value > 0) {
    const rawSpd = maxSpeedPick.value;
    if (maxSpeedPick.matchedKey === 'sprint_speed' || maxSpeedPick.matchedKey === 'stats.sprint_speed') {
      maxSpeedKmh = rawSpd <= 15 ? rawSpd * 3.6 : rawSpd;
    } else {
      // Un velocista umano raggiunge max ~12.5 m/s (~45 km/h); valori <= 14 sono in m/s
      maxSpeedKmh = rawSpd <= 14 ? rawSpd * 3.6 : rawSpd;
    }
    diagnostics.matchedFields.velocitaMaxKmh =
      maxSpeedPick.matchedKey + ' (raw=' + rawSpd + ' -> ' + roundNumber(maxSpeedKmh, 2) + ' km/h)';
  }

  // 8) FC opzionale (solitamente vuota su Footbar Meteor, ma letta se presente)
  const hrAvgPick = pickFirstNumber_(detail, ['average_heartrate', 'avg_heartrate', 'avg_hr']);
  const hrMaxPick = pickFirstNumber_(detail, ['max_heartrate', 'max_hr']);

  // 9) Note compatte SOLO su carico fisico/sessione (zero tocchi, passaggi, tiri o stat tecniche!)
  const noteParts = [];
  if (sessionType) noteParts.push('Tipo: ' + sessionType);

  const totalSensorDurPick = pickFirstNumber_(detail, ['duration', 'total_duration', 'total_time']);
  const totalSensorDurSec =
    totalSensorDurPick.value !== null
      ? totalSensorDurPick.value
      : pickFirstNumber_(summary, ['duration']).value;
  if (totalSensorDurSec !== null && totalSensorDurSec > 0) {
    noteParts.push('Durata tot: ' + roundNumber(totalSensorDurSec / 60, 1) + ' min');
  }

  const accPick = pickFirstNumber_(detail, ['acceleration_count', 'accelerations_count', 'nb_accelerations']);
  const decPick = pickFirstNumber_(detail, ['deceleration_count', 'decelerations_count', 'nb_decelerations']);
  if (accPick.value !== null || decPick.value !== null) {
    noteParts.push(
      'Acc/Dec: ' +
        (accPick.value !== null ? Math.round(accPick.value) : '-') +
        '/' +
        (decPick.value !== null ? Math.round(decPick.value) : '-')
    );
    diagnostics.matchedFields.accDec = [accPick.matchedKey, decPick.matchedKey]
      .filter(Boolean)
      .join(' / ');
  }

  if (lowPick.value !== null && medPick.value !== null) {
    noteParts.push(
      'Corsa bassa: ' + roundNumber(lowPick.value, 0) + 'm, media: ' + roundNumber(medPick.value, 0) + 'm'
    );
  }
  const footbarLoadPick = pickFirstNumber_(detail, ['footbar_load', 'load']);
  if (footbarLoadPick.value !== null) {
    noteParts.push('Footbar Load: ' + roundNumber(footbarLoadPick.value, 1));
    diagnostics.matchedFields.footbarLoad = footbarLoadPick.matchedKey;
  }

  diagnostics.rawTopLevelKeys = Object.keys(detail);

  const row = [
    idAttivita, // 1 ID_Attivita
    formatLocalDateTime(startDateRaw), // 2 Data_Ora
    title, // 3 Titolo
    'Footbar', // 4 Fonte
    durataMin, // 5 Durata_min
    roundNumber(totalDistM, 1), // 6 Distanza_m
    roundNumber(tempoAttivoPct, 1), // 7 Tempo_Attivo_pct
    roundNumber(walkM, 1), // 8 Camminata_m
    roundNumber(walkPct, 1), // 9 Camminata_pct
    roundNumber(runM, 1), // 10 Corsa_m
    roundNumber(runPct, 1), // 11 Corsa_pct
    roundNumber(highM, 1), // 12 Alta_Intensita_m
    roundNumber(highPct, 1), // 13 Alta_Intensita_pct
    roundNumber(sprintM, 1), // 14 Sprint_m
    roundNumber(sprintPct, 1), // 15 Sprint_pct
    roundNumber(hsrPlusM, 1), // 16 HSR_Plus_m
    sprintCount !== null ? sprintCount : '', // 17 Numero_Sprint
    roundNumber(maxSpeedKmh, 2), // 18 Velocita_Max_kmh
    roundNumber(hrAvgPick.value, 1), // 19 FC_Media
    hrMaxPick.value !== null ? Math.round(hrMaxPick.value) : '', // 20 FC_Max
    noteParts.join(' | '), // 21 Note
    '', // 22 File_CSV
    '', // 23 Feedback_Utente (vuota per nuove attivita; preservata sulle righe esistenti)
    '' // 24 Note_AI (vuota per nuove attivita; preservata sulle righe esistenti)
  ];

  return {
    row: row,
    diagnostics: diagnostics
  };
}

/**
 * Modalita DEBUG parsimoniosa: elenca solo le ultime sessioni Footbar (1 sola chiamata session/list).
 * Utile per trovare un session_id senza consumare chiamate session/detail.
 * @return {Array<Object>}
 */
function debugListFootbarSessions() {
  const startInfo = getSyncStartDateInfo();
  const data = footbarApiGet_(APP_CONFIG.FOOTBAR.SESSION_LIST_PATH, {
    start_date_after: startInfo.isoUtc
  });
  const list = Array.isArray(data) ? data : data.results || [];
  const compact = list.map(function (s) {
    return {
      id: s.id,
      start_date: s.start_date,
      title: s.title || '',
      type: s.type || '',
      playing_time: s.playing_time || ''
    };
  });
  Logger.log('=== DEBUG FOOTBAR SESSION LIST (' + compact.length + ' risultati prima pagina) ===');
  Logger.log(JSON.stringify(compact, null, 2));
  return compact;
}

/**
 * Modalita DEBUG: ispeziona il JSON grezzo di UNA singola sessione Footbar + la mappatura prodotta dal parser.
 * Se sessionIdOptional e omesso, legge la prima pagina di session/list e sceglie la sessione piu recente.
 * Scrive anche il risultato nella scheda temporanea `Debug_Footbar_JSON` se uno Sheet e disponibile.
 *
 * @param {string|number=} sessionIdOptional
 * @return {Object}
 */
function debugInspectFootbarSession(sessionIdOptional) {
  let targetId = sessionIdOptional ? String(sessionIdOptional).replace(/^footbar_/i, '').trim() : '';
  let listItem = null;

  if (!targetId) {
    const startInfo = getSyncStartDateInfo();
    const listResp = footbarApiGet_(APP_CONFIG.FOOTBAR.SESSION_LIST_PATH, {
      start_date_after: startInfo.isoUtc
    });
    const results = Array.isArray(listResp) ? listResp : listResp.results || [];
    if (results.length === 0) {
      throw new Error(
        'Nessuna sessione Footbar trovata a partire dal ' +
          startInfo.dateStr +
          '. Passa un sessionId esplicito o modifica SYNC_START_DATE.'
      );
    }
    listItem = results[0];
    targetId = String(listItem.id);
  }

  const rawDetail = getFootbarSessionDetail(targetId);
  const parsed = parseFootbarSessionDetail(rawDetail, listItem);

  const mappedColumns = {};
  for (let i = 0; i < APP_CONFIG.HEADERS.CALCIO.length; i++) {
    mappedColumns[APP_CONFIG.HEADERS.CALCIO[i]] = parsed.row[i];
  }

  const report = {
    sessionId: targetId,
    inspectedAt: formatLocalDateTime(new Date()),
    rawTopLevelKeys: Object.keys(rawDetail || {}),
    mappedColumns: mappedColumns,
    matchedFields: parsed.diagnostics.matchedFields,
    rawDetail: rawDetail
  };

  Logger.log('=== DEBUG FOOTBAR SESSIONE ' + targetId + ' ===');
  Logger.log('Chiavi top-level JSON: ' + report.rawTopLevelKeys.join(', '));
  Logger.log('Mappatura colonne Calcio:\n' + JSON.stringify(mappedColumns, null, 2));
  Logger.log('Campi sorgente usati dal parser:\n' + JSON.stringify(report.matchedFields, null, 2));
  Logger.log('JSON grezzo (primi 8000 char):\n' + JSON.stringify(rawDetail, null, 2).substring(0, 8000));

  try {
    writeFootbarDebugSheet(report);
  } catch (e) {
    Logger.log('Nota: impossibile scrivere scheda Debug_Footbar_JSON: ' + e.message);
  }

  return report;
}
