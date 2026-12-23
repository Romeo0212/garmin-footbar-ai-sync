/**
 * SyncEngine.gs
 * Orchestratore incrementale e SOLO MANUALE per sincronizzare Garmin Connect Personal API
 * (Corsa + Calcio Garmin) e Footbar API v2 (Calcio fisico) verso Google Sheet (`Registro_Allenamenti`)
 * e Google Drive (`Allenamenti/CSV/`).
 *
 * Garmin e Footbar sono sorgenti completamente indipendenti: se una partita/allenamento di calcio
 * e registrata su entrambi, entrambe le righe vengono importate in `Calcio` distinte da `Fonte`
 * (`Garmin` vs `Footbar`).
 *
 * Nessun trigger a tempo automatico: l'esecuzione avviene solo su richiesta manuale dell'utente.
 */

/**
 * Controlla se lo script si sta avvicinando al limite di esecuzione di Apps Script (6 minuti).
 * @param {number} startedAtMs
 * @return {boolean}
 */
function isNearExecutionTimeout_(startedAtMs) {
  return Date.now() - startedAtMs >= APP_CONFIG.MAX_EXECUTION_MS;
}

/**
 * Entry point principale della sincronizzazione manuale (Garmin + Footbar).
 *
 * @param {{source?: 'all'|'garmin'|'footbar'}=} options
 * @return {Object} Riepilogo completo dell'esecuzione
 */
function runManualSync(options) {
  const opts = options || {};
  const sourceFilter = String(opts.source || 'all').toLowerCase();
  const soccerEnabled = isSoccerEnabled_();
  const footbarEnabled = isFootbarEnabled_();
  const runGarmin = sourceFilter === 'all' || sourceFilter === 'garmin';
  const runFootbar = (sourceFilter === 'all' || sourceFilter === 'footbar') && footbarEnabled;

  const startedAt = Date.now();
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(5000)) {
    return {
      ok: false,
      locked: true,
      startedAt: formatLocalDateTime(new Date(startedAt)),
      durationSec: 0,
      message: 'Sincronizzazione gia in corso in un altro processo. Attendi qualche secondo e riprova.'
    };
  }

  const summary = {
    ok: true,
    locked: false,
    source: sourceFilter,
    soccerEnabled: soccerEnabled,
    footbarEnabled: footbarEnabled,
    startedAt: formatLocalDateTime(new Date(startedAt)),
    finishedAt: '',
    durationSec: 0,
    syncStartDate: '',
    timedOut: false,
    hasMore: false,
    garmin: {
      enabled: runGarmin,
      configured: false,
      listed: 0,
      listApiCalls: 0,
      importedRuns: 0,
      importedSplits: 0,
      importedSoccer: 0,
      csvExported: 0,
      skippedAlreadyImported: 0,
      skippedOtherSport: 0,
      remaining: 0,
      rateLimited: false
    },
    footbar: {
      enabled: runFootbar,
      authorized: false,
      listed: 0,
      listApiCalls: 0,
      detailApiCalls: 0,
      imported: 0,
      skippedAlreadyImported: 0,
      remaining: 0,
      rateLimited: false
    },
    importedItems: [],
    outputs: {
      csvLinksRepaired: 0,
      sorted: false,
      riepilogoUpdated: false,
      riepilogoRows: 0,
      aiDocUpdated: false,
      aiDocId: '',
      aiDocUrl: '',
      aiDocCreated: false,
      aiDocError: ''
    },
    warnings: [],
    errors: []
  };

  try {
    const startInfo = getSyncStartDateInfo();
    summary.syncStartDate = startInfo.dateStr;

    const garminBatchLimit = getIntProp(
      PROP_KEYS.GARMIN_BATCH_LIMIT,
      APP_CONFIG.DEFAULT_GARMIN_BATCH_LIMIT,
      1,
      50
    );
    const footbarBatchLimit = getIntProp(
      PROP_KEYS.FOOTBAR_BATCH_LIMIT,
      APP_CONFIG.DEFAULT_FOOTBAR_BATCH_LIMIT,
      1,
      50
    );

    // 1) Verifica/crea le 3 schede e leggi TUTTI gli ID gia importati PRIMA di chiamare API di dettaglio
    const sheets = ensureAllSheets();
    const snapshot = getExistingActivitySnapshot(sheets);

    // ========================================================================
    // FASE A: GARMIN CONNECT PERSONAL API (Corsa + Calcio Garmin)
    // ========================================================================
    if (runGarmin) {
      const hasGarminKey = Boolean(getProp(PROP_KEYS.GARMIN_PERSONAL_API_KEY));
      summary.garmin.configured = hasGarminKey;

      if (!hasGarminKey) {
        summary.warnings.push(
          'GARMIN_PERSONAL_API_KEY non configurata: fase Garmin saltata. Aggiungi la chiave (GCDC_...) nelle Script Properties.'
        );
      } else {
        try {
          const garminListRes = listGarminActivitiesSince(startInfo.dateStr);
          summary.garmin.listed = garminListRes.activities.length;
          summary.garmin.listApiCalls = garminListRes.apiCalls;

          // Pre-filtro a costo 0 chiamate di dettaglio
          const candidates = [];
          for (let i = 0; i < garminListRes.activities.length; i++) {
            const act = garminListRes.activities[i];
            const actId = act.activityId;
            if (!actId) continue;

            if (isGarminIdAlreadyImported(snapshot, actId)) {
              summary.garmin.skippedAlreadyImported++;
              continue;
            }

            const cls = classifyGarminActivity(act);
            if (cls.category === 'run' || (soccerEnabled && cls.category === 'soccer')) {
              candidates.push({ activity: act, category: cls.category });
            } else {
              summary.garmin.skippedOtherSport++;
            }
          }

          let processedCount = 0;
          let idx = 0;

          for (idx = 0; idx < candidates.length && processedCount < garminBatchLimit; idx++) {
            if (isNearExecutionTimeout_(startedAt)) {
              summary.timedOut = true;
              summary.warnings.push(
                'Limite temporale di sicurezza raggiunto durante Garmin: rilancia il sync manualmente per continuare.'
              );
              break;
            }

            const item = candidates[idx];
            const act = item.activity;
            const bundle = getGarminActivityBundle(act.activityId, act, { includeFit: true });
            processedCount++;

            // Riclassifica con i metadati completi (es. descrizione) mantenendo priorita Corsa
            const finalCls = classifyGarminActivity(
              bundle.detail && (bundle.detail.activityName || bundle.detail.activityTypeDTO)
                ? bundle.detail
                : act
            );
            const category = finalCls.category !== 'other' ? finalCls.category : item.category;

            if (category === 'soccer' && !soccerEnabled) {
              summary.garmin.skippedOtherSport++;
              continue;
            }

            if (category === 'run') {
              const splitRows = buildGarminRunSplitRows(bundle);
              const csvRes = exportGarminActivityToCsv(bundle, splitRows, true);
              if (csvRes) summary.garmin.csvExported++;

              const runRow = buildGarminRunRow(bundle, csvRes ? csvRes.fileName : '');
              appendCorsaSession(sheets, runRow, splitRows, csvRes);

              snapshot.corsaIds['garmin_' + String(act.activityId)] = true;
              summary.garmin.importedRuns++;
              summary.garmin.importedSplits += splitRows.length;

              summary.importedItems.push({
                category: 'Corsa',
                fonte: 'Garmin',
                id: runRow[0],
                dateTime: runRow[1],
                title: runRow[2],
                metric:
                  runRow[5] +
                  ' km | ' +
                  (runRow[8] || '-') +
                  '/km' +
                  (splitRows.length > 0 ? ' | ' + splitRows.length + ' parziali' : '') +
                  (csvRes ? ' | CSV' : '')
              });
            } else {
              const splitRows = buildGarminRunSplitRows(bundle);
              const csvRes = exportGarminActivityToCsv(bundle, splitRows, false);
              if (csvRes) summary.garmin.csvExported++;

              const calcioRow = buildGarminSoccerRow(bundle, csvRes ? csvRes.fileName : '');
              appendCalcioRow(sheets.calcio, calcioRow, csvRes);

              snapshot.calcioIds['garmin_' + String(act.activityId)] = true;
              summary.garmin.importedSoccer++;

              summary.importedItems.push({
                category: 'Calcio',
                fonte: 'Garmin',
                id: calcioRow[0],
                dateTime: calcioRow[1],
                title: calcioRow[2],
                metric:
                  (calcioRow[5] !== '' ? calcioRow[5] + ' m' : '') +
                  (calcioRow[18] !== '' ? ' | FC ' + calcioRow[18] : '') +
                  (csvRes ? ' | CSV' : '')
              });
            }
          }

          summary.garmin.remaining = Math.max(0, candidates.length - idx);
        } catch (gErr) {
          if (gErr && gErr.isRateLimit) {
            summary.garmin.rateLimited = true;
            summary.warnings.push(gErr.message);
          } else {
            summary.errors.push('Errore Garmin: ' + (gErr.message || String(gErr)));
          }
        }
      }
    }

    // ========================================================================
    // FASE B: FOOTBAR API v2 (Calcio fisico - parsimonioso per piano Discovery)
    // ========================================================================
    if (sourceFilter === 'footbar' && !footbarEnabled) {
      summary.warnings.push(
        'Footbar non attivo (ENABLE_SOCCER=false, ENABLE_FOOTBAR=false oppure FOOTBAR_CLIENT_ID non configurato): fase Footbar saltata.'
      );
    }
    if (runFootbar && !summary.timedOut) {
      const hasFootbarAuth = Boolean(
        getProp(PROP_KEYS.FOOTBAR_CLIENT_ID) &&
          getProp(PROP_KEYS.FOOTBAR_CLIENT_SECRET) &&
          getProp(PROP_KEYS.FOOTBAR_REFRESH_TOKEN)
      );
      summary.footbar.authorized = hasFootbarAuth;

      if (!hasFootbarAuth) {
        summary.warnings.push(
          'Footbar non ancora autorizzato: fase Footbar saltata. Completa OAuth Footbar dal menu Setup & Connessioni.'
        );
      } else {
        try {
          const fbListRes = listFootbarSessionsSince(startInfo.isoUtc);
          summary.footbar.listed = fbListRes.sessions.length;
          summary.footbar.listApiCalls = fbListRes.apiCalls;

          // Controlla prima gli ID gia in `Calcio` per risparmiare chiamate /v2/session/detail/ (100 req/settimana Discovery)
          const pendingFootbar = [];
          for (let i = 0; i < fbListRes.sessions.length; i++) {
            const s = fbListRes.sessions[i];
            if (isFootbarIdAlreadyImported(snapshot, s.id)) {
              summary.footbar.skippedAlreadyImported++;
            } else {
              pendingFootbar.push(s);
            }
          }

          let processedFb = 0;
          for (let j = 0; j < pendingFootbar.length && processedFb < footbarBatchLimit; j++) {
            if (isNearExecutionTimeout_(startedAt)) {
              summary.timedOut = true;
              summary.warnings.push(
                'Limite temporale di sicurezza raggiunto durante Footbar: rilancia il sync manualmente per continuare.'
              );
              break;
            }

            const sessionItem = pendingFootbar[j];
            const rawDetail = getFootbarSessionDetail(sessionItem.id);
            summary.footbar.detailApiCalls++;

            const parsed = parseFootbarSessionDetail(rawDetail, sessionItem);
            appendCalcioRow(sheets.calcio, parsed.row);

            snapshot.calcioIds['footbar_' + String(sessionItem.id)] = true;
            summary.footbar.imported++;
            processedFb++;

            summary.importedItems.push({
              category: 'Calcio',
              fonte: 'Footbar',
              id: parsed.row[0],
              dateTime: parsed.row[1],
              title: parsed.row[2],
              metric:
                (parsed.row[5] !== '' ? parsed.row[5] + ' m' : '') +
                (parsed.row[16] !== '' ? ' | ' + parsed.row[16] + ' sprint' : '') +
                (parsed.row[17] !== '' ? ' | max ' + parsed.row[17] + ' km/h' : '')
            });
          }

          summary.footbar.remaining = Math.max(0, pendingFootbar.length - processedFb);
        } catch (fbErr) {
          if (fbErr && fbErr.isRateLimit) {
            summary.footbar.rateLimited = true;
            summary.warnings.push(fbErr.message);
          } else {
            summary.errors.push('Errore Footbar: ' + (fbErr.message || String(fbErr)));
          }
        }
      }
    }

    // ========================================================================
    // FASE C: ORDINAMENTO DECRESCENTE + RIEPILOGO (< 20 RIGHE) + DOC AI MIRROR
    // ========================================================================
    const totalNewRows =
      summary.garmin.importedRuns + summary.garmin.importedSoccer + summary.footbar.imported;
    const riepilogoSheet = sheets.ss.getSheetByName(APP_CONFIG.SHEETS.RIEPILOGO);
    const needsInitialOutputs =
      !riepilogoSheet || riepilogoSheet.getLastRow() <= 1 || !getProp(PROP_KEYS.AI_DOC_ID);

    if (totalNewRows > 0 || needsInitialOutputs) {
      summary.outputs = refreshOutputsAndAiDoc_(sheets, summary.warnings);
    }

    summary.hasMore =
      summary.garmin.remaining > 0 || summary.footbar.remaining > 0 || summary.timedOut;

    if (summary.errors.length > 0) {
      summary.ok = false;
    }
  } catch (fatalErr) {
    summary.ok = false;
    summary.errors.push('Errore generale sync: ' + (fatalErr.message || String(fatalErr)));
  } finally {
    summary.finishedAt = formatLocalDateTime(new Date());
    summary.durationSec = roundNumber((Date.now() - startedAt) / 1000, 1);
    try {
      setProp(PROP_KEYS.LAST_SYNC_AT, summary.finishedAt);
    } catch (e) {
      // Ignora errore scrittura timestamp
    }
    lock.releaseLock();
  }

  Logger.log(formatSyncSummaryText(summary));
  return summary;
}

/**
 * Esegue in sequenza:
 * 1) Riparazione eventuali celle `#ERROR!` / vecchie formule `=HYPERLINK` in `File_CSV` (via Drive)
 * 2) Ordinamento decrescente di Corsa, Calcio e Parziali_Corsa
 * 3) Rigenerazione della scheda compatta `Riepilogo` (< 20 righe)
 * 4) Aggiornamento tollerante del Google Doc `Storico_Allenamenti_AI`
 *
 * @param {Object} sheets Output di ensureAllSheets()
 * @param {Array<string>=} warningsArr Array opzionale su cui accodare avvisi non bloccanti
 * @return {Object}
 */
function refreshOutputsAndAiDoc_(sheets, warningsArr) {
  const warnings = Array.isArray(warningsArr) ? warningsArr : [];
  const out = {
    csvLinksRepaired: 0,
    sorted: false,
    riepilogoUpdated: false,
    riepilogoRows: 0,
    aiDocUpdated: false,
    aiDocId: '',
    aiDocUrl: '',
    aiDocCreated: false,
    aiDocError: ''
  };

  try {
    const repairRes = repairBrokenCsvLinks(sheets);
    out.csvLinksRepaired = repairRes.totalRepaired || 0;
    if (repairRes.unresolved > 0) {
      warnings.push(
        repairRes.unresolved +
          ' celle File_CSV con errore non avevano un CSV corrispondente su Drive e sono state ripulite.'
      );
    }
  } catch (repErr) {
    warnings.push('Avviso riparazione link File_CSV: ' + (repErr.message || String(repErr)));
  }

  try {
    sortAllDataSheets(sheets);
    out.sorted = true;
  } catch (sortErr) {
    warnings.push('Avviso ordinamento schede: ' + (sortErr.message || String(sortErr)));
  }

  let riepilogoDataRows = null;
  try {
    const riepRes = rebuildRiepilogoSheet(sheets);
    out.riepilogoUpdated = Boolean(riepRes.ok);
    out.riepilogoRows = riepRes.rowsCount || 0;
    riepilogoDataRows = riepRes.dataRows;
  } catch (riepErr) {
    warnings.push('Avviso generazione scheda Riepilogo: ' + (riepErr.message || String(riepErr)));
  }

  const docRes = updateAiMirrorDoc(sheets, riepilogoDataRows);
  out.aiDocUpdated = Boolean(docRes.ok);
  out.aiDocId = docRes.docId || '';
  out.aiDocUrl = docRes.docUrl || '';
  out.aiDocCreated = Boolean(docRes.created);
  out.aiDocError = docRes.error || '';
  if (!docRes.ok) {
    warnings.push(
      'Avviso aggiornamento Storico_Allenamenti_AI (i dati sullo Sheet sono salvi): ' + docRes.error
    );
  }

  return out;
}

/**
 * Ripara link CSV rotti, ordina le schede, rigenera `Riepilogo` e aggiorna `Storico_Allenamenti_AI`
 * SENZA chiamare ne Garmin ne Footbar (0 chiamate API esterne).
 *
 * @return {Object}
 */
function rebuildOutputsOnly() {
  const startedAt = Date.now();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    return {
      ok: false,
      locked: true,
      message: 'Un altro processo di sync o rigenerazione e gia in corso. Riprova tra qualche secondo.'
    };
  }

  const warnings = [];
  try {
    const sheets = ensureAllSheets();
    const outputs = refreshOutputsAndAiDoc_(sheets, warnings);
    const finishedAt = formatLocalDateTime(new Date());
    try {
      setProp(PROP_KEYS.LAST_SYNC_AT, finishedAt);
    } catch (e) {
      // Ignora
    }
    return {
      ok: outputs.riepilogoUpdated && outputs.aiDocUpdated,
      locked: false,
      finishedAt: finishedAt,
      durationSec: roundNumber((Date.now() - startedAt) / 1000, 1),
      outputs: outputs,
      warnings: warnings
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Formatta un riepilogo testuale leggibile (per Logger e dialog Google Sheet).
 * @param {Object} summary
 * @return {string}
 */
function formatSyncSummaryText(summary) {
  if (summary.locked) {
    return summary.message;
  }

  const lines = [];
  lines.push('=== RIEPILOGO SYNC ALLENAMENTI ===');
  lines.push(
    'Periodo da: ' +
      (summary.syncStartDate || '-') +
      ' | Durata: ' +
      summary.durationSec +
      's | Stato: ' +
      (summary.ok ? 'OK' : 'CON ERRORI')
  );

  if (summary.garmin.enabled) {
    const soccerPart =
      summary.soccerEnabled === false ? '' : ', +' + summary.garmin.importedSoccer + ' calcio Garmin';
    lines.push(
      'Garmin: +' +
        summary.garmin.importedRuns +
        ' corse (' +
        summary.garmin.importedSplits +
        ' parziali)' +
        soccerPart +
        ', ' +
        summary.garmin.csvExported +
        ' CSV | saltate: ' +
        summary.garmin.skippedAlreadyImported +
        ' gia presenti, ' +
        summary.garmin.skippedOtherSport +
        ' altri sport | rimanenti: ' +
        summary.garmin.remaining
    );
  }

  if (summary.footbar.enabled) {
    lines.push(
      'Footbar: +' +
        summary.footbar.imported +
        ' importate (gia presenti: ' +
        summary.footbar.skippedAlreadyImported +
        ', rimanenti: ' +
        summary.footbar.remaining +
        ', chiamate API: ' +
        summary.footbar.listApiCalls +
        ' list + ' +
        summary.footbar.detailApiCalls +
        ' detail)'
    );
  }

  if (summary.outputs) {
    const o = summary.outputs;
    lines.push(
      'Output AI -> Link CSV riparati: ' +
        (o.csvLinksRepaired || 0) +
        ' | Ordinamento: ' +
        (o.sorted ? 'OK' : 'invariato') +
        ' | Riepilogo: ' +
        (o.riepilogoUpdated ? 'aggiornato (' + o.riepilogoRows + ' righe)' : 'invariato') +
        ' | Storico_Allenamenti_AI: ' +
        (o.aiDocUpdated
          ? (o.aiDocCreated ? 'creato' : 'aggiornato')
          : o.aiDocError
            ? 'ERRORE (' + o.aiDocError + ')'
            : 'invariato')
    );
  }

  if (summary.importedItems.length > 0) {
    lines.push('');
    lines.push('Nuove attivita importate:');
    summary.importedItems.forEach(function (it) {
      lines.push(
        '- [' + it.category + ' | ' + it.fonte + '] ' + it.dateTime + ' - ' + it.title + ' (' + it.metric + ')'
      );
    });
  } else {
    lines.push('');
    lines.push('Nessuna nuova attivita da importare.');
  }

  if (summary.hasMore) {
    lines.push('');
    lines.push('NOTA: ci sono altre attivita da importare nel backfill. Rilancia il sync manualmente.');
  }

  if (summary.warnings.length > 0) {
    lines.push('');
    lines.push('Avvisi:');
    summary.warnings.forEach(function (w) {
      lines.push('! ' + w);
    });
  }

  if (summary.errors.length > 0) {
    lines.push('');
    lines.push('Errori:');
    summary.errors.forEach(function (e) {
      lines.push('X ' + e);
    });
  }

  return lines.join('\n');
}
