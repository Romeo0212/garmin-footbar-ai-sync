/**
 * SheetWriter.gs
 * Gestione del Google Sheet (`Registro_Allenamenti`): creazione/verifica automatica delle schede
 * (`Corsa`, `Parziali_Corsa`, `Calcio`), lettura ID gia importati per sync incrementale,
 * pulizia parziali obsoleti in caso di re-import, e scrittura fogli di debug Garmin e Footbar.
 */

/**
 * Apre il Google Sheet configurato via SPREADSHEET_ID oppure quello attivo (bound).
 * Se aperto come bound, memorizza automaticamente SPREADSHEET_ID per le chiamate Web App (doGet).
 *
 * @return {GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getTargetSpreadsheet() {
  const configuredId = getProp(PROP_KEYS.SPREADSHEET_ID);
  if (configuredId) {
    return SpreadsheetApp.openById(configuredId);
  }

  let active = null;
  try {
    active = SpreadsheetApp.getActiveSpreadsheet();
  } catch (e) {
    active = null;
  }

  if (active) {
    setProp(PROP_KEYS.SPREADSHEET_ID, active.getId());
    return active;
  }

  throw new Error(
    'SPREADSHEET_ID non configurato e nessuno Sheet attivo trovato. ' +
      'Imposta SPREADSHEET_ID nelle Script Properties oppure esegui initConfigTemplate() dallo Sheet.'
  );
}

/**
 * Crea o verifica una singola scheda con intestazioni formattate e riga 1 bloccata.
 * Non sovrascrive mai i dati gia presenti.
 *
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @param {string} sheetName
 * @param {Array<string>} expectedHeaders
 * @return {GoogleAppsScript.Spreadsheet.Sheet}
 */
function ensureSheetWithHeaders_(ss, sheetName, expectedHeaders) {
  let sheet = ss.getSheetByName(sheetName);
  const created = !sheet;
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }

  const lastRow = sheet.getLastRow();
  if (created || lastRow === 0) {
    const headerRange = sheet.getRange(1, 1, 1, expectedHeaders.length);
    headerRange.setValues([expectedHeaders]);
    headerRange
      .setFontWeight('bold')
      .setBackground('#1e293b')
      .setFontColor('#ffffff')
      .setHorizontalAlignment('left');
    sheet.setFrozenRows(1);
    return sheet;
  }

  const existingColCount = Math.max(1, sheet.getLastColumn());
  const existingHeaders = sheet.getRange(1, 1, 1, existingColCount).getValues()[0];

  const allBlank = existingHeaders.every(function (h) {
    return String(h || '').trim() === '';
  });

  if (allBlank) {
    if (sheet.getMaxColumns && expectedHeaders.length > sheet.getMaxColumns()) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), expectedHeaders.length - sheet.getMaxColumns());
    }
    const headerRange = sheet.getRange(1, 1, 1, expectedHeaders.length);
    headerRange.setValues([expectedHeaders]);
    headerRange
      .setFontWeight('bold')
      .setBackground('#1e293b')
      .setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  } else {
    // Migrazione sicura: se `Note_AI` esiste gia ma `Feedback_Utente` no, inserisci `Feedback_Utente`
    // subito prima di `Note_AI` con insertColumnBefore() cosi tutti i valori esistenti di `Note_AI`
    // slittano intatti senza andare persi.
    const expectsFeedback = expectedHeaders.indexOf('Feedback_Utente') !== -1;
    const expectsNoteAi = expectedHeaders.indexOf('Note_AI') !== -1;
    let currentHeaders = existingHeaders.map(function (h) {
      return String(h || '').trim();
    });

    if (expectsFeedback && expectsNoteAi) {
      const hasFeedback = currentHeaders.indexOf('Feedback_Utente') !== -1;
      const noteAiIdx = currentHeaders.indexOf('Note_AI');
      if (!hasFeedback && noteAiIdx !== -1) {
        const noteAiCol = noteAiIdx + 1; // 1-based
        sheet.insertColumnBefore(noteAiCol);
        sheet
          .getRange(1, noteAiCol)
          .setValue('Feedback_Utente')
          .setFontWeight('bold')
          .setBackground('#1e293b')
          .setFontColor('#ffffff')
          .setHorizontalAlignment('left');
        if (lastRow > 1) {
          sheet.getRange(2, noteAiCol, lastRow - 1, 1).setNumberFormat('@');
        }
        currentHeaders.splice(noteAiIdx, 0, 'Feedback_Utente');
      }
    }

    if (sheet.getMaxColumns && expectedHeaders.length > sheet.getMaxColumns()) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), expectedHeaders.length - sheet.getMaxColumns());
    }

    // Migrazione non distruttiva per eventuali nuove colonne finali mancanti
    let mismatch = false;
    for (let i = 0; i < expectedHeaders.length; i++) {
      const cur = String(currentHeaders[i] || '').trim();
      if (cur === expectedHeaders[i]) continue;
      if (cur === '') {
        const cell = sheet.getRange(1, i + 1);
        cell
          .setValue(expectedHeaders[i])
          .setFontWeight('bold')
          .setBackground('#1e293b')
          .setFontColor('#ffffff')
          .setHorizontalAlignment('left');
      } else {
        mismatch = true;
      }
    }
    if (mismatch) {
      Logger.log(
        'ATTENZIONE: intestazioni della scheda "' +
          sheetName +
          '" diverse dallo schema atteso. Verifica manualmente la riga 1.'
      );
    }
  }

  return sheet;
}

/**
 * Crea o verifica automaticamente le schede dati: Corsa, Parziali_Corsa, Diario_Extra
 * e (se `isSoccerEnabled_()` e true) Calcio. Se `isSoccerEnabled_()` e false non crea
 * la scheda Calcio qualora non esista gia.
 * @return {{ss: GoogleAppsScript.Spreadsheet.Spreadsheet, corsa: GoogleAppsScript.Spreadsheet.Sheet, parziali: GoogleAppsScript.Spreadsheet.Sheet, calcio: GoogleAppsScript.Spreadsheet.Sheet|null, diarioExtra: GoogleAppsScript.Spreadsheet.Sheet}}
 */
function ensureAllSheets() {
  const ss = getTargetSpreadsheet();
  const corsa = ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.CORSA, APP_CONFIG.HEADERS.CORSA);
  const parziali = ensureSheetWithHeaders_(
    ss,
    APP_CONFIG.SHEETS.PARZIALI_CORSA,
    APP_CONFIG.HEADERS.PARZIALI_CORSA
  );
  const calcio = isSoccerEnabled_()
    ? ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.CALCIO, APP_CONFIG.HEADERS.CALCIO)
    : ss.getSheetByName(APP_CONFIG.SHEETS.CALCIO) || null;
  const diarioExtra = ensureSheetWithHeaders_(
    ss,
    APP_CONFIG.SHEETS.DIARIO_EXTRA,
    APP_CONFIG.HEADERS.DIARIO_EXTRA
  );

  return {
    ss: ss,
    corsa: corsa,
    parziali: parziali,
    calcio: calcio,
    diarioExtra: diarioExtra
  };
}

/**
 * Legge tutti gli ID_Attivita gia presenti nelle schede `Corsa` e `Calcio` PRIMA di scaricare
 * dettagli dalle API Garmin o Footbar.
 *
 * @param {{corsa: GoogleAppsScript.Spreadsheet.Sheet, calcio: GoogleAppsScript.Spreadsheet.Sheet}} sheets
 * @return {{corsaIds: Object<string, boolean>, calcioIds: Object<string, boolean>}}
 */
function getExistingActivitySnapshot(sheets) {
  const corsaIds = {};
  const calcioIds = {};

  // 1) ID gia presenti in Corsa
  const corsaLastRow = sheets.corsa.getLastRow();
  if (corsaLastRow > 1) {
    const vals = sheets.corsa.getRange(2, 1, corsaLastRow - 1, 1).getValues();
    for (let i = 0; i < vals.length; i++) {
      const id = String(vals[i][0] || '').trim();
      if (!id) continue;
      corsaIds[id] = true;
      const rawNum = id.replace(/^garmin_/i, '');
      if (rawNum !== id) {
        corsaIds['raw_garmin_' + rawNum] = true;
      } else {
        corsaIds['garmin_' + id] = true;
      }
    }
  }

  // 2) ID gia presenti in Calcio (Garmin e Footbar)
  const calcioLastRow = sheets.calcio ? sheets.calcio.getLastRow() : 0;
  if (sheets.calcio && calcioLastRow > 1) {
    // Col 1 = ID_Attivita, Col 4 = Fonte
    const vals = sheets.calcio.getRange(2, 1, calcioLastRow - 1, 4).getValues();
    for (let j = 0; j < vals.length; j++) {
      const id = String(vals[j][0] || '').trim();
      const fonte = String(vals[j][3] || '').trim().toLowerCase();
      if (!id) continue;

      calcioIds[id] = true;
      if (/^footbar_/i.test(id)) {
        calcioIds['raw_footbar_' + id.replace(/^footbar_/i, '')] = true;
      } else if (/^garmin_/i.test(id)) {
        calcioIds['raw_garmin_' + id.replace(/^garmin_/i, '')] = true;
      } else if (fonte === 'footbar') {
        calcioIds['footbar_' + id] = true;
        calcioIds['raw_footbar_' + id] = true;
      } else if (fonte === 'garmin') {
        calcioIds['garmin_' + id] = true;
        calcioIds['raw_garmin_' + id] = true;
      }
    }
  }

  return {
    corsaIds: corsaIds,
    calcioIds: calcioIds
  };
}

/**
 * Verifica se un'attivita Garmin e gia presente in Corsa o Calcio.
 * @param {Object} snapshot
 * @param {string|number} numericGarminId
 * @return {boolean}
 */
function isGarminIdAlreadyImported(snapshot, numericGarminId) {
  const raw = String(numericGarminId);
  const prefixed = 'garmin_' + raw;
  return Boolean(
    snapshot.corsaIds[prefixed] ||
      snapshot.corsaIds['raw_garmin_' + raw] ||
      snapshot.calcioIds[prefixed] ||
      snapshot.calcioIds['raw_garmin_' + raw]
  );
}

/**
 * Verifica se una sessione Footbar e gia presente in Calcio.
 * @param {Object} snapshot
 * @param {string|number} numericFootbarId
 * @return {boolean}
 */
function isFootbarIdAlreadyImported(snapshot, numericFootbarId) {
  const raw = String(numericFootbarId);
  const prefixed = 'footbar_' + raw;
  return Boolean(snapshot.calcioIds[prefixed] || snapshot.calcioIds['raw_footbar_' + raw]);
}

/**
 * Rimuove eventuali righe residue in `Parziali_Corsa` per un dato `ID_Attivita`.
 * Garantisce che se l'utente elimina una riga da `Corsa` per re-importare una corsa ritagliata,
 * i vecchi parziali vengano sostituiti in modo pulito senza duplicati.
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} parzialiSheet
 * @param {string} idAttivita
 * @return {number} Numero di righe rimosse
 */
function deleteOrphanParzialiForActivity_(parzialiSheet, idAttivita) {
  const lastRow = parzialiSheet.getLastRow();
  if (lastRow <= 1) return 0;

  const ids = parzialiSheet.getRange(2, 1, lastRow - 1, 1).getValues();
  const rowsToDelete = [];
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0] || '').trim() === idAttivita) {
      rowsToDelete.push(i + 2);
    }
  }

  if (rowsToDelete.length === 0) return 0;

  // Cancella dal basso verso l'alto raggruppando righe contigue
  let deleted = 0;
  let blockEnd = rowsToDelete[rowsToDelete.length - 1];
  let blockStart = blockEnd;

  for (let k = rowsToDelete.length - 2; k >= 0; k--) {
    if (rowsToDelete[k] === blockStart - 1) {
      blockStart = rowsToDelete[k];
    } else {
      const count = blockEnd - blockStart + 1;
      parzialiSheet.deleteRows(blockStart, count);
      deleted += count;
      blockEnd = rowsToDelete[k];
      blockStart = blockEnd;
    }
  }
  const lastCount = blockEnd - blockStart + 1;
  parzialiSheet.deleteRows(blockStart, lastCount);
  deleted += lastCount;

  return deleted;
}

/**
 * Imposta un link cliccabile indipendente dal locale tramite `RichTextValue` (mai formule `=HYPERLINK(...)`
 * che danno `#ERROR!` in Google Sheets in italiano). In `getDisplayValues()` e `Storico_Allenamenti_AI`
 * compare il nome file pulito.
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number} rowIdx Indice riga 1-based
 * @param {number} colIdx Indice colonna 1-based
 * @param {{fileName: string, fileUrl: string}|null|undefined} csvInfo
 */
function setCsvLinkCell_(sheet, rowIdx, colIdx, csvInfo) {
  if (!csvInfo || !csvInfo.fileName) return;
  const cell = sheet.getRange(rowIdx, colIdx);
  if (csvInfo.fileUrl) {
    const richText = SpreadsheetApp.newRichTextValue()
      .setText(String(csvInfo.fileName))
      .setLinkUrl(String(csvInfo.fileUrl))
      .build();
    cell.setRichTextValue(richText);
  } else {
    cell.setNumberFormat('@');
    cell.setValue(String(csvInfo.fileName));
  }
}

/**
 * Scrive una sessione di corsa in `Corsa` e i suoi lap/split in `Parziali_Corsa`,
 * applicando il link cliccabile `RichTextValue` su `File_CSV` (col 15) ed eseguendo subito `flush()`.
 *
 * @param {{corsa: GoogleAppsScript.Spreadsheet.Sheet, parziali: GoogleAppsScript.Spreadsheet.Sheet}} sheets
 * @param {Array<*>} runRow
 * @param {Array<Array<*>>} splitRows
 * @param {{fileName: string, fileUrl: string}|null=} csvInfo
 */
function appendCorsaSession(sheets, runRow, splitRows, csvInfo) {
  const idAttivita = String(runRow[0]);

  // Pulisce eventuali parziali rimasti da un precedente import eliminato da Corsa
  deleteOrphanParzialiForActivity_(sheets.parziali, idAttivita);

  const targetRow = sheets.corsa.getLastRow() + 1;
  // Forza formato testo su ID_Attivita (1), Data_Ora (2), Titolo (3), Passo_Medio (9), Note (14), Feedback_Utente (16), Note_AI (17)
  sheets.corsa.getRange(targetRow, 1, 1, 3).setNumberFormat('@');
  sheets.corsa.getRange(targetRow, 9).setNumberFormat('@');
  sheets.corsa.getRange(targetRow, 14).setNumberFormat('@');
  sheets.corsa.getRange(targetRow, 16, 1, 2).setNumberFormat('@');

  sheets.corsa.getRange(targetRow, 1, 1, runRow.length).setValues([runRow]);
  if (csvInfo && csvInfo.fileName && csvInfo.fileUrl) {
    setCsvLinkCell_(sheets.corsa, targetRow, 15, csvInfo);
  }

  if (Array.isArray(splitRows) && splitRows.length > 0) {
    const startSplitRow = sheets.parziali.getLastRow() + 1;
    sheets.parziali.getRange(startSplitRow, 1, splitRows.length, 1).setNumberFormat('@');
    sheets.parziali.getRange(startSplitRow, 2, splitRows.length, 1).setNumberFormat('@');
    sheets.parziali.getRange(startSplitRow, 8, splitRows.length, 1).setNumberFormat('@');
    sheets.parziali
      .getRange(startSplitRow, 1, splitRows.length, APP_CONFIG.HEADERS.PARZIALI_CORSA.length)
      .setValues(splitRows);
  }

  SpreadsheetApp.flush();
}

/**
 * Scrive una riga in `Calcio` (Garmin o Footbar), applicando eventuale link `RichTextValue`
 * su `File_CSV` (col 22), ed esegue subito `flush()`.
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} calcioSheet
 * @param {Array<*>} calcioRow
 * @param {{fileName: string, fileUrl: string}|null=} csvInfo
 */
function appendCalcioRow(calcioSheet, calcioRow, csvInfo) {
  const targetRow = calcioSheet.getLastRow() + 1;
  // Forza formato testo su ID_Attivita (1), Data_Ora (2), Titolo (3), Note (21), Feedback_Utente (23), Note_AI (24)
  calcioSheet.getRange(targetRow, 1, 1, 3).setNumberFormat('@');
  calcioSheet.getRange(targetRow, 21).setNumberFormat('@');
  calcioSheet.getRange(targetRow, 23, 1, 2).setNumberFormat('@');
  calcioSheet.getRange(targetRow, 1, 1, calcioRow.length).setValues([calcioRow]);
  if (csvInfo && csvInfo.fileName && csvInfo.fileUrl) {
    setCsvLinkCell_(calcioSheet, targetRow, 22, csvInfo);
  }
  SpreadsheetApp.flush();
}

/**
 * Verifica se una cella `File_CSV` richiede riparazione/migrazione a `RichTextValue`:
 * - contiene un errore formula (`#ERROR!`, `#NAME?`, ecc.)
 * - contiene una vecchia formula `=HYPERLINK(...)`
 * - e vuota su una riga Garmin (per ricollegarla a un CSV gia presente su Drive)
 *
 * @param {string} displayVal
 * @param {string} formulaVal
 * @param {boolean} isGarminRow
 * @return {boolean}
 */
function needsCsvLinkRepair_(displayVal, formulaVal, isGarminRow) {
  const disp = String(displayVal || '').trim();
  const form = String(formulaVal || '').trim();
  if (disp.indexOf('#') === 0) return true;
  if (/^=\s*HYPERLINK\s*\(/i.test(form)) return true;
  if (isGarminRow && disp === '' && form === '') return true;
  return false;
}

/**
 * Ripara automaticamente eventuali celle `#ERROR!` o vecchie formule `=HYPERLINK(...)` nella colonna
 * `File_CSV` di `Corsa` (col 15) e `Calcio` (col 22), ricollegandole ai file CSV gia presenti in
 * `Allenamenti/CSV/` tramite `ID_Attivita` (zero chiamate API a Garmin).
 *
 * @param {{corsa: GoogleAppsScript.Spreadsheet.Sheet, calcio: GoogleAppsScript.Spreadsheet.Sheet}} sheets
 * @return {{repairedCorsa: number, repairedCalcio: number, totalRepaired: number, unresolved: number}}
 */
function repairBrokenCsvLinks(sheets) {
  const targets = [];

  // 1) Scansiona Corsa (col 1 = ID_Attivita, col 15 = File_CSV)
  if (sheets.corsa && sheets.corsa.getLastRow() > 1) {
    const n = sheets.corsa.getLastRow() - 1;
    const ids = sheets.corsa.getRange(2, 1, n, 1).getDisplayValues();
    const csvRange = sheets.corsa.getRange(2, 15, n, 1);
    const csvDisplay = csvRange.getDisplayValues();
    const csvFormulas = csvRange.getFormulas();
    for (let i = 0; i < n; i++) {
      const id = String(ids[i][0] || '').trim();
      if (!id) continue;
      const isGarmin = /^garmin_/i.test(id) || /^\d+$/.test(id);
      if (needsCsvLinkRepair_(csvDisplay[i][0], csvFormulas[i][0], isGarmin)) {
        targets.push({
          sheetKey: 'corsa',
          sheet: sheets.corsa,
          rowIdx: i + 2,
          colIdx: 15,
          numericId: id.replace(/^garmin_/i, ''),
          hadError: String(csvDisplay[i][0] || '').trim().indexOf('#') === 0
        });
      }
    }
  }

  // 2) Scansiona Calcio (col 1 = ID_Attivita, col 4 = Fonte, col 22 = File_CSV)
  if (sheets.calcio && sheets.calcio.getLastRow() > 1) {
    const m = sheets.calcio.getLastRow() - 1;
    const meta = sheets.calcio.getRange(2, 1, m, 4).getDisplayValues();
    const csvRange = sheets.calcio.getRange(2, 22, m, 1);
    const csvDisplay = csvRange.getDisplayValues();
    const csvFormulas = csvRange.getFormulas();
    for (let j = 0; j < m; j++) {
      const id = String(meta[j][0] || '').trim();
      const fonte = String(meta[j][3] || '').trim().toLowerCase();
      if (!id) continue;
      const isGarmin = fonte === 'garmin' || /^garmin_/i.test(id);
      if (needsCsvLinkRepair_(csvDisplay[j][0], csvFormulas[j][0], isGarmin)) {
        targets.push({
          sheetKey: 'calcio',
          sheet: sheets.calcio,
          rowIdx: j + 2,
          colIdx: 22,
          numericId: id.replace(/^garmin_/i, ''),
          hadError: String(csvDisplay[j][0] || '').trim().indexOf('#') === 0
        });
      }
    }
  }

  if (targets.length === 0) {
    return { repairedCorsa: 0, repairedCalcio: 0, totalRepaired: 0, unresolved: 0 };
  }

  // Indicizza Drive UNA sola volta solo se esistono celle da riparare
  const csvIndex = buildCsvFileIndexByActivityId();
  let repairedCorsa = 0;
  let repairedCalcio = 0;
  let unresolved = 0;

  for (let k = 0; k < targets.length; k++) {
    const t = targets[k];
    const match = csvIndex[t.numericId];
    if (match) {
      setCsvLinkCell_(t.sheet, t.rowIdx, t.colIdx, match);
      if (t.sheetKey === 'corsa') repairedCorsa++;
      else repairedCalcio++;
    } else if (t.hadError) {
      // Se la cella era #ERROR! ma il CSV non e su Drive, ripulisci almeno l'errore
      t.sheet.getRange(t.rowIdx, t.colIdx).clearContent();
      unresolved++;
    }
  }

  if (repairedCorsa > 0 || repairedCalcio > 0 || unresolved > 0) {
    SpreadsheetApp.flush();
  }

  return {
    repairedCorsa: repairedCorsa,
    repairedCalcio: repairedCalcio,
    totalRepaired: repairedCorsa + repairedCalcio,
    unresolved: unresolved
  };
}

/**
 * Restituisce il numero di righe dati presenti nelle 3 schede principali.
 * @return {{corsa: number, parzialiCorsa: number, calcio: number}}
 */
function getSheetRowCounts() {
  const sheets = ensureAllSheets();
  return {
    corsa: Math.max(0, sheets.corsa.getLastRow() - 1),
    parzialiCorsa: Math.max(0, sheets.parziali.getLastRow() - 1),
    calcio: sheets.calcio ? Math.max(0, sheets.calcio.getLastRow() - 1) : 0,
    diarioExtra: sheets.diarioExtra ? Math.max(0, sheets.diarioExtra.getLastRow() - 1) : 0
  };
}

/**
 * Appende una stringa JSON lunga suddividendola in chunk <= 40.000 caratteri (limite cella Sheets = 50.000).
 * @param {Array<Array<*>>} rows
 * @param {string} title
 * @param {*} obj
 */
function pushJsonChunksToDebugRows_(rows, title, obj) {
  rows.push(['', '', '']);
  rows.push([title, '', '']);
  const pretty = JSON.stringify(obj || {}, null, 2);
  const chunkSize = 40000;
  for (let offset = 0; offset < pretty.length; offset += chunkSize) {
    rows.push([pretty.substring(offset, offset + chunkSize), '', '']);
  }
}

/**
 * Scrive il report di debug di un'attivita Garmin nella scheda `Debug_Garmin_JSON`.
 * @param {Object} report Output di debugInspectGarminActivity()
 */
function writeGarminDebugSheet(report) {
  const ss = getTargetSpreadsheet();
  let sheet = ss.getSheetByName(APP_CONFIG.SHEETS.DEBUG_GARMIN);
  if (!sheet) {
    sheet = ss.insertSheet(APP_CONFIG.SHEETS.DEBUG_GARMIN);
  } else {
    sheet.clear();
  }

  const cls = report.classification || {};
  const ep = report.endpointStatuses || {};
  const fit = report.fitSummary || {};
  const rows = [
    ['DEBUG ATTIVITA GARMIN', 'Valore', 'Dettaglio'],
    ['Activity ID', String(report.activityId), ''],
    ['Ispezionata il', String(report.inspectedAt), ''],
    ['Classificazione', String(cls.category || ''), String(cls.reason || '')],
    ['Scheda destinazione', String(report.mappedTargetSheet || ''), 'typeKey=' + String(cls.typeKey || '')],
    [
      'Stato HTTP endpoint',
      'activity=' + ep.activity + ' | fitDownload=' + ep.fitDownload,
      'fitParse=' + String(ep.fitParse || '')
    ],
    [
      'File .FIT estratto',
      fit.parsedOk
        ? 'OK (' + fit.fileName + ', ' + fit.byteLength + ' B)'
        : 'FALLBACK (' + String(fit.error || 'n/d') + ')',
      'Lap FIT: ' + (fit.lapsCount || 0) + ' | Record FIT: ' + (fit.recordsCount || 0)
    ],
    ['Chiavi top-level detail', (report.rawDetailTopLevelKeys || []).join(', '), ''],
    ['Chiavi summaryDTO', (report.summaryDtoKeys || []).join(', '), ''],
    ['', '', ''],
    ['Colonna ' + String(report.mappedTargetSheet || ''), 'Valore Estratto', 'Note']
  ];

  const mapped = report.mappedColumns || {};
  Object.keys(mapped).forEach(function (colName) {
    rows.push([colName, mapped[colName] === undefined ? '' : mapped[colName], '']);
  });

  // Anteprima primi 3 lap estratti dal .fit (formattati per Parziali_Corsa)
  const sampleSplits = report.sampleSplitRows || [];
  rows.push(['', '', '']);
  rows.push(['ANTEPRIMA PRIMI 3 LAP ESTRATTI (' + (report.splitsExtractedCount || 0) + ' totali)', 'Distanza / Tempo / Passo', 'FC / Dislivello']);
  if (sampleSplits.length === 0) {
    rows.push(['(nessun lap estratto)', '', '']);
  } else {
    sampleSplits.forEach(function (sp) {
      rows.push([
        'Lap #' + sp[3] + ' (' + sp[2] + ')',
        sp[4] + ' m | mov ' + sp[5] + 's / tot ' + sp[6] + 's | passo ' + (sp[7] || '-'),
        'FC ' + (sp[8] || '-') + '/' + (sp[9] || '-') + ' | D+ ' + (sp[10] !== '' ? sp[10] + 'm' : '-')
      ]);
    });
  }

  if (report.fitFirst3Laps && report.fitFirst3Laps.length > 0) {
    pushJsonChunksToDebugRows_(rows, 'ANTEPRIMA GREZZA PRIMI 3 LAP FIT (msg 19)', report.fitFirst3Laps);
  }
  if (report.fitFirst3Records && report.fitFirst3Records.length > 0) {
    pushJsonChunksToDebugRows_(rows, 'ANTEPRIMA GREZZA PRIMI 3 RECORD FIT (msg 20)', report.fitFirst3Records);
  }
  pushJsonChunksToDebugRows_(rows, 'JSON GREZZO /activity-service/activity/{id}', report.rawDetail);
  if (report.rawListItem) {
    pushJsonChunksToDebugRows_(rows, 'JSON GREZZO activitylist-service', report.rawListItem);
  }

  sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  sheet.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
  sheet.getRange(11, 1, 1, 3).setFontWeight('bold').setBackground('#334155').setFontColor('#ffffff');
  sheet.setColumnWidth(1, 260);
  sheet.setColumnWidth(2, 300);
  sheet.setColumnWidth(3, 320);
  SpreadsheetApp.flush();
}

/**
 * Scrive il report di debug di una sessione Footbar nella scheda `Debug_Footbar_JSON`.
 * @param {Object} report Output di debugInspectFootbarSession()
 */
function writeFootbarDebugSheet(report) {
  const ss = getTargetSpreadsheet();
  let sheet = ss.getSheetByName(APP_CONFIG.SHEETS.DEBUG_FOOTBAR);
  if (!sheet) {
    sheet = ss.insertSheet(APP_CONFIG.SHEETS.DEBUG_FOOTBAR);
  } else {
    sheet.clear();
  }

  const rows = [
    ['DEBUG SESSIONE FOOTBAR', 'Valore', 'Dettaglio'],
    ['Session ID', String(report.sessionId), ''],
    ['Ispezionata il', String(report.inspectedAt), ''],
    ['Chiavi Top-Level JSON', (report.rawTopLevelKeys || []).join(', '), ''],
    ['', '', ''],
    ['Colonna Calcio', 'Valore Estratto', 'Campo Sorgente / Calcolo']
  ];

  const diagKeyByCol = {
    Durata_min: 'duration',
    Distanza_m: 'distanzaM',
    Tempo_Attivo_pct: 'tempoAttivoPct',
    Camminata_m: 'camminataM',
    Camminata_pct: 'camminataPct',
    Corsa_m: 'corsaM',
    Corsa_pct: 'corsaPct',
    Alta_Intensita_m: 'altaIntensitaM',
    Alta_Intensita_pct: 'altaIntensitaPct',
    Sprint_m: 'sprintM',
    Sprint_pct: 'sprintPct',
    HSR_Plus_m: 'hsrPlusM',
    Numero_Sprint: 'numeroSprint',
    Velocita_Max_kmh: 'velocitaMaxKmh'
  };

  const mapped = report.mappedColumns || {};
  const matched = report.matchedFields || {};
  APP_CONFIG.HEADERS.CALCIO.forEach(function (colName) {
    const dKey = diagKeyByCol[colName];
    const sourceInfo = dKey ? String(matched[dKey] || '(non trovato)') : '-';
    rows.push([colName, mapped[colName] === undefined ? '' : mapped[colName], sourceInfo]);
  });

  pushJsonChunksToDebugRows_(rows, 'JSON GREZZO FOOTBAR /v2/session/detail/', report.rawDetail);

  sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  sheet.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
  sheet.getRange(6, 1, 1, 3).setFontWeight('bold').setBackground('#334155').setFontColor('#ffffff');
  sheet.setColumnWidth(1, 260);
  sheet.setColumnWidth(2, 260);
  sheet.setColumnWidth(3, 320);
  SpreadsheetApp.flush();
}


/* ============================================================================
 * ORDINAMENTO DECRESCENTE E SCHEDA COMPATTA `Riepilogo` (< 20 RIGHE)
 * ============================================================================ */

/**
 * Ordina automaticamente i dati dalla riga 2 in giu (preservando formule HYPERLINK):
 * - `Corsa`: `Data_Ora` decrescente (col 2 DESC)
 * - `Calcio`: `Data_Ora` decrescente (col 2 DESC)
 * - `Parziali_Corsa`: `Data` DESC (col 2), `ID_Attivita` DESC (col 1), `Indice` ASC (col 4)
 *
 * @param {{corsa: GoogleAppsScript.Spreadsheet.Sheet, parziali: GoogleAppsScript.Spreadsheet.Sheet, calcio: GoogleAppsScript.Spreadsheet.Sheet}} sheets
 */
function sortAllDataSheets(sheets) {
  if (sheets.corsa && sheets.corsa.getLastRow() > 2) {
    const lastRow = sheets.corsa.getLastRow();
    const lastCol = Math.max(APP_CONFIG.HEADERS.CORSA.length, sheets.corsa.getLastColumn());
    sheets.corsa.getRange(2, 1, lastRow - 1, lastCol).sort({ column: 2, ascending: false });
  }

  if (sheets.calcio && sheets.calcio.getLastRow() > 2) {
    const lastRow = sheets.calcio.getLastRow();
    const lastCol = Math.max(APP_CONFIG.HEADERS.CALCIO.length, sheets.calcio.getLastColumn());
    sheets.calcio.getRange(2, 1, lastRow - 1, lastCol).sort({ column: 2, ascending: false });
  }

  if (sheets.parziali && sheets.parziali.getLastRow() > 2) {
    const lastRow = sheets.parziali.getLastRow();
    const lastCol = Math.max(APP_CONFIG.HEADERS.PARZIALI_CORSA.length, sheets.parziali.getLastColumn());
    sheets.parziali.getRange(2, 1, lastRow - 1, lastCol).sort([
      { column: 2, ascending: false },
      { column: 1, ascending: false },
      { column: 4, ascending: true }
    ]);
  }

  if (sheets.diarioExtra && sheets.diarioExtra.getLastRow() > 2) {
    const lastRow = sheets.diarioExtra.getLastRow();
    const lastCol = Math.max(APP_CONFIG.HEADERS.DIARIO_EXTRA.length, sheets.diarioExtra.getLastColumn());
    sheets.diarioExtra.getRange(2, 1, lastRow - 1, lastCol).sort({ column: 1, ascending: false });
  }

  SpreadsheetApp.flush();
}

/**
 * Converte una data "YYYY-MM-DD" (o timestamp/Date) nella settimana ISO "YYYY-Www" (es. "2026-W42").
 * @param {string|Date} rawDate
 * @return {string}
 */
function getIsoWeekKey_(rawDate) {
  const dateStr = formatLocalDate(rawDate);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (isNaN(dt.getTime())) return '';
  const dayNum = dt.getUTCDay() || 7; // Lun=1..Dom=7
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum); // Giovedi della settimana ISO
  const isoYear = dt.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((dt - yearStart) / 86400000 + 1) / 7);
  return isoYear + '-W' + String(weekNo).padStart(2, '0');
}

/**
 * Estrae la chiave mese "YYYY-MM" da una data/timestamp.
 * @param {string|Date} rawDate
 * @return {string}
 */
function getMonthKey_(rawDate) {
  const dateStr = formatLocalDate(rawDate);
  return /^\d{4}-\d{2}/.test(dateStr) ? dateStr.substring(0, 7) : '';
}

/**
 * Crea un accumulatore vuoto per una riga della scheda `Riepilogo`.
 * @param {string} periodoLabel
 * @return {Object}
 */
function createRiepilogoBucket_(periodoLabel) {
  return {
    periodo: periodoLabel,
    corseN: 0,
    corsaKm: 0,
    corsaMovingSec: 0,
    corsaHrWeightedSum: 0,
    corsaHrWeightSec: 0,
    corsaHrSimpleSum: 0,
    corsaHrCount: 0,
    calcioGarminN: 0,
    calcioFootbarN: 0,
    footbarDistM: 0,
    footbarHsrPlusM: 0,
    footbarSprintTot: 0,
    footbarVmaxKmh: null
  };
}

/**
 * Aggiunge una riga di `Corsa` a un accumulatore Riepilogo.
 * @param {Object} bucket
 * @param {Array<*>} row
 */
function addCorsaRowToBucket_(bucket, row) {
  bucket.corseN++;
  const km = Number(row[5]);
  const movSec = Number(row[6]);
  const hrAvg = Number(row[10]);

  if (isFinite(km) && km > 0) bucket.corsaKm += km;
  if (isFinite(movSec) && movSec > 0) bucket.corsaMovingSec += movSec;
  if (row[10] !== '' && row[10] !== null && row[10] !== undefined && isFinite(hrAvg) && hrAvg > 0) {
    if (isFinite(movSec) && movSec > 0) {
      bucket.corsaHrWeightedSum += hrAvg * movSec;
      bucket.corsaHrWeightSec += movSec;
    }
    bucket.corsaHrSimpleSum += hrAvg;
    bucket.corsaHrCount++;
  }
}

/**
 * Aggiunge una riga di `Calcio` a un accumulatore Riepilogo.
 * @param {Object} bucket
 * @param {Array<*>} row
 */
function addCalcioRowToBucket_(bucket, row) {
  const fonte = String(row[3] || '').trim().toLowerCase();
  if (fonte === 'footbar') {
    bucket.calcioFootbarN++;
    const distM = Number(row[5]);
    const hsrM = Number(row[15]);
    const sprints = Number(row[16]);
    const vmax = Number(row[17]);

    if (isFinite(distM) && distM > 0) bucket.footbarDistM += distM;
    if (isFinite(hsrM) && hsrM > 0) bucket.footbarHsrPlusM += hsrM;
    if (isFinite(sprints) && sprints > 0) bucket.footbarSprintTot += Math.round(sprints);
    if (isFinite(vmax) && vmax > 0) {
      if (bucket.footbarVmaxKmh === null || vmax > bucket.footbarVmaxKmh) {
        bucket.footbarVmaxKmh = vmax;
      }
    }
  } else {
    bucket.calcioGarminN++;
  }
}

/**
 * Converte un accumulatore nella riga finale a 12 colonne della scheda `Riepilogo`.
 * @param {Object} b
 * @return {Array<*>}
 */
function bucketToRiepilogoRow_(b) {
  const corsaKm = b.corseN > 0 ? roundNumber(b.corsaKm, 2) : 0;
  const corsaMin = b.corseN > 0 ? roundNumber(b.corsaMovingSec / 60, 1) : 0;
  const corsaPasso =
    b.corsaMovingSec > 0 && b.corsaKm > 0
      ? formatPaceMinPerKm(b.corsaMovingSec, b.corsaKm * 1000)
      : '';
  let corsaFc = '';
  if (b.corsaHrWeightSec > 0) {
    corsaFc = roundNumber(b.corsaHrWeightedSum / b.corsaHrWeightSec, 1);
  } else if (b.corsaHrCount > 0) {
    corsaFc = roundNumber(b.corsaHrSimpleSum / b.corsaHrCount, 1);
  }

  return [
    b.periodo, // 1 Periodo
    b.corseN, // 2 Corse_N
    corsaKm, // 3 Corsa_km
    corsaMin, // 4 Corsa_Tempo_min
    corsaPasso, // 5 Corsa_Passo_Medio
    corsaFc, // 6 Corsa_FC_Media
    b.calcioGarminN, // 7 Calcio_Garmin_N
    b.calcioFootbarN, // 8 Calcio_Footbar_N
    b.calcioFootbarN > 0 ? roundNumber(b.footbarDistM / 1000, 2) : 0, // 9 Footbar_Dist_km
    b.calcioFootbarN > 0 ? roundNumber(b.footbarHsrPlusM, 0) : 0, // 10 Footbar_HSR_Plus_m
    b.calcioFootbarN > 0 ? b.footbarSprintTot : 0, // 11 Footbar_Sprint_Tot
    b.footbarVmaxKmh !== null ? roundNumber(b.footbarVmaxKmh, 2) : '' // 12 Footbar_Vmax_kmh
  ];
}

/**
 * Calcola le righe compatte per la scheda `Riepilogo` (sempre <= 15 righe dati, <= 16 totali con header):
 * - Ultime 8 settimane ISO (`YYYY-Www`) con dati
 * - Ultimi 6 mesi (`YYYY-MM`) con dati
 * - Riga `Totale periodo`
 *
 * @param {Array<Array<*>>} corsaDataRows Righe dati di Corsa (senza intestazione)
 * @param {Array<Array<*>>} calcioDataRows Righe dati di Calcio (senza intestazione)
 * @return {{rows: Array<Array<*>>, weeklyCount: number, monthlyCount: number}}
 */
function buildRiepilogoRows(corsaDataRows, calcioDataRows) {
  const weekBuckets = {};
  const monthBuckets = {};
  const totalBucket = createRiepilogoBucket_('Totale periodo');

  function getOrInit(map, key) {
    if (!map[key]) map[key] = createRiepilogoBucket_(key);
    return map[key];
  }

  const corse = Array.isArray(corsaDataRows) ? corsaDataRows : [];
  for (let i = 0; i < corse.length; i++) {
    const row = corse[i];
    if (!row || !row[0]) continue;
    addCorsaRowToBucket_(totalBucket, row);
    const wk = getIsoWeekKey_(row[1]);
    if (wk) addCorsaRowToBucket_(getOrInit(weekBuckets, wk), row);
    const mo = getMonthKey_(row[1]);
    if (mo) addCorsaRowToBucket_(getOrInit(monthBuckets, mo), row);
  }

  const calcio = Array.isArray(calcioDataRows) ? calcioDataRows : [];
  for (let j = 0; j < calcio.length; j++) {
    const row = calcio[j];
    if (!row || !row[0]) continue;
    addCalcioRowToBucket_(totalBucket, row);
    const wk = getIsoWeekKey_(row[1]);
    if (wk) addCalcioRowToBucket_(getOrInit(weekBuckets, wk), row);
    const mo = getMonthKey_(row[1]);
    if (mo) addCalcioRowToBucket_(getOrInit(monthBuckets, mo), row);
  }

  const weekKeys = Object.keys(weekBuckets).sort().reverse().slice(0, 8);
  const monthKeys = Object.keys(monthBuckets).sort().reverse().slice(0, 6);

  const outRows = [];
  weekKeys.forEach(function (wk) {
    outRows.push(bucketToRiepilogoRow_(weekBuckets[wk]));
  });
  monthKeys.forEach(function (mo) {
    outRows.push(bucketToRiepilogoRow_(monthBuckets[mo]));
  });
  outRows.push(bucketToRiepilogoRow_(totalBucket));

  return {
    rows: outRows,
    weeklyCount: weekKeys.length,
    monthlyCount: monthKeys.length
  };
}

/**
 * Crea (come prima scheda se assente) e rigenera interamente la scheda compatta `Riepilogo`
 * (sempre sotto le 20 righe totali) a partire dai dati correnti di `Corsa` e `Calcio`.
 *
 * @param {{ss: GoogleAppsScript.Spreadsheet.Spreadsheet, corsa: GoogleAppsScript.Spreadsheet.Sheet, calcio: GoogleAppsScript.Spreadsheet.Sheet}} sheets
 * @return {{ok: boolean, rowsCount: number, weeklyCount: number, monthlyCount: number, dataRows: Array<Array<*>>}}
 */
function rebuildRiepilogoSheet(sheets) {
  const ss = sheets.ss || getTargetSpreadsheet();
  let sheet = ss.getSheetByName(APP_CONFIG.SHEETS.RIEPILOGO);
  const wasCreated = !sheet;
  if (!sheet) {
    sheet = ss.insertSheet(APP_CONFIG.SHEETS.RIEPILOGO, 0);
  }

  const corsaData =
    sheets.corsa.getLastRow() > 1
      ? sheets.corsa
          .getRange(2, 1, sheets.corsa.getLastRow() - 1, APP_CONFIG.HEADERS.CORSA.length)
          .getValues()
      : [];
  const calcioData =
    sheets.calcio && sheets.calcio.getLastRow() > 1
      ? sheets.calcio
          .getRange(2, 1, sheets.calcio.getLastRow() - 1, APP_CONFIG.HEADERS.CALCIO.length)
          .getValues()
      : [];

  const computed = buildRiepilogoRows(corsaData, calcioData);
  const headers = APP_CONFIG.HEADERS.RIEPILOGO;
  const allRows = [headers].concat(computed.rows);

  sheet.clear();
  // Forza testo su Periodo (col 1) e Corsa_Passo_Medio (col 5)
  sheet.getRange(2, 1, computed.rows.length, 1).setNumberFormat('@');
  sheet.getRange(2, 5, computed.rows.length, 1).setNumberFormat('@');
  sheet.getRange(1, 1, allRows.length, headers.length).setValues(allRows);

  // Stile leggero e chiaro
  sheet
    .getRange(1, 1, 1, headers.length)
    .setFontWeight('bold')
    .setBackground('#1e293b')
    .setFontColor('#ffffff');
  sheet.setFrozenRows(1);

  // Sfondo leggero sulla sezione mensile e grassetto sulla riga Totale periodo
  if (computed.monthlyCount > 0) {
    const firstMonthRow = 2 + computed.weeklyCount;
    sheet
      .getRange(firstMonthRow, 1, computed.monthlyCount, headers.length)
      .setBackground('#f8fafc');
  }
  const totalRowIdx = allRows.length;
  sheet
    .getRange(totalRowIdx, 1, 1, headers.length)
    .setFontWeight('bold')
    .setBackground('#e2e8f0');

  if (wasCreated) {
    try {
      ss.setActiveSheet(sheet);
      ss.moveActiveSheet(1);
    } catch (e) {
      // Ignora se non spostabile in contesto headless
    }
  }

  SpreadsheetApp.flush();

  return {
    ok: true,
    rowsCount: allRows.length,
    weeklyCount: computed.weeklyCount,
    monthlyCount: computed.monthlyCount,
    dataRows: computed.rows
  };
}

/* ============================================================================
 * MODULI INTERATTIVI WEB APP: FEEDBACK_UTENTE (`Ultime 5`) E `Diario_Extra`
 * ============================================================================ */

/**
 * Formatta i campi strutturati del feedback utente in una stringa compatta e leggibile
 * per la colonna `Feedback_Utente` (es. `RPE 7/10 | Tag: Gambe pesanti, Qualità | Nota: ...`).
 * Omette automaticamente le parti vuote.
 *
 * @param {{rpe?: number|string|null, tags?: Array<string>, note?: string}} input
 * @return {string}
 */
function formatUserFeedback(input) {
  const data = input || {};
  const parts = [];

  const rpeNum =
    data.rpe !== null && data.rpe !== undefined && String(data.rpe).trim() !== ''
      ? parseInt(String(data.rpe), 10)
      : NaN;
  if (isFinite(rpeNum) && rpeNum >= 1 && rpeNum <= 10) {
    parts.push('RPE ' + rpeNum + '/10');
  }

  if (Array.isArray(data.tags) && data.tags.length > 0) {
    const seen = {};
    const cleanTags = [];
    for (let i = 0; i < data.tags.length; i++) {
      const t = String(data.tags[i] || '')
        .replace(/[\r\n|]+/g, ' ')
        .replace(/,/g, '')
        .trim();
      if (!t) continue;
      const key = t.toLowerCase();
      if (!seen[key]) {
        seen[key] = true;
        cleanTags.push(t);
      }
    }
    if (cleanTags.length > 0) {
      parts.push('Tag: ' + cleanTags.join(', '));
    }
  }

  const cleanNote = String(data.note || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\|/g, ';')
    .trim();
  if (cleanNote) {
    parts.push('Nota: ' + cleanNote);
  }

  return parts.join(' | ');
}

/**
 * Effettua il parsing inverso di una cella `Feedback_Utente` nei campi `{ rpe, tags, note }`
 * per precompilare l'editor della Web App. Eventuale testo libero legacy viene preservato in `note`.
 *
 * @param {string} rawFeedback
 * @return {{rpe: number|null, tags: Array<string>, note: string}}
 */
function parseUserFeedback(rawFeedback) {
  const result = { rpe: null, tags: [], note: '' };
  const raw = String(rawFeedback || '').trim();
  if (!raw) return result;

  const segments = raw.split('|');
  const noteParts = [];
  const seenTags = {};

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i].trim();
    if (!seg) continue;

    const rpeMatch = /^RPE\s*[:=]?\s*(\d{1,2})\s*(?:\/\s*10)?$/i.exec(seg);
    if (rpeMatch && result.rpe === null) {
      const val = parseInt(rpeMatch[1], 10);
      if (val >= 1 && val <= 10) {
        result.rpe = val;
        continue;
      }
    }

    const tagMatch = /^Tag\s*:\s*(.+)$/i.exec(seg);
    if (tagMatch) {
      const items = tagMatch[1].split(',');
      for (let j = 0; j < items.length; j++) {
        const tag = items[j].trim();
        if (!tag) continue;
        const key = tag.toLowerCase();
        if (!seenTags[key]) {
          seenTags[key] = true;
          result.tags.push(tag);
        }
      }
      continue;
    }

    const noteMatch = /^Nota\s*:\s*(.*)$/i.exec(seg);
    if (noteMatch) {
      const n = noteMatch[1].trim();
      if (n) noteParts.push(n);
      continue;
    }

    // Preserva eventuale testo libero gia scritto a mano nello Sheet
    noteParts.push(seg);
  }

  result.note = noteParts.join(' | ');
  return result;
}

/**
 * Formatta una stringa data/ora ISO (`YYYY-MM-DD HH:mm:ss`) da un valore cella Sheets (stringa o Date).
 * @param {*} raw
 * @return {string}
 */
function normalizeActivityDateTimeStr_(raw) {
  if (!raw) return '';
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    return formatLocalDateTime(raw);
  }
  return String(raw).trim();
}

/**
 * Costruisce l'elenco compatto delle ultime N attivita complessive unendo `Corsa` e `Calcio`
 * ordinate per `Data_Ora` decrescente. Funzione pura testabile anche con righe in memoria.
 *
 * @param {Array<Array<*>>} corsaRows
 * @param {Array<Array<*>>} calcioRows
 * @param {number=} limit Default 5
 * @return {Array<Object>}
 */
function buildRecentActivitiesList(corsaRows, calcioRows, limit) {
  const maxItems = limit > 0 ? limit : 5;
  const items = [];

  function fmtItNum(val, dec) {
    const n = Number(val);
    if (!isFinite(n)) return '0';
    return n.toFixed(dec).replace('.', ',');
  }

  const corse = Array.isArray(corsaRows) ? corsaRows : [];
  for (let i = 0; i < corse.length; i++) {
    const r = corse[i];
    if (!r || !r[0]) continue;
    const dt = normalizeActivityDateTimeStr_(r[1]);
    const km = Number(r[5]);
    const passo = String(r[8] || '').trim();
    const fc = Number(r[10]);
    const metricParts = [];
    if (isFinite(km) && km > 0) metricParts.push(fmtItNum(km, 2) + ' km');
    if (passo) metricParts.push(passo + '/km');
    if (isFinite(fc) && fc > 0) metricParts.push('FC ' + Math.round(fc));
    const fb = String(r[15] || '').trim();

    items.push({
      sheetName: APP_CONFIG.SHEETS.CORSA,
      category: 'Corsa',
      id: String(r[0]).trim(),
      dateTime: dt,
      title: String(r[2] || '').trim(),
      fonte: String(r[4] || 'Garmin').trim(),
      metric: metricParts.join(' · '),
      feedback: fb,
      parsedFeedback: parseUserFeedback(fb)
    });
  }

  const calcio = Array.isArray(calcioRows) ? calcioRows : [];
  for (let j = 0; j < calcio.length; j++) {
    const r = calcio[j];
    if (!r || !r[0]) continue;
    const dt = normalizeActivityDateTimeStr_(r[1]);
    const fonte = String(r[3] || 'Garmin').trim();
    const durMin = Number(r[4]);
    const distM = Number(r[5]);
    const hsrM = Number(r[15]);
    const fc = Number(r[18]);
    const metricParts = [];
    if (isFinite(distM) && distM > 0) {
      metricParts.push(fmtItNum(distM / 1000, 2) + ' km');
    } else if (isFinite(durMin) && durMin > 0) {
      metricParts.push(Math.round(durMin) + ' min');
    }
    if (fonte.toLowerCase() === 'footbar' && isFinite(hsrM) && hsrM > 0) {
      metricParts.push(Math.round(hsrM) + ' m HSR+');
    } else if (isFinite(fc) && fc > 0) {
      metricParts.push('FC ' + Math.round(fc));
    }
    const fb = String(r[22] || '').trim();

    items.push({
      sheetName: APP_CONFIG.SHEETS.CALCIO,
      category: 'Calcio',
      id: String(r[0]).trim(),
      dateTime: dt,
      title: String(r[2] || '').trim(),
      fonte: fonte,
      metric: metricParts.join(' · '),
      feedback: fb,
      parsedFeedback: parseUserFeedback(fb)
    });
  }

  items.sort(function (a, b) {
    if (a.dateTime !== b.dateTime) {
      return a.dateTime > b.dateTime ? -1 : 1;
    }
    return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
  });

  return items.slice(0, maxItems);
}

/**
 * Aggiorna `Titolo` e `Feedback_Utente` di una singola attivita in `Corsa` o `Calcio`,
 * cercandola tramite `ID_Attivita`. Non modifica MAI `Note_AI` ne `File_CSV`.
 *
 * @param {{corsa: GoogleAppsScript.Spreadsheet.Sheet, calcio: GoogleAppsScript.Spreadsheet.Sheet}} sheets
 * @param {{sheetName: string, id: string, title?: string, rpe?: number|null, tags?: Array<string>, note?: string}} payload
 * @return {{ok: boolean, sheetName: string, id: string, title: string, feedback: string, parsedFeedback: Object, rowNumber: number}}
 */
function updateActivityTitleAndFeedback(sheets, payload) {
  const p = payload || {};
  const sheetName = String(p.sheetName || '').trim();
  const targetId = String(p.id || '').trim();

  if (!targetId) {
    throw new Error('ID_Attivita mancante.');
  }

  let sheet = null;
  let headers = null;
  if (sheetName === APP_CONFIG.SHEETS.CORSA) {
    sheet = sheets.corsa;
    headers = APP_CONFIG.HEADERS.CORSA;
  } else if (sheetName === APP_CONFIG.SHEETS.CALCIO) {
    sheet = sheets.calcio;
    headers = APP_CONFIG.HEADERS.CALCIO;
  } else {
    throw new Error('Scheda non valida: ' + sheetName);
  }

  if (!sheet) {
    throw new Error('Scheda ' + sheetName + ' non disponibile.');
  }

  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    throw new Error('Attivita ' + targetId + ' non trovata in ' + sheetName + '.');
  }

  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
  let foundRow = -1;
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0] || '').trim() === targetId) {
      foundRow = i + 2;
      break;
    }
  }

  if (foundRow === -1) {
    throw new Error('Attivita ' + targetId + ' non trovata in ' + sheetName + '.');
  }

  const titleCol = headers.indexOf('Titolo') + 1;
  const feedbackCol = headers.indexOf('Feedback_Utente') + 1;
  if (titleCol <= 0 || feedbackCol <= 0) {
    throw new Error('Schema colonne non valido per ' + sheetName + '.');
  }

  let finalTitle = String(sheet.getRange(foundRow, titleCol).getDisplayValue() || '').trim();
  if (p.title !== undefined && p.title !== null) {
    const nextTitle = String(p.title).replace(/\r?\n+/g, ' ').trim();
    if (nextTitle && nextTitle !== finalTitle) {
      const titleCell = sheet.getRange(foundRow, titleCol);
      titleCell.setNumberFormat('@');
      titleCell.setValue(nextTitle);
      finalTitle = nextTitle;
    }
  }

  const formattedFeedback = formatUserFeedback({
    rpe: p.rpe,
    tags: p.tags,
    note: p.note
  });
  const fbCell = sheet.getRange(foundRow, feedbackCol);
  fbCell.setNumberFormat('@');
  fbCell.setValue(formattedFeedback);

  SpreadsheetApp.flush();

  return {
    ok: true,
    sheetName: sheetName,
    id: targetId,
    title: finalTitle,
    feedback: formattedFeedback,
    parsedFeedback: parseUserFeedback(formattedFeedback),
    rowNumber: foundRow
  };
}

/**
 * Legge le ultime N note da `Diario_Extra` (gia ordinate per Data decrescente).
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} diarioSheet
 * @param {number=} limit Default 10
 * @return {{entries: Array<{rowNumber: number, date: string, category: string, note: string}>, totalCount: number}}
 */
function readRecentDiaryEntries(diarioSheet, limit) {
  const maxItems = limit > 0 ? limit : 10;
  if (!diarioSheet || diarioSheet.getLastRow() <= 1) {
    return { entries: [], totalCount: 0 };
  }

  const n = diarioSheet.getLastRow() - 1;
  const values = diarioSheet.getRange(2, 1, n, APP_CONFIG.HEADERS.DIARIO_EXTRA.length).getValues();
  const entries = [];

  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    const dateStr = formatLocalDate(r[0]);
    const category = String(r[1] || '').trim();
    const note = String(r[2] || '').trim();
    if (!dateStr && !category && !note) continue;
    entries.push({
      rowNumber: i + 2,
      date: dateStr,
      category: category,
      note: note
    });
  }

  entries.sort(function (a, b) {
    if (a.date !== b.date) return a.date > b.date ? -1 : 1;
    return b.rowNumber - a.rowNumber;
  });

  return {
    entries: entries.slice(0, maxItems),
    totalCount: entries.length
  };
}

/**
 * Aggiunge una nuova riga in `Diario_Extra` e mantiene la scheda ordinata per `Data` decrescente.
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} diarioSheet
 * @param {{date?: string, category?: string, note: string}} payload
 * @return {{entries: Array<Object>, totalCount: number}}
 */
function appendDiaryEntryRow(diarioSheet, payload) {
  const p = payload || {};
  const dateStr = formatLocalDate(p.date || new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error('Data non valida: usa il formato YYYY-MM-DD.');
  }
  const category = String(p.category || 'Altro').replace(/\r?\n+/g, ' ').trim() || 'Altro';
  const note = String(p.note || '').replace(/\r?\n+/g, ' ').trim();
  if (!note) {
    throw new Error('Inserisci una nota prima di salvare nel Diario Extra.');
  }

  const targetRow = diarioSheet.getLastRow() + 1;
  diarioSheet.getRange(targetRow, 1, 1, 3).setNumberFormat('@');
  diarioSheet.getRange(targetRow, 1, 1, 3).setValues([[dateStr, category, note]]);

  if (diarioSheet.getLastRow() > 2) {
    diarioSheet
      .getRange(2, 1, diarioSheet.getLastRow() - 1, APP_CONFIG.HEADERS.DIARIO_EXTRA.length)
      .sort({ column: 1, ascending: false });
  }
  SpreadsheetApp.flush();

  return readRecentDiaryEntries(diarioSheet, 10);
}

/**
 * Elimina una riga specifica da `Diario_Extra` verificando corrispondenza su `(Data, Categoria, Nota)`
 * per evitare eliminazioni errate dopo ordinamenti o modifiche concorrenti.
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} diarioSheet
 * @param {{rowNumber?: number, date: string, category: string, note: string}} payload
 * @return {{deleted: boolean, entries: Array<Object>, totalCount: number}}
 */
function deleteDiaryEntryRow(diarioSheet, payload) {
  const p = payload || {};
  const targetDate = formatLocalDate(p.date || '');
  const targetCat = String(p.category || '').trim();
  const targetNote = String(p.note || '').trim();
  const hintRow = parseInt(String(p.rowNumber || 0), 10);

  const lastRow = diarioSheet.getLastRow();
  if (lastRow <= 1) {
    return { deleted: false, entries: [], totalCount: 0 };
  }

  const values = diarioSheet
    .getRange(2, 1, lastRow - 1, APP_CONFIG.HEADERS.DIARIO_EXTRA.length)
    .getValues();

  function matchesRow(r) {
    return (
      formatLocalDate(r[0]) === targetDate &&
      String(r[1] || '').trim() === targetCat &&
      String(r[2] || '').trim() === targetNote
    );
  }

  let rowToDelete = -1;
  if (hintRow >= 2 && hintRow <= lastRow && matchesRow(values[hintRow - 2])) {
    rowToDelete = hintRow;
  } else {
    for (let i = 0; i < values.length; i++) {
      if (matchesRow(values[i])) {
        rowToDelete = i + 2;
        break;
      }
    }
  }

  if (rowToDelete === -1) {
    return Object.assign({ deleted: false }, readRecentDiaryEntries(diarioSheet, 10));
  }

  diarioSheet.deleteRow(rowToDelete);
  if (diarioSheet.getLastRow() > 2) {
    diarioSheet
      .getRange(2, 1, diarioSheet.getLastRow() - 1, APP_CONFIG.HEADERS.DIARIO_EXTRA.length)
      .sort({ column: 1, ascending: false });
  }
  SpreadsheetApp.flush();

  return Object.assign({ deleted: true }, readRecentDiaryEntries(diarioSheet, 10));
}
