/* Lógica de parseo y cálculo — compartida entre la página y las pruebas en node. */
(function (root) {
  'use strict';

  const DUP_MIN = 10;      // marcas a ≤10 min se consideran repetidas
  const CORTE_MIN = 12 * 60; // marca única antes de las 12:00 = ingreso; después = salida
  const LARGA_MIN = 12 * 60;  // jornada de más de 12 h (cualquier día)
  const LIM_SEMANA = 8 * 60;  // lunes a viernes: aviso si supera 8 h
  const LIM_SABADO = 4 * 60;  // sábado: aviso si supera 4 h

  /** Límite de horas del día según el día de la semana (null = sin límite, domingo). */
  function limiteDia(iso) {
    if (!iso) return null;
    const [y, m, d] = iso.split('-').map(Number);
    const wd = new Date(y, m - 1, d).getDay();
    if (wd >= 1 && wd <= 5) return LIM_SEMANA;
    if (wd === 6) return LIM_SABADO;
    return null;
  }

  const ALERTA_TXT = { mas12: 'Más de 12 h', mas8: 'Más de 8 h (lun a vie)', sab4: 'Sábado: más de 4 h' };
  const pad2 = n => String(n).padStart(2, '0');
  const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  const fmtHM = min => {
    if (min == null || isNaN(min)) return '';
    const neg = min < 0; min = Math.abs(Math.round(min));
    return (neg ? '-' : '') + Math.floor(min / 60) + ':' + pad2(min % 60);
  };
  const fmtClock = min => min == null ? '' : pad2(Math.floor(min / 60)) + ':' + pad2(Math.round(min) % 60);
  const isoDate = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());

  function parsePunches(cell) {
    if (cell == null) return [];
    return String(cell).split(/[\n\r\s]+/).map(s => s.trim()).filter(s => /^\d{1,2}:\d{2}$/.test(s))
      .map(s => s.length === 4 ? '0' + s : s).sort();
  }

  // "2026/01/01 ~ 01/31"  |  "2026/12/15 ~ 2027/01/14"
  function parseDuration(str) {
    const m = String(str).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\s*~\s*(?:(\d{4})\/)?(\d{1,2})\/(\d{1,2})/);
    if (!m) return null;
    const y1 = +m[1], mo1 = +m[2], d1 = +m[3];
    let y2 = m[4] ? +m[4] : y1; const mo2 = +m[5], d2 = +m[6];
    if (!m[4] && (mo2 < mo1 || (mo2 === mo1 && d2 < d1))) y2 = y1 + 1;
    return { desde: new Date(y1, mo1 - 1, d1), hasta: new Date(y2, mo2 - 1, d2) };
  }

  /**
   * Lee la hoja "Logs" (List of Logs) de un export del reloj.
   * rows: array de filas (sheet_to_json header:1).
   * Devuelve { desde, hasta, impreso, dias:[iso...], empleados:[{id, reloj}], marcas:{id:{iso:[hh:mm]}} }
   */
  function parseLogsRows(rows) {
    let dur = null, impreso = '', hdrRow = -1;
    for (let r = 0; r < Math.min(rows.length, 10) && !dur; r++) {
      const row = rows[r] || [];
      for (let c = 0; c < row.length; c++) {
        const v = String(row[c] ?? '');
        if (!dur && /\d{4}\/\d{1,2}\/\d{1,2}\s*~/.test(v)) { dur = parseDuration(v); hdrRow = r; }
      }
      if (dur) {
        for (let c = 0; c < row.length; c++) {
          if (/printed/i.test(String(row[c] ?? ''))) {
            for (let k = c + 1; k < row.length; k++) {
              const v = String(row[k] ?? '').trim();
              if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(v)) { impreso = v.replace(/\//g, '-'); break; }
            }
          }
        }
      }
    }
    if (!dur) throw new Error('No encontré el período ("Duration") en la hoja de marcas.');
    // fila de números de día
    let dayRow = -1;
    for (let r = hdrRow + 1; r < Math.min(rows.length, hdrRow + 4); r++) {
      const row = rows[r] || [];
      if (row.length && Number(row[0]) === dur.desde.getDate()) { dayRow = r; break; }
    }
    if (dayRow < 0) throw new Error('No encontré la fila con los números de día.');
    const colDate = [];
    const cur = new Date(dur.desde);
    const drow = rows[dayRow];
    for (let c = 0; c < drow.length; c++) {
      const n = Number(drow[c]);
      if (!n || cur > dur.hasta) break;
      if (n !== cur.getDate()) throw new Error('Los días de la hoja no coinciden con el período (columna ' + (c + 1) + ').');
      colDate[c] = isoDate(cur);
      cur.setDate(cur.getDate() + 1);
    }
    const empleados = [], marcas = {};
    for (let r = dayRow + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      if (String(row[0] ?? '').trim().replace(':', '') !== 'No') continue;
      // id = primer valor no vacío luego de "No:", nombre = valor luego de "Name:"
      let id = '', nombre = '';
      for (let c = 1; c < row.length; c++) {
        const v = String(row[c] ?? '').trim();
        if (!v) continue;
        if (/^name:?$/i.test(v)) { for (let k = c + 1; k < row.length; k++) { const w = String(row[k] ?? '').trim(); if (w) { if (!/^dept:?$/i.test(w)) nombre = w; break; } } break; }
        if (!id && !/:$/.test(v)) id = v;
      }
      if (!id) continue;
      id = String(parseInt(id, 10) || id);
      const prow = rows[r + 1] || [];
      const m = {};
      let total = 0;
      colDate.forEach((iso, c) => {
        if (!iso) return;
        const p = parsePunches(prow[c]);
        if (p.length) { m[iso] = p; total += p.length; }
      });
      if (!nombre && !total) continue; // legajo vacío en el reloj
      empleados.push({ id, reloj: nombre });
      marcas[id] = m;
    }
    if (!empleados.length) throw new Error('La hoja de marcas no tiene empleados.');
    return { desde: isoDate(dur.desde), hasta: isoDate(dur.hasta), impreso, dias: colDate.filter(Boolean), empleados, marcas };
  }

  /**
   * Lee el export de texto del reloj de Delorenzi: una fila por marca, columnas separadas
   * por tabulación (No · TMNo · EnNo · Name · GMNo · Mode · DateTime).
   * Devuelve lo mismo que parseLogsRows, más { ultima, filas, ignoradas }.
   * Los días cubiertos son todos los días entre la primera y la última marca del archivo.
   */
  const RX_FH = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::\d{2})?$/;
  function parseTxt(text) {
    const lines = String(text || '').replace(/^﻿/, '').split(/\r\n|\n|\r/);
    const hi = lines.findIndex(l => l.trim());
    if (hi < 0) throw new Error('El archivo está vacío.');
    const head = lines[hi];
    const sep = ['\t', ';', ','].find(s => head.includes(s)) || '\t';
    const cols = head.split(sep).map(c => c.trim().toLowerCase());
    let iId = cols.indexOf('enno'), iNom = cols.indexOf('name'), desde = hi + 1;
    if (iId < 0) {
      // Sin encabezado: el legajo es el primer campo y no hay nombres.
      if (!cols.some(c => RX_FH.test(c))) throw new Error('No reconozco el formato: falta la columna "EnNo" (legajo) del export del reloj.');
      iId = 0; iNom = -1; desde = hi;
    }
    const marcas = {}, nombres = {};
    let filas = 0, ignoradas = 0, min = null, max = null, ultima = '';
    for (let i = desde; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      const f = line.split(sep);
      let fh = null;
      for (let k = f.length - 1; k >= 0 && !fh; k--) fh = String(f[k]).trim().match(RX_FH);
      const id = String(parseInt(String(f[iId] ?? '').trim(), 10));
      if (!fh || id === 'NaN') { ignoradas++; continue; }
      const iso = fh[1] + '-' + pad2(fh[2]) + '-' + pad2(fh[3]);
      const hm = pad2(fh[4]) + ':' + fh[5];
      const nom = iNom >= 0 ? String(f[iNom] ?? '').trim() : '';
      if (nom) nombres[id] = nom;
      const m = marcas[id] || (marcas[id] = {});
      (m[iso] || (m[iso] = new Set())).add(hm);
      filas++;
      if (!min || iso < min) min = iso;
      if (!max || iso > max) max = iso;
      if (iso + ' ' + hm > ultima) ultima = iso + ' ' + hm;
    }
    if (!filas) throw new Error('No encontré marcas con fecha y hora. Tiene que ser el export de texto del reloj (EnNo, Name, DateTime).');
    const out = {};
    for (const id of Object.keys(marcas)) {
      out[id] = {};
      for (const iso of Object.keys(marcas[id])) out[id][iso] = Array.from(marcas[id][iso]).sort();
    }
    const dias = [];
    const [y1, m1, d1] = min.split('-').map(Number);
    for (const cur = new Date(y1, m1 - 1, d1); isoDate(cur) <= max; cur.setDate(cur.getDate() + 1)) dias.push(isoDate(cur));
    const empleados = Object.keys(out).sort((a, b) => +a - +b).map(id => ({ id, reloj: nombres[id] || '' }));
    return { desde: min, hasta: max, impreso: max, ultima, dias, empleados, marcas: out, filas, ignoradas };
  }

  function findLogsSheet(wb) {
    const byName = wb.SheetNames.find(n => /^logs?$/i.test(n.trim()));
    if (byName) return byName;
    return wb.SheetNames.find(n => {
      const ws = wb.Sheets[n]; const a1 = ws && ws.A1 && String(ws.A1.v);
      return a1 && /list of logs/i.test(a1);
    });
  }

  /** Ingreso / salida / horas de un día. Horas = última marca − primera marca.
   *  alertas: 'mas12' (más de 12 h), 'mas8' (lun–vie más de 8 h), 'sab4' (sábado más de 4 h).
   *  exceso: minutos por encima del límite del día. */
  function calcDia(punches, iso) {
    const p = (punches || []).slice().sort();
    const mins = p.map(toMin);
    // agrupar marcas repetidas (≤ DUP_MIN)
    const grupos = [];
    mins.forEach(m => {
      const g = grupos[grupos.length - 1];
      if (g && m - g[g.length - 1] <= DUP_MIN) g.push(m); else grupos.push([m]);
    });
    const out = { marcas: p, ingreso: null, salida: null, minutos: 0, estado: 'ok', extras: 0, alertas: [], exceso: 0, limite: limiteDia(iso), obs: '' };
    if (!grupos.length) { out.estado = 'sin'; return out; }
    if (grupos.length === 1) {
      const t = grupos[0][0];
      if (t < CORTE_MIN) { out.ingreso = t; out.estado = 'falta_salida'; out.obs = 'Falta salida'; }
      else { out.salida = grupos[0][grupos[0].length - 1]; out.estado = 'falta_ingreso'; out.obs = 'Falta ingreso'; }
      return out;
    }
    out.ingreso = mins[0];
    out.salida = mins[mins.length - 1];
    out.minutos = out.salida - out.ingreso;
    out.extras = Math.max(0, grupos.length - 2);
    const lim = out.limite;
    if (out.minutos > LARGA_MIN) out.alertas.push('mas12');
    else if (lim === LIM_SEMANA && out.minutos > lim) out.alertas.push('mas8');
    else if (lim === LIM_SABADO && out.minutos > lim) out.alertas.push('sab4');
    if (lim != null && out.minutos > lim) out.exceso = out.minutos - lim;
    const obs = [];
    out.alertas.forEach(a => obs.push(ALERTA_TXT[a]));
    if (grupos.length > 2) obs.push((grupos.length - 2) + ' marca' + (grupos.length > 3 ? 's' : '') + ' intermedia' + (grupos.length > 3 ? 's' : ''));
    out.obs = obs.join(' · ');
    return out;
  }

  const api = { parseLogsRows, parseTxt, findLogsSheet, calcDia, limiteDia, parsePunches, parseDuration, toMin, fmtHM, fmtClock, isoDate, pad2, DUP_MIN, LIM_SEMANA, LIM_SABADO, LARGA_MIN, ALERTA_TXT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Reloj = api;
})(typeof window !== 'undefined' ? window : this);
