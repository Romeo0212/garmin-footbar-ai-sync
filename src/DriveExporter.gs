/**
 * DriveExporter.gs
 * Esportazione CSV delle attivita Garmin nella cartella Google Drive `Allenamenti/CSV/`.
 *
 * Strategia a 2 livelli con fallback sicuro:
 * 1. Primario (da file `.fit` ufficiale): esporta i messaggi `record` (global msg num 20)
 *    campionati ogni `CSV_SAMPLE_SECONDS` secondi (default 5s, conservando primo e ultimo punto):
 *    `time_sec,distance_m,speed_ms,heartrate,cadence_spm,altitude_m,lat,lng`.
 * 2. Fallback sicuro: se download o parsing `.fit` fallisce (o 0 record), esporta un CSV
 *    strutturato leggero da `summaryDTO` / `splitSummaries` / zone FC senza bloccare il sync.
 *
 * Supporta aggiornamento in-place del CSV esistente in caso di re-import.
 */

/**
 * Trova o crea una sottocartella per nome dentro parentFolder.
 * @param {GoogleAppsScript.Drive.Folder} parentFolder
 * @param {string} folderName
 * @return {GoogleAppsScript.Drive.Folder}
 */
function findOrCreateSubfolder_(parentFolder, folderName) {
  const iter = parentFolder.getFoldersByName(folderName);
  while (iter.hasNext()) {
    const f = iter.next();
    if (!f.isTrashed()) {
      return f;
    }
  }
  return parentFolder.createFolder(folderName);
}

/**
 * Restituisce la cartella Drive `Allenamenti/CSV/` (usando DRIVE_CSV_FOLDER_ID se configurato,
 * altrimenti creandola automaticamente e salvandone l'ID nelle Script Properties).
 *
 * @return {GoogleAppsScript.Drive.Folder}
 */
function getOrCreateDriveCsvFolder() {
  const configuredId = getProp(PROP_KEYS.DRIVE_CSV_FOLDER_ID);
  if (configuredId) {
    try {
      const folder = DriveApp.getFolderById(configuredId);
      if (folder && !folder.isTrashed()) {
        return folder;
      }
    } catch (e) {
      Logger.log(
        'DRIVE_CSV_FOLDER_ID non accessibile (' +
          e.message +
          '). Ricreo/cerco la cartella Allenamenti/CSV.'
      );
    }
  }

  const root = DriveApp.getRootFolder();
  const rootAllenamenti = findOrCreateSubfolder_(root, APP_CONFIG.DRIVE_ROOT_FOLDER_NAME);
  const csvFolder = findOrCreateSubfolder_(rootAllenamenti, APP_CONFIG.DRIVE_CSV_SUBFOLDER_NAME);
  setProp(PROP_KEYS.DRIVE_CSV_FOLDER_ID, csvFolder.getId());
  return csvFolder;
}

/**
 * Escape sicuro di una cella CSV (RFC 4180).
 * @param {*} value
 * @return {string}
 */
function escapeCsvCell_(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

/**
 * Formatta un singolo valore numerico per il CSV (stringa vuota se null/undefined/NaN).
 * @param {*} val
 * @param {number=} decimals
 * @return {string}
 */
function formatCsvNumber_(val, decimals) {
  if (val === null || val === undefined || val === '') return '';
  const n = Number(val);
  if (!isFinite(n)) return '';
  if (decimals === undefined || decimals === null) return String(n);
  return String(roundNumber(n, decimals));
}

/**
 * Converte i messaggi FIT `record` (global msg num 20) in CSV campionato ogni `sampleSeconds` secondi,
 * mantenendo sempre il primo e l'ultimo record.
 *
 * Colonne esatte:
 * `time_sec,distance_m,speed_ms,heartrate,cadence_spm,altitude_m,lat,lng`
 *
 * @param {Array<Object>} fitRecords Record estratti da parseFitBytes()
 * @param {{sampleSeconds?: number, isRunning?: boolean}=} opts
 * @return {{csv: string, rowCount: number, originalCount: number, mode: string, sampleSeconds: number}|null}
 */
function fitRecordsToCsvString(fitRecords, opts) {
  if (!Array.isArray(fitRecords) || fitRecords.length === 0) {
    return null;
  }

  const options = opts || {};
  const sampleSeconds =
    options.sampleSeconds !== undefined && options.sampleSeconds !== null
      ? Number(options.sampleSeconds)
      : getIntProp(PROP_KEYS.CSV_SAMPLE_SECONDS, APP_CONFIG.DEFAULT_CSV_SAMPLE_SECONDS, 0, 60);
  const isRunning = Boolean(options.isRunning);

  const totalPoints = fitRecords.length;
  const lines = ['time_sec,distance_m,speed_ms,heartrate,cadence_spm,altitude_m,lat,lng'];
  let lastKeptTime = null;

  for (let i = 0; i < totalPoints; i++) {
    const rec = fitRecords[i];
    if (!rec) continue;

    const tSec = rec.time_sec !== null && rec.time_sec !== undefined ? Number(rec.time_sec) : i;
    const isFirst = i === 0;
    const isLast = i === totalPoints - 1;
    let keep = true;

    if (sampleSeconds > 1 && !isFirst && !isLast) {
      if (lastKeptTime !== null && tSec - lastKeptTime < sampleSeconds) {
        keep = false;
      }
    }
    if (!keep) continue;
    lastKeptTime = tSec;

    let cadenceOut = '';
    if (rec.cadence_raw !== null && rec.cadence_raw !== undefined) {
      cadenceOut = isRunning
        ? normalizeGarminRunCadenceSpm(rec.cadence_raw)
        : formatCsvNumber_(rec.cadence_raw, 1);
    }

    lines.push(
      [
        formatCsvNumber_(tSec, 0),
        formatCsvNumber_(rec.distance_m, 2),
        formatCsvNumber_(rec.speed_ms, 3),
        formatCsvNumber_(rec.heartrate, 0),
        cadenceOut,
        formatCsvNumber_(rec.altitude_m, 1),
        formatCsvNumber_(rec.lat, 6),
        formatCsvNumber_(rec.lng, 6)
      ].join(',')
    );
  }

  if (lines.length <= 1) return null;

  return {
    csv: lines.join('\n') + '\n',
    rowCount: lines.length - 1,
    originalCount: totalPoints,
    mode: 'fit_records',
    sampleSeconds: sampleSeconds
  };
}

/**
 * Fallback sicuro: genera un CSV strutturato leggero da `summaryDTO`, zone FC e `splitSummaries`
 * quando il download o il parsing del file `.fit` non e disponibile per un'attivita.
 *
 * @param {Object} bundle Output di getGarminActivityBundle()
 * @param {Array<Array<*>>=} splitRows Righe parziali gia estratte
 * @return {{csv: string, rowCount: number, mode: string, sampleSeconds: number}}
 */
function garminSummaryAndSplitsToCsvString(bundle, splitRows) {
  const detail = (bundle && bundle.detail) || {};
  const listItem = (bundle && bundle.listItem) || {};
  const sources = [detail.summaryDTO, detail, listItem];

  const lines = [
    'section,index,metric_or_type,value_or_distance_m,moving_sec,total_sec,pace,hr_avg,hr_max,elevation_m'
  ];

  function addSummaryMetric(label, value) {
    if (value === '' || value === null || value === undefined) return;
    lines.push(
      ['SUMMARY', '', escapeCsvCell_(label), escapeCsvCell_(value), '', '', '', '', '', ''].join(',')
    );
  }

  const startRaw = getGarminActivityStartRaw_(detail) || getGarminActivityStartRaw_(listItem);
  const distM = pickGarminNum_(sources, ['distance']) || 0;
  const durSec = Math.round(pickGarminNum_(sources, ['duration']) || 0);
  const movSec = Math.round(pickGarminNum_(sources, ['movingDuration']) || durSec);
  const elapSec = Math.round(pickGarminNum_(sources, ['elapsedDuration']) || durSec);
  const maxSpeedMs = pickGarminNum_(sources, ['maxSpeed']);
  const avgSpeedMs = pickGarminNum_(sources, ['averageSpeed']);

  addSummaryMetric('activity_id', bundle.activityId);
  addSummaryMetric('start_local', formatLocalDateTime(startRaw));
  addSummaryMetric('title', pickGarminStr_(sources, ['activityName', 'name']));
  addSummaryMetric('type_key', getGarminActivityTypeKey(detail) || getGarminActivityTypeKey(listItem));
  addSummaryMetric('distance_m', roundNumber(distM, 1));
  addSummaryMetric('duration_sec', durSec);
  addSummaryMetric('moving_duration_sec', movSec);
  addSummaryMetric('elapsed_duration_sec', elapSec);
  addSummaryMetric('pace_min_km', formatPaceMinPerKm(movSec > 0 ? movSec : durSec, distM));
  addSummaryMetric('elevation_gain_m', roundNumber(pickGarminNum_(sources, ['elevationGain', 'totalElevationGain']), 1));
  addSummaryMetric('elevation_loss_m', roundNumber(pickGarminNum_(sources, ['elevationLoss', 'totalElevationLoss']), 1));
  addSummaryMetric('avg_hr_bpm', roundNumber(pickGarminNum_(sources, ['averageHR', 'averageHeartRate']), 1));
  addSummaryMetric('max_hr_bpm', roundNumber(pickGarminNum_(sources, ['maxHR', 'maxHeartRate']), 0));
  addSummaryMetric(
    'avg_run_cadence_spm',
    normalizeGarminRunCadenceSpm(
      pickGarminNum_(sources, ['averageRunningCadenceInStepsPerMinute', 'averageRunCadence', 'averageCadence'])
    )
  );
  if (avgSpeedMs !== null && avgSpeedMs > 0) {
    addSummaryMetric('avg_speed_kmh', roundNumber(avgSpeedMs * 3.6, 2));
  }
  if (maxSpeedMs !== null && maxSpeedMs > 0) {
    addSummaryMetric('max_speed_kmh', roundNumber(maxSpeedMs * 3.6, 2));
  }
  addSummaryMetric('calories_kcal', roundNumber(pickGarminNum_(sources, ['calories']), 0));
  addSummaryMetric('aerobic_te', roundNumber(pickGarminNum_(sources, ['aerobicTrainingEffect', 'trainingEffect']), 2));
  addSummaryMetric('anaerobic_te', roundNumber(pickGarminNum_(sources, ['anaerobicTrainingEffect']), 2));

  // Zone cardio inline se presenti
  const zones = extractGarminHrZones(bundle);
  const totalZoneSec = zones.reduce(function (acc, z) {
    return acc + z.seconds;
  }, 0);
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    const pct = totalZoneSec > 0 ? roundNumber((z.seconds / totalZoneSec) * 100, 1) : '';
    lines.push(
      ['HR_ZONE', z.zone, 'hrTimeInZone_' + z.zone, z.seconds, '', pct, '', '', '', ''].join(',')
    );
  }

  // Parziali / laps
  const splits = Array.isArray(splitRows) ? splitRows : [];
  for (let j = 0; j < splits.length; j++) {
    const sp = splits[j];
    lines.push(
      [
        'SPLIT',
        escapeCsvCell_(sp[3]),
        escapeCsvCell_(sp[2]),
        escapeCsvCell_(sp[4]),
        escapeCsvCell_(sp[5]),
        escapeCsvCell_(sp[6]),
        escapeCsvCell_(sp[7]),
        escapeCsvCell_(sp[8]),
        escapeCsvCell_(sp[9]),
        escapeCsvCell_(sp[10])
      ].join(',')
    );
  }

  return {
    csv: lines.join('\n') + '\n',
    rowCount: lines.length - 1,
    mode: 'summary_fallback',
    sampleSeconds: 0
  };
}

/**
 * Costruisce il nome file CSV standard `YYYY-MM-DD_ID_Tipo.csv`.
 * @param {string|Date} startDate
 * @param {string|number} numericActivityId
 * @param {string} activityType
 * @return {string}
 */
function buildCsvFilename(startDate, numericActivityId, activityType) {
  const datePart = formatLocalDate(startDate) || '0000-00-00';
  const idPart = String(numericActivityId).replace(/[^0-9A-Za-z_-]/g, '');
  const typePart =
    String(activityType || 'Activity')
      .replace(/\s+/g, '_')
      .replace(/[^0-9A-Za-z_-]/g, '') || 'Activity';
  return datePart + '_' + idPart + '_' + typePart + '.csv';
}

/**
 * Cerca nella cartella CSV un file gia esistente per lo stesso ID attivita (es. re-import).
 * @param {GoogleAppsScript.Drive.Folder} folder
 * @param {string} exactFileName
 * @param {string|number} numericActivityId
 * @return {GoogleAppsScript.Drive.File|null}
 */
function findExistingCsvFile_(folder, exactFileName, numericActivityId) {
  const byName = folder.getFilesByName(exactFileName);
  while (byName.hasNext()) {
    const f = byName.next();
    if (!f.isTrashed()) return f;
  }

  const safeId = String(numericActivityId).replace(/[^0-9A-Za-z_-]/g, '');
  if (!safeId) return null;
  const query = 'title contains "_' + safeId + '_" and trashed = false';
  const files = folder.searchFiles(query);
  while (files.hasNext()) {
    const f = files.next();
    if (!f.isTrashed()) {
      return f;
    }
  }
  return null;
}

/**
 * Esporta un'attivita Garmin in `Allenamenti/CSV/YYYY-MM-DD_ID_Tipo.csv`.
 * Usa i messaggi FIT `record` campionati ogni `CSV_SAMPLE_SECONDS` (default 5s);
 * in caso di fallback salva il CSV di riepilogo da `summaryDTO` / `splitSummaries`.
 *
 * @param {Object} bundle Output di getGarminActivityBundle()
 * @param {Array<Array<*>>=} splitRows Parziali gia estratti
 * @param {boolean=} isRunning
 * @return {{fileId: string, fileName: string, fileUrl: string, rowCount: number, mode: string}}
 */
function exportGarminActivityToCsv(bundle, splitRows, isRunning) {
  const detail = (bundle && bundle.detail) || {};
  const listItem = (bundle && bundle.listItem) || {};

  const fitRecords = bundle && bundle.fit && bundle.fit.ok ? bundle.fit.records : null;
  let converted = fitRecordsToCsvString(fitRecords, { isRunning: Boolean(isRunning) });
  if (!converted) {
    converted = garminSummaryAndSplitsToCsvString(bundle, splitRows);
  }

  const folder = getOrCreateDriveCsvFolder();
  const startRaw = getGarminActivityStartRaw_(detail) || getGarminActivityStartRaw_(listItem);
  const typeKey = getGarminActivityTypeKey(detail) || getGarminActivityTypeKey(listItem) || 'Activity';
  const fileName = buildCsvFilename(startRaw, bundle.activityId, typeKey);

  let file = findExistingCsvFile_(folder, fileName, bundle.activityId);
  if (file) {
    file.setContent(converted.csv);
    if (file.getName() !== fileName) {
      file.setName(fileName);
    }
  } else {
    file = folder.createFile(fileName, converted.csv, MimeType.CSV);
  }

  return {
    fileId: file.getId(),
    fileName: file.getName(),
    fileUrl: file.getUrl(),
    rowCount: converted.rowCount,
    mode: converted.mode
  };
}

/**
 * Estrae l'ID attivita numerico/alfanumerico dal nome file CSV `YYYY-MM-DD_<ID>_<Tipo>.csv`.
 * @param {string} fileName
 * @return {string}
 */
function extractActivityIdFromCsvName_(fileName) {
  const m = /^\d{4}-\d{2}-\d{2}_([0-9A-Za-z-]+)_/.exec(String(fileName || '').trim());
  return m ? m[1] : '';
}

/**
 * Indicizza una sola volta tutti i file CSV presenti in `Allenamenti/CSV/` per ID attivita.
 * Usato dalla routine di riparazione link `File_CSV` senza effettuare alcuna chiamata a Garmin.
 *
 * @return {Object<string, {fileId: string, fileName: string, fileUrl: string}>}
 */
function buildCsvFileIndexByActivityId() {
  const index = {};
  const folder = getOrCreateDriveCsvFolder();
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (f.isTrashed()) continue;
    const name = f.getName();
    if (!/\.csv$/i.test(name)) continue;
    const actId = extractActivityIdFromCsvName_(name);
    if (actId) {
      index[actId] = {
        fileId: f.getId(),
        fileName: name,
        fileUrl: f.getUrl()
      };
    }
  }
  return index;
}
