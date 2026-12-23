/**
 * DocExporter.gs
 * Gestione del Google Doc mirror `Storico_Allenamenti_AI` nella stessa cartella Drive
 * del Google Sheet `Registro_Allenamenti` (es. `Allenamenti/`).
 *
 * Scopo: permettere a Gemini da Google Drive di leggere SEMPRE tutto lo storico completo
 * in formato testuale compatto pipe-delimited (`|`), superando il limite delle prime ~23 righe
 * delle anteprime di Google Sheets.
 */

/**
 * Restituisce la cartella padre del Google Sheet su Drive (se presente).
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @return {GoogleAppsScript.Drive.Folder|null}
 */
function getSpreadsheetParentFolder_(ss) {
  try {
    const ssFile = DriveApp.getFileById(ss.getId());
    const parents = ssFile.getParents();
    if (parents.hasNext()) {
      return parents.next();
    }
  } catch (e) {
    Logger.log('Impossibile leggere cartella padre dello Sheet: ' + e.message);
  }
  return null;
}

/**
 * Trova o crea il Google Doc `Storico_Allenamenti_AI` nella stessa cartella Drive dello Sheet
 * e memorizza il suo ID in `AI_DOC_ID` (Script Properties).
 *
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @return {{doc: GoogleAppsScript.Document.Document, docId: string, docUrl: string, created: boolean}}
 */
function getOrCreateAiMirrorDoc_(ss) {
  const configuredId = getProp(PROP_KEYS.AI_DOC_ID);
  if (configuredId) {
    try {
      const existingFile = DriveApp.getFileById(configuredId);
      if (existingFile && !existingFile.isTrashed()) {
        const existingDoc = DocumentApp.openById(configuredId);
        return {
          doc: existingDoc,
          docId: configuredId,
          docUrl: existingDoc.getUrl(),
          created: false
        };
      }
    } catch (e) {
      Logger.log('AI_DOC_ID non valido o cestinato (' + e.message + '): ricerco/ricreo il Doc.');
    }
  }

  const docName = APP_CONFIG.AI_DOC_NAME;
  const parentFolder = getSpreadsheetParentFolder_(ss);

  // Evita duplicati: cerca prima un Google Doc omonimo non cestinato nella cartella dello Sheet
  if (parentFolder) {
    const iter = parentFolder.getFilesByName(docName);
    while (iter.hasNext()) {
      const f = iter.next();
      if (!f.isTrashed() && f.getMimeType() === MimeType.GOOGLE_DOCS) {
        const foundId = f.getId();
        setProp(PROP_KEYS.AI_DOC_ID, foundId);
        const foundDoc = DocumentApp.openById(foundId);
        return {
          doc: foundDoc,
          docId: foundId,
          docUrl: foundDoc.getUrl(),
          created: false
        };
      }
    }
  }

  // Crea il nuovo Google Doc e spostalo nella stessa cartella dello Sheet
  const createdDoc = DocumentApp.create(docName);
  const newId = createdDoc.getId();
  if (parentFolder) {
    try {
      DriveApp.getFileById(newId).moveTo(parentFolder);
    } catch (moveErr) {
      Logger.log('Nota: impossibile spostare Storico_Allenamenti_AI nella cartella padre: ' + moveErr.message);
    }
  }

  setProp(PROP_KEYS.AI_DOC_ID, newId);
  return {
    doc: createdDoc,
    docId: newId,
    docUrl: createdDoc.getUrl(),
    created: true
  };
}

/**
 * Sanifica una cella per l'output pipe-delimited compatto (`|`),
 * evitando newline o caratteri `|` interni che romperebbero le colonne.
 * @param {*} value
 * @return {string}
 */
function sanitizePipeCell_(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/\r?\n+/g, ' ')
    .replace(/\|/g, ';')
    .trim();
}

/**
 * Formatta una tabella (header + righe) in testo pipe-delimited compatto.
 * @param {Array<string>} headers
 * @param {Array<Array<*>>} rows
 * @return {string}
 */
function formatPipeTable_(headers, rows) {
  const lines = [headers.join(' | ')];
  if (!Array.isArray(rows) || rows.length === 0) {
    lines.push('(nessun dato)');
    return lines.join('\n');
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const cells = [];
    for (let c = 0; c < headers.length; c++) {
      cells.push(sanitizePipeCell_(row && row[c] !== undefined ? row[c] : ''));
    }
    lines.push(cells.join(' | '));
  }
  return lines.join('\n');
}

/**
 * Costruisce il testo completo del Google Doc `Storico_Allenamenti_AI` diviso in 6 blocchi netti:
 * 1. Intestazione (ultimo aggiornamento, intervallo date, conteggi)
 * 2. `## RIEPILOGO`
 * 3. `## CORSA` (tutte le righe, incluse `Feedback_Utente` e `Note_AI`, dalla piu recente alla piu vecchia)
 * 4. `## CALCIO` (tutte le righe, incluse `Feedback_Utente` e `Note_AI`, dalla piu recente alla piu vecchia)
 * 5. `## PARZIALI_CORSA` (parziali delle ultime `maxSplitRuns` corse)
 * 6. `## DIARIO_EXTRA` (righe degli ultimi 60 giorni, dalla piu recente alla piu vecchia)
 *
 * Funzione pura, testabile localmente senza Google DocumentApp.
 *
 * @param {{updatedAt: string, riepilogoRows: Array<Array<*>>, corsaRows: Array<Array<*>>, calcioRows: Array<Array<*>>, parzialiRows: Array<Array<*>>, diarioExtraRows?: Array<Array<*>>, maxSplitRuns: number, nowDate?: Date}} payload
 * @return {{text: string, stats: Object}}
 */
function buildAiMirrorDocContent(payload) {
  const riepilogoRows = Array.isArray(payload.riepilogoRows) ? payload.riepilogoRows : [];
  const corsaRows = Array.isArray(payload.corsaRows) ? payload.corsaRows : [];
  const calcioRows = Array.isArray(payload.calcioRows) ? payload.calcioRows : [];
  const parzialiRows = Array.isArray(payload.parzialiRows) ? payload.parzialiRows : [];
  const diarioExtraRows = Array.isArray(payload.diarioExtraRows) ? payload.diarioExtraRows : [];
  const maxSplitRuns = payload.maxSplitRuns || APP_CONFIG.DEFAULT_AI_DOC_MAX_SPLIT_RUNS;
  const diarioDays = APP_CONFIG.DIARIO_EXTRA_DOC_DAYS || 60;
  const nowRef = payload.nowDate instanceof Date ? payload.nowDate : new Date();
  const cutoffDateStr = formatLocalDate(new Date(nowRef.getTime() - diarioDays * 86400 * 1000));
  const soccerEnabled =
    payload.soccerEnabled !== undefined ? Boolean(payload.soccerEnabled) : isSoccerEnabled_();
  const footbarEnabled =
    payload.footbarEnabled !== undefined ? Boolean(payload.footbarEnabled) : isFootbarEnabled_();
  const includeCalcioSection = soccerEnabled || calcioRows.length > 0;

  // Calcola intervallo date globale (YYYY-MM-DD) e conteggi per fonte
  let minDate = '';
  let maxDate = '';
  function trackDate(raw) {
    const d = formatLocalDate(raw);
    if (!d) return;
    if (!minDate || d < minDate) minDate = d;
    if (!maxDate || d > maxDate) maxDate = d;
  }

  for (let i = 0; i < corsaRows.length; i++) {
    trackDate(corsaRows[i][1]);
  }

  let calcioGarminN = 0;
  let calcioFootbarN = 0;
  for (let j = 0; j < calcioRows.length; j++) {
    trackDate(calcioRows[j][1]);
    const fonte = String(calcioRows[j][3] || '').trim().toLowerCase();
    if (fonte === 'footbar') calcioFootbarN++;
    else calcioGarminN++;
  }

  // Seleziona gli ID delle ultime `maxSplitRuns` corse (corsaRows e gia ordinato decrescente!)
  const recentRunIdSet = {};
  const recentRunOrder = {};
  let recentRunCount = 0;
  for (let k = 0; k < corsaRows.length && recentRunCount < maxSplitRuns; k++) {
    const runId = String(corsaRows[k][0] || '').trim();
    if (runId && !recentRunIdSet[runId]) {
      recentRunIdSet[runId] = true;
      recentRunOrder[runId] = recentRunCount;
      recentRunCount++;
    }
  }

  // Filtra i parziali delle ultime `maxSplitRuns` corse e garantisci ordine: corsa piu recente, Indice crescente
  const filteredParziali = parzialiRows
    .filter(function (row) {
      return row && recentRunIdSet[String(row[0] || '').trim()];
    })
    .sort(function (a, b) {
      const ordA = recentRunOrder[String(a[0] || '').trim()];
      const ordB = recentRunOrder[String(b[0] || '').trim()];
      if (ordA !== ordB) return ordA - ordB;
      const idxA = Number(a[3]) || 0;
      const idxB = Number(b[3]) || 0;
      return idxA - idxB;
    });

  const dateRangeStr = minDate && maxDate ? minDate + ' -> ' + maxDate : 'nessun dato';
  const sections = [];
  const hasFootbarContext = footbarEnabled || calcioFootbarN > 0;
  const docTitle = hasFootbarContext
    ? '# STORICO ALLENAMENTI AI (Garmin + Footbar)'
    : '# STORICO ALLENAMENTI AI (Garmin)';
  const calcioSummaryPart = includeCalcioSection
    ? ' | ' +
      calcioRows.length +
      ' calcio (' +
      calcioGarminN +
      ' Garmin' +
      (hasFootbarContext ? ', ' + calcioFootbarN + ' Footbar' : '') +
      ')'
    : '';

  sections.push(
    [
      docTitle,
      'Ultimo aggiornamento: ' + (payload.updatedAt || formatLocalDateTime(new Date())),
      'Intervallo date: ' + dateRangeStr,
      'Sessioni totali: ' +
        corsaRows.length +
        ' corse' +
        calcioSummaryPart +
        ' | ' +
        filteredParziali.length +
        ' parziali mostrati (ultime ' +
        recentRunCount +
        ' corse su ' +
        corsaRows.length +
        ' totali; parziali complessivi: ' +
        parzialiRows.length +
        ')',
      'Formato: tabelle pipe-delimited (|), ordinate dalla piu recente alla piu vecchia.'
    ].join('\n')
  );

  // Filtra Diario_Extra agli ultimi 60 giorni e ordina dalla piu recente alla piu vecchia
  const filteredDiario = diarioExtraRows
    .filter(function (row) {
      if (!row || (String(row[0] || '').trim() === '' && String(row[2] || '').trim() === '')) {
        return false;
      }
      const d = formatLocalDate(row[0]);
      if (!d) return false;
      return d >= cutoffDateStr;
    })
    .sort(function (a, b) {
      const da = formatLocalDate(a[0]);
      const db = formatLocalDate(b[0]);
      return da > db ? -1 : da < db ? 1 : 0;
    });

  sections.push('## RIEPILOGO\n' + formatPipeTable_(APP_CONFIG.HEADERS.RIEPILOGO, riepilogoRows));
  sections.push('## CORSA\n' + formatPipeTable_(APP_CONFIG.HEADERS.CORSA, corsaRows));
  if (includeCalcioSection) {
    sections.push('## CALCIO\n' + formatPipeTable_(APP_CONFIG.HEADERS.CALCIO, calcioRows));
  }
  sections.push(
    '## PARZIALI_CORSA (ultime ' +
      recentRunCount +
      ' corse)\n' +
      formatPipeTable_(APP_CONFIG.HEADERS.PARZIALI_CORSA, filteredParziali)
  );
  sections.push(
    '## DIARIO_EXTRA (ultimi ' +
      diarioDays +
      ' giorni)\n' +
      formatPipeTable_(APP_CONFIG.HEADERS.DIARIO_EXTRA, filteredDiario)
  );

  const text = sections.join('\n\n') + '\n';
  return {
    text: text,
    stats: {
      dateRange: dateRangeStr,
      corsaCount: corsaRows.length,
      calcioCount: calcioRows.length,
      calcioIncluded: includeCalcioSection,
      parzialiIncluded: filteredParziali.length,
      splitsRunsIncluded: recentRunCount,
      diarioIncluded: filteredDiario.length,
      charCount: text.length
    }
  };
}

/**
 * Legge le schede gia ordinate e sovrascrive integralmente il Google Doc `Storico_Allenamenti_AI`.
 * Tollerante agli errori: restituisce `{ ok: false, error }` senza mai bloccare il sync o perdere dati nello Sheet.
 *
 * @param {{ss: GoogleAppsScript.Spreadsheet.Spreadsheet, corsa: GoogleAppsScript.Spreadsheet.Sheet, parziali: GoogleAppsScript.Spreadsheet.Sheet, calcio: GoogleAppsScript.Spreadsheet.Sheet}} sheets
 * @param {Array<Array<*>>=} precomputedRiepilogoRows Righe dati gia calcolate di Riepilogo
 * @return {{ok: boolean, docId: string, docUrl: string, created: boolean, charCount: number, splitsRunsIncluded: number, error: string}}
 */
function updateAiMirrorDoc(sheets, precomputedRiepilogoRows) {
  try {
    const ss = sheets.ss || getTargetSpreadsheet();
    const maxSplitRuns = getIntProp(
      PROP_KEYS.AI_DOC_MAX_SPLIT_RUNS,
      APP_CONFIG.DEFAULT_AI_DOC_MAX_SPLIT_RUNS,
      1,
      200
    );

    let riepilogoRows = precomputedRiepilogoRows;
    if (!Array.isArray(riepilogoRows)) {
      const riepSheet = ss.getSheetByName(APP_CONFIG.SHEETS.RIEPILOGO);
      riepilogoRows =
        riepSheet && riepSheet.getLastRow() > 1
          ? riepSheet
              .getRange(2, 1, riepSheet.getLastRow() - 1, APP_CONFIG.HEADERS.RIEPILOGO.length)
              .getDisplayValues()
          : [];
    }

    // Usa getDisplayValues() cosi File_CSV mostra il nome file pulito e non la formula =HYPERLINK(...)
    const corsaRows =
      sheets.corsa.getLastRow() > 1
        ? sheets.corsa
            .getRange(2, 1, sheets.corsa.getLastRow() - 1, APP_CONFIG.HEADERS.CORSA.length)
            .getDisplayValues()
        : [];
    const calcioRows =
      sheets.calcio && sheets.calcio.getLastRow() > 1
        ? sheets.calcio
            .getRange(2, 1, sheets.calcio.getLastRow() - 1, APP_CONFIG.HEADERS.CALCIO.length)
            .getDisplayValues()
        : [];
    const parzialiRows =
      sheets.parziali.getLastRow() > 1
        ? sheets.parziali
            .getRange(2, 1, sheets.parziali.getLastRow() - 1, APP_CONFIG.HEADERS.PARZIALI_CORSA.length)
            .getDisplayValues()
        : [];
    const diarioSheet = sheets.diarioExtra || ss.getSheetByName(APP_CONFIG.SHEETS.DIARIO_EXTRA);
    const diarioExtraRows =
      diarioSheet && diarioSheet.getLastRow() > 1
        ? diarioSheet
            .getRange(2, 1, diarioSheet.getLastRow() - 1, APP_CONFIG.HEADERS.DIARIO_EXTRA.length)
            .getDisplayValues()
        : [];

    const built = buildAiMirrorDocContent({
      updatedAt: formatLocalDateTime(new Date()),
      riepilogoRows: riepilogoRows,
      corsaRows: corsaRows,
      calcioRows: calcioRows,
      parzialiRows: parzialiRows,
      diarioExtraRows: diarioExtraRows,
      maxSplitRuns: maxSplitRuns,
      soccerEnabled: isSoccerEnabled_(),
      footbarEnabled: isFootbarEnabled_()
    });

    const target = getOrCreateAiMirrorDoc_(ss);
    const body = target.doc.getBody();
    body.clear();
    body.setText(built.text);
    target.doc.saveAndClose();

    return {
      ok: true,
      docId: target.docId,
      docUrl: target.docUrl,
      created: target.created,
      charCount: built.stats.charCount,
      splitsRunsIncluded: built.stats.splitsRunsIncluded,
      error: ''
    };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    Logger.log('Avviso aggiornamento Storico_Allenamenti_AI: ' + msg);
    return {
      ok: false,
      docId: getProp(PROP_KEYS.AI_DOC_ID, ''),
      docUrl: '',
      created: false,
      charCount: 0,
      splitsRunsIncluded: 0,
      error: msg
    };
  }
}
