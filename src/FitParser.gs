/**
 * FitParser.gs
 * Parser binario Garmin FIT in JavaScript puro (zero dipendenze esterne, compatibile V8 Apps Script).
 *
 * Supporta:
 * - Header FIT da 12 o 14 byte (inclusi file FIT concatenati / chained).
 * - Definition messages (little-endian e big-endian) inclusi Developer Data Fields (flag 0x20).
 * - Data messages e Compressed Timestamp Headers (flag 0x80 con ricostruzione rollover).
 * - Valori sentinella/invalidi ufficiali del protocollo FIT per tutti i tipi base.
 * - Estrazione veloce di:
 *   - Messaggi `lap` (global msg num 19): distanza, tempi, velocita (enhanced_avg_speed/avg_speed), FC, dislivello.
 *   - Messaggi `record` (global msg num 20): timestamp, distanza, velocita (enhanced_speed/speed), FC,
 *     cadenza (+ fractional_cadence), altitudine (enhanced_altitude/altitude), lat/lng (semicircles -> gradi).
 *   - Messaggi `session` (global msg num 18): metriche riepilogative di supporto.
 */

const FIT_CONSTANTS = {
  EPOCH_OFFSET_SEC: 631065600, // 1989-12-31T00:00:00Z in Unix seconds
  SEMICIRCLES_TO_DEGREES: 180 / 2147483648, // 180 / 2^31
  MSG_SESSION: 18,
  MSG_LAP: 19,
  MSG_RECORD: 20
};

/**
 * Converte un array di byte firmati Apps Script (`blob.getBytes()`, -128..127)
 * o un Uint8Array/Buffer in Uint8Array non firmato (0..255).
 *
 * @param {Array<number>|Uint8Array} rawBytes
 * @return {Uint8Array}
 */
function toFitUint8Array_(rawBytes) {
  if (rawBytes instanceof Uint8Array) {
    return rawBytes;
  }
  const len = rawBytes ? rawBytes.length : 0;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = rawBytes[i] & 0xff;
  }
  return out;
}

/**
 * Verifica se un buffer inizia con la firma ZIP (`PK`, 0x50 0x4B).
 * @param {Uint8Array} bytes
 * @return {boolean}
 */
function isZipMagicBytes(bytes) {
  return Boolean(bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b);
}

/**
 * Verifica se un buffer a un dato offset ha un header FIT valido (firma `.FIT` ai byte +8..+11).
 * @param {Uint8Array} bytes
 * @param {number=} offset
 * @return {boolean}
 */
function isFitHeaderAt(bytes, offset) {
  const off = offset || 0;
  if (!bytes || off + 12 > bytes.length) return false;
  const headerSize = bytes[off];
  if (headerSize < 12 || off + headerSize > bytes.length) return false;
  return (
    bytes[off + 8] === 0x2e && // '.'
    bytes[off + 9] === 0x46 && // 'F'
    bytes[off + 10] === 0x49 && // 'I'
    bytes[off + 11] === 0x54 // 'T'
  );
}

/**
 * Legge un singolo campo scalare FIT rispettando endianness e valori invalidi/sentinella.
 * Restituisce `null` se il valore e il sentinella invalido FIT o se e un campo array/stringa.
 *
 * @param {DataView} view
 * @param {number} offset
 * @param {number} size Dimensione in byte dichiarata nella definizione
 * @param {number} baseType Byte baseType (bit 0..4 = tipo base)
 * @param {boolean} littleEndian
 * @return {number|null}
 */
function readFitScalar_(view, offset, size, baseType, littleEndian) {
  const typeNum = baseType & 0x1f;
  if (offset + size > view.byteLength) return null;

  switch (typeNum) {
    case 0: // enum (uint8, invalid 0xFF)
    case 2: // uint8 (invalid 0xFF)
      if (size !== 1) return null;
      {
        const v = view.getUint8(offset);
        return v === 0xff ? null : v;
      }
    case 1: // sint8 (invalid 0x7F)
      if (size !== 1) return null;
      {
        const v = view.getInt8(offset);
        return v === 0x7f ? null : v;
      }
    case 3: // sint16 (invalid 0x7FFF)
      if (size !== 2) return null;
      {
        const v = view.getInt16(offset, littleEndian);
        return v === 0x7fff ? null : v;
      }
    case 4: // uint16 (invalid 0xFFFF)
      if (size !== 2) return null;
      {
        const v = view.getUint16(offset, littleEndian);
        return v === 0xffff ? null : v;
      }
    case 5: // sint32 (invalid 0x7FFFFFFF)
      if (size !== 4) return null;
      {
        const v = view.getInt32(offset, littleEndian);
        return v === 0x7fffffff ? null : v;
      }
    case 6: // uint32 (invalid 0xFFFFFFFF)
      if (size !== 4) return null;
      {
        const v = view.getUint32(offset, littleEndian);
        return v === 0xffffffff ? null : v;
      }
    case 8: // float32
      if (size !== 4) return null;
      {
        const v = view.getFloat32(offset, littleEndian);
        return isFinite(v) ? v : null;
      }
    case 9: // float64
      if (size !== 8) return null;
      {
        const v = view.getFloat64(offset, littleEndian);
        return isFinite(v) ? v : null;
      }
    case 10: // uint8z (invalid 0x00)
      if (size !== 1) return null;
      {
        const v = view.getUint8(offset);
        return v === 0 ? null : v;
      }
    case 11: // uint16z (invalid 0x0000)
      if (size !== 2) return null;
      {
        const v = view.getUint16(offset, littleEndian);
        return v === 0 ? null : v;
      }
    case 12: // uint32z (invalid 0x00000000)
      if (size !== 4) return null;
      {
        const v = view.getUint32(offset, littleEndian);
        return v === 0 ? null : v;
      }
    default:
      // string (7), byte array (13), 64-bit (14/15/16) non necessari per lap/record
      return null;
  }
}

/**
 * Converte i campi grezzi di un messaggio FIT `lap` (global msg num 19) in oggetto normalizzato.
 * @param {Object<number, number>} raw
 * @param {number} seqIndex Indice progressivo 1-based
 * @return {Object}
 */
function buildParsedFitLap_(raw, seqIndex) {
  const enhancedAvgSpeed = raw[110] !== undefined ? raw[110] / 1000 : null;
  const legacyAvgSpeed = raw[13] !== undefined ? raw[13] / 1000 : null;
  const avgSpeedMs = enhancedAvgSpeed !== null ? enhancedAvgSpeed : legacyAvgSpeed;

  const enhancedMaxSpeed = raw[111] !== undefined ? raw[111] / 1000 : null;
  const legacyMaxSpeed = raw[14] !== undefined ? raw[14] / 1000 : null;
  const maxSpeedMs = enhancedMaxSpeed !== null ? enhancedMaxSpeed : legacyMaxSpeed;

  const elapsedSec = raw[7] !== undefined ? raw[7] / 1000 : null;
  const timerSec = raw[8] !== undefined ? raw[8] / 1000 : elapsedSec;
  const distM = raw[9] !== undefined ? raw[9] / 100 : null;

  return {
    lapIndex: raw[254] !== undefined ? raw[254] + 1 : seqIndex,
    startTimeUnix: raw[2] !== undefined ? raw[2] + FIT_CONSTANTS.EPOCH_OFFSET_SEC : null,
    timestampUnix: raw[253] !== undefined ? raw[253] + FIT_CONSTANTS.EPOCH_OFFSET_SEC : null,
    distance_m: distM,
    total_timer_time_sec: timerSec,
    total_elapsed_time_sec: elapsedSec,
    avg_speed_ms: avgSpeedMs,
    max_speed_ms: maxSpeedMs,
    avg_heart_rate: raw[15] !== undefined ? raw[15] : null,
    max_heart_rate: raw[16] !== undefined ? raw[16] : null,
    avg_cadence: raw[17] !== undefined ? raw[17] : null,
    total_ascent_m: raw[21] !== undefined ? raw[21] : null,
    total_descent_m: raw[22] !== undefined ? raw[22] : null
  };
}

/**
 * Converte i campi grezzi di un messaggio FIT `record` (global msg num 20) in oggetto normalizzato.
 * @param {Object<number, number>} raw
 * @return {Object}
 */
function buildParsedFitRecord_(raw) {
  const enhancedAlt = raw[78] !== undefined ? raw[78] / 5 - 500 : null;
  const legacyAlt = raw[2] !== undefined ? raw[2] / 5 - 500 : null;
  const altitudeM = enhancedAlt !== null ? enhancedAlt : legacyAlt;

  const enhancedSpd = raw[73] !== undefined ? raw[73] / 1000 : null;
  const legacySpd = raw[6] !== undefined ? raw[6] / 1000 : null;
  const speedMs = enhancedSpd !== null ? enhancedSpd : legacySpd;

  let cadence = raw[4] !== undefined ? raw[4] : null;
  if (cadence !== null && raw[53] !== undefined) {
    cadence = cadence + raw[53] / 128;
  }

  return {
    timestampFit: raw[253] !== undefined ? raw[253] : null,
    time_sec: null, // valorizzato al termine del parsing rispetto al primo record
    distance_m: raw[5] !== undefined ? raw[5] / 100 : null,
    speed_ms: speedMs,
    heartrate: raw[3] !== undefined ? raw[3] : null,
    cadence_raw: cadence,
    altitude_m: altitudeM,
    lat: raw[0] !== undefined ? raw[0] * FIT_CONSTANTS.SEMICIRCLES_TO_DEGREES : null,
    lng: raw[1] !== undefined ? raw[1] * FIT_CONSTANTS.SEMICIRCLES_TO_DEGREES : null
  };
}

/**
 * Converte i campi grezzi di un messaggio FIT `session` (global msg num 18) in oggetto normalizzato.
 * @param {Object<number, number>} raw
 * @return {Object}
 */
function buildParsedFitSession_(raw) {
  const enhancedMaxSpd = raw[125] !== undefined ? raw[125] / 1000 : null;
  const legacyMaxSpd = raw[15] !== undefined ? raw[15] / 1000 : null;
  return {
    total_elapsed_time_sec: raw[7] !== undefined ? raw[7] / 1000 : null,
    total_timer_time_sec: raw[8] !== undefined ? raw[8] / 1000 : null,
    total_distance_m: raw[9] !== undefined ? raw[9] / 100 : null,
    max_speed_ms: enhancedMaxSpd !== null ? enhancedMaxSpd : legacyMaxSpd,
    avg_heart_rate: raw[16] !== undefined ? raw[16] : null,
    max_heart_rate: raw[17] !== undefined ? raw[17] : null,
    avg_cadence: raw[18] !== undefined ? raw[18] : null,
    total_ascent_m: raw[22] !== undefined ? raw[22] : null
  };
}

/**
 * Esegue il parsing completo dei byte di un file `.fit` Garmin estraendo `laps`, `records` e `sessions`.
 * Ottimizzato per Apps Script V8: salta in O(1) tutti i messaggi non rilevanti (mantenendo `lastTimestamp`).
 *
 * @param {Array<number>|Uint8Array} rawBytes Byte del file `.fit` (es. da `fitBlob.getBytes()`)
 * @return {{ok: boolean, laps: Array<Object>, records: Array<Object>, sessions: Array<Object>, byteLength: number, error: string}}
 */
function parseFitBytes(rawBytes) {
  const bytes = toFitUint8Array_(rawBytes);
  const laps = [];
  const records = [];
  const sessions = [];

  if (!isFitHeaderAt(bytes, 0)) {
    return {
      ok: false,
      laps: [],
      records: [],
      sessions: [],
      byteLength: bytes.length,
      error: 'Header FIT non valido (firma ".FIT" assente).'
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let fileOffset = 0;

  while (fileOffset + 12 <= bytes.length && isFitHeaderAt(bytes, fileOffset)) {
    const headerSize = bytes[fileOffset];
    const dataSize = view.getUint32(fileOffset + 4, true);
    const dataStart = fileOffset + headerSize;
    const dataEnd = Math.min(bytes.length, dataStart + dataSize);

    const defs = {};
    let offset = dataStart;
    let lastTimestamp = 0;

    while (offset < dataEnd) {
      const recordHeader = bytes[offset++];
      let localMsgType = 0;
      let isCompressedTs = false;
      let isDefinition = false;
      let hasDevData = false;

      if ((recordHeader & 0x80) !== 0) {
        // Compressed Timestamp Header
        isCompressedTs = true;
        localMsgType = (recordHeader >> 5) & 0x03;
        const tsOffset = recordHeader & 0x1f;
        if (tsOffset >= (lastTimestamp & 0x1f)) {
          lastTimestamp = (lastTimestamp & ~0x1f) + tsOffset;
        } else {
          lastTimestamp = (lastTimestamp & ~0x1f) + tsOffset + 0x20;
        }
      } else {
        isDefinition = (recordHeader & 0x40) !== 0;
        hasDevData = (recordHeader & 0x20) !== 0;
        localMsgType = recordHeader & 0x0f;
      }

      if (isDefinition) {
        if (offset + 5 > dataEnd) break;
        // byte +0 reserved
        const arch = bytes[offset + 1]; // 0 = LE, 1 = BE
        const littleEndian = arch === 0;
        const globalMsgNum = view.getUint16(offset + 2, littleEndian);
        const numFields = bytes[offset + 4];
        offset += 5;

        if (offset + numFields * 3 > dataEnd) break;
        const fields = [];
        let totalSize = 0;
        let tsFieldOffset = -1;
        let tsFieldBaseType = 6;
        let tsFieldSize = 4;

        for (let f = 0; f < numFields; f++) {
          const fieldDefNum = bytes[offset];
          const fieldSize = bytes[offset + 1];
          const baseType = bytes[offset + 2];
          offset += 3;

          if (fieldDefNum === 253 && fieldSize === 4) {
            tsFieldOffset = totalSize;
            tsFieldBaseType = baseType;
            tsFieldSize = fieldSize;
          }

          fields.push({
            num: fieldDefNum,
            size: fieldSize,
            baseType: baseType
          });
          totalSize += fieldSize;
        }

        let devTotalSize = 0;
        if (hasDevData) {
          if (offset + 1 > dataEnd) break;
          const numDevFields = bytes[offset++];
          if (offset + numDevFields * 3 > dataEnd) break;
          for (let df = 0; df < numDevFields; df++) {
            const devFieldSize = bytes[offset + 1];
            offset += 3;
            devTotalSize += devFieldSize;
          }
        }

        defs[localMsgType] = {
          globalMsgNum: globalMsgNum,
          littleEndian: littleEndian,
          fields: fields,
          fieldsTotalSize: totalSize,
          totalSize: totalSize + devTotalSize,
          tsFieldOffset: tsFieldOffset,
          tsFieldBaseType: tsFieldBaseType,
          tsFieldSize: tsFieldSize
        };
      } else {
        // Data Message
        const def = defs[localMsgType];
        if (!def || offset + def.totalSize > dataEnd) {
          break;
        }

        const msgNum = def.globalMsgNum;
        const isTarget =
          msgNum === FIT_CONSTANTS.MSG_LAP ||
          msgNum === FIT_CONSTANTS.MSG_RECORD ||
          msgNum === FIT_CONSTANTS.MSG_SESSION;

        if (!isTarget) {
          // Fast-path O(1): aggiorna solo lastTimestamp se il messaggio contiene campo 253
          if (!isCompressedTs && def.tsFieldOffset !== -1) {
            const tsVal = readFitScalar_(
              view,
              offset + def.tsFieldOffset,
              def.tsFieldSize,
              def.tsFieldBaseType,
              def.littleEndian
            );
            if (tsVal !== null) {
              lastTimestamp = tsVal;
            }
          }
          offset += def.totalSize;
          continue;
        }

        // Messaggio target (lap 19 / record 20 / session 18): decodifica campi standard
        const raw = {};
        if (isCompressedTs) {
          raw[253] = lastTimestamp;
        }

        let fieldCursor = offset;
        for (let i = 0; i < def.fields.length; i++) {
          const fld = def.fields[i];
          const val = readFitScalar_(view, fieldCursor, fld.size, fld.baseType, def.littleEndian);
          if (val !== null) {
            raw[fld.num] = val;
            if (fld.num === 253) {
              lastTimestamp = val;
            }
          }
          fieldCursor += fld.size;
        }

        // Salta anche eventuali developer fields alla fine del messaggio
        offset += def.totalSize;

        if (msgNum === FIT_CONSTANTS.MSG_LAP) {
          laps.push(buildParsedFitLap_(raw, laps.length + 1));
        } else if (msgNum === FIT_CONSTANTS.MSG_RECORD) {
          records.push(buildParsedFitRecord_(raw));
        } else if (msgNum === FIT_CONSTANTS.MSG_SESSION) {
          sessions.push(buildParsedFitSession_(raw));
        }
      }
    }

    // Avanza oltre il blocco dati + 2 byte CRC (per eventuali FIT concatenati)
    const nextFileOffset = dataStart + dataSize + 2;
    if (nextFileOffset <= fileOffset) break;
    fileOffset = nextFileOffset;
  }

  // Calcola `time_sec` relativo al primo record con timestamp valido
  let firstTs = null;
  for (let r = 0; r < records.length; r++) {
    if (records[r].timestampFit !== null) {
      firstTs = records[r].timestampFit;
      break;
    }
  }
  for (let r2 = 0; r2 < records.length; r2++) {
    if (firstTs !== null && records[r2].timestampFit !== null) {
      records[r2].time_sec = Math.max(0, records[r2].timestampFit - firstTs);
    } else {
      records[r2].time_sec = r2;
    }
  }

  return {
    ok: true,
    laps: laps,
    records: records,
    sessions: sessions,
    byteLength: bytes.length,
    error: ''
  };
}


/* ============================================================================
 * CONTROLLO ANOMALIE OGGETTIVE DAL FILE `.fit` (SOLA SEGNALAZIONE, ZERO ALTERAZIONI)
 * ============================================================================ */

/**
 * Analizza i record e i lap estratti dal file `.fit` (piu eventuale FC max di riepilogo)
 * senza modificare alcun valore grezzo, restituendo brevi flag testuali oggettivi per Gemini:
 * 1) Picco FC oltre soglia (`FC_MAX_THRESHOLD`, default 195): `Flag FIT: FC >195 (max X bpm)`
 * 2) Spike ottico isolato (>= 25 bpm in <= 5s con rientro rapido, esclusi i primi 60s): `Flag FIT: possibile spike FC`
 * 3) Pause lunghe nei lap (`Tempo_Totale_sec - Tempo_Movimento_sec >= 30s`): `Flag FIT: pause lap (L3 +65s)`
 *
 * @param {{ok?: boolean, laps?: Array<Object>, records?: Array<Object>}|null} fitData
 * @param {{fcMaxThreshold?: number, summaryMaxHr?: number|null}=} opts
 * @return {Array<string>}
 */
function analyzeFitAnomalies(fitData, opts) {
  const options = opts || {};
  const fcThreshold =
    options.fcMaxThreshold !== undefined && options.fcMaxThreshold !== null && isFinite(Number(options.fcMaxThreshold))
      ? Number(options.fcMaxThreshold)
      : APP_CONFIG.DEFAULT_FC_MAX_THRESHOLD;

  const records = fitData && Array.isArray(fitData.records) ? fitData.records : [];
  const laps = fitData && Array.isArray(fitData.laps) ? fitData.laps : [];
  const flags = [];

  // 1) Picco FC oltre soglia (controlla sia i record FIT sia eventuale maxHR da summaryDTO)
  let peakHr = null;
  if (
    options.summaryMaxHr !== undefined &&
    options.summaryMaxHr !== null &&
    isFinite(Number(options.summaryMaxHr))
  ) {
    peakHr = Number(options.summaryMaxHr);
  }

  const validHrPoints = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || rec.heartrate === null || rec.heartrate === undefined) continue;
    const hr = Number(rec.heartrate);
    const t = rec.time_sec !== null && rec.time_sec !== undefined ? Number(rec.time_sec) : i;
    if (!isFinite(hr) || hr <= 0 || !isFinite(t)) continue;
    if (peakHr === null || hr > peakHr) {
      peakHr = hr;
    }
    validHrPoints.push({ t: t, hr: hr });
  }

  if (peakHr !== null && peakHr > fcThreshold) {
    flags.push('Flag FIT: FC >' + fcThreshold + ' (max ' + Math.round(peakHr) + ' bpm)');
  }

  // 2) Spike ottico isolato: salto >= 25 bpm in <= 5s con rientro rapido entro 15s (esclusi primi 60s)
  let hasOpticalSpike = false;
  for (let j = 1; j < validHrPoints.length && !hasOpticalSpike; j++) {
    const prev = validHrPoints[j - 1];
    const cur = validHrPoints[j];
    if (cur.t <= 60) continue;

    const dt = cur.t - prev.t;
    const dHr = cur.hr - prev.hr;
    if (dt <= 0 || dt > 5 || Math.abs(dHr) < 25) continue;

    // Verifica rientro rapido entro i 15 secondi successivi
    for (let k = j + 1; k < validHrPoints.length; k++) {
      const fut = validHrPoints[k];
      if (fut.t - cur.t > 15) break;
      const returnedTowardsPrev =
        (dHr >= 25 && (cur.hr - fut.hr >= 15 || Math.abs(fut.hr - prev.hr) <= 12)) ||
        (dHr <= -25 && (fut.hr - cur.hr >= 15 || Math.abs(fut.hr - prev.hr) <= 12));
      if (returnedTowardsPrev) {
        hasOpticalSpike = true;
        break;
      }
    }
  }

  if (hasOpticalSpike) {
    flags.push('Flag FIT: possibile spike FC');
  }

  // 3) Pause lunghe nei lap (`Tempo_Totale_sec - Tempo_Movimento_sec >= 30s`)
  const pausedLaps = [];
  for (let l = 0; l < laps.length; l++) {
    const lap = laps[l];
    if (!lap) continue;
    const elapsed = Number(lap.total_elapsed_time_sec);
    const timer = Number(lap.total_timer_time_sec);
    if (!isFinite(elapsed) || !isFinite(timer)) continue;
    const pauseSec = Math.round(elapsed - timer);
    if (pauseSec >= 30) {
      const lapNum = lap.lapIndex || l + 1;
      pausedLaps.push('L' + lapNum + ' +' + pauseSec + 's');
    }
  }

  if (pausedLaps.length > 0) {
    const preview = pausedLaps.slice(0, 3).join(', ');
    const extra = pausedLaps.length > 3 ? ' +' + (pausedLaps.length - 3) : '';
    flags.push('Flag FIT: pause lap (' + preview + extra + ')');
  }

  return flags;
}
