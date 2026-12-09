(function () {
  'use strict';
  const R = window.Reloj;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const MES_C = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const DIAS_L = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  const TABS = ['horarios', 'acumulado', 'empleados', 'cargas'];

  const S = {
    db: null, downloads: null, mode: 'loading', canWrite: true,
    meses: {}, empleados: {}, empDocExists: false,
    mesesLoaded: false, empLoaded: false, loadSlow: false, loadErr: null, loadTimer: null,
    ver: 0, cache: null, seed: null, seedChecked: false,
    tab: 'horarios',
    fh: { periodo: null, desde: '', hasta: '', emp: '', ver: 'todos', aus: false, agrupar: 'dia' },
    fa: { periodo: 'todo', desde: '', hasta: '', emp: '', sort: 'nombre', dir: 1 },
    pending: null, saving: false, lastExport: null,
  };

  /* ---------- utilidades ---------- */
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const dateOf = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtFecha = iso => { const d = dateOf(iso); return DIAS[d.getDay()] + ' ' + R.pad2(d.getDate()) + '/' + R.pad2(d.getMonth() + 1) + '/' + String(d.getFullYear()).slice(2); };
  const fmtFechaLarga = iso => { const d = dateOf(iso); return DIAS_L[d.getDay()] + ' ' + d.getDate() + ' de ' + MESES[d.getMonth()].toLowerCase() + ' de ' + d.getFullYear(); };
  const fmtDMY = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '';
  const daysInMonth = mes => { const [y, m] = mes.split('-').map(Number); return new Date(y, m, 0).getDate(); };
  const mesLabel = mes => { const [y, m] = mes.split('-').map(Number); return MESES[m - 1] + ' ' + y; };
  const mesCorto = mes => { const [y, m] = mes.split('-').map(Number); return MES_C[m - 1] + ' ' + String(y).slice(2); };
  const cap = s => String(s || '').replace(/(^|[\s.-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  const dec = min => Math.round(min / 60 * 100) / 100;
  const median = arr => { if (!arr.length) return null; const a = arr.slice().sort((x, y) => x - y); const k = a.length >> 1; return a.length % 2 ? a[k] : Math.round((a[k - 1] + a[k]) / 2); };
  const clone = o => JSON.parse(JSON.stringify(o));

  let toastT = null;
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms || 4000);
  }

  /* ---------- empleados ---------- */
  const empInfo = id => S.empleados[id] || { id, reloj: '', nombre: '', oculto: false };
  const tieneNombre = id => !!String(empInfo(id).nombre || '').trim();
  const nombreDe = id => String(empInfo(id).nombre || '').trim() || cap(empInfo(id).reloj) || ('Legajo ' + id);
  const oculto = id => !!empInfo(id).oculto;
  const nombreHTML = id => tieneNombre(id) ? esc(nombreDe(id))
    : '<span class="name-pending" title="Falta el nombre completo: completalo en la pestaña Empleados">' + esc(nombreDe(id)) + '</span>';
  const byNombre = (a, b) => nombreDe(a).localeCompare(nombreDe(b), 'es', { sensitivity: 'base' }) || (+a - +b);

  /* ---------- datos derivados ---------- */
  const mesesOrden = () => Object.keys(S.meses).sort();
  const hasData = () => mesesOrden().length > 0;

  /** Días en que terminó un export a mitad de jornada → hora de la última marca del archivo.
   *  Solo cuenta si ninguna carga posterior volvió a cubrir ese día. */
  function cortes() {
    const out = {};
    for (const mes of mesesOrden()) {
      const fs = S.meses[mes].fuentes || [];
      for (const f of fs) {
        if (!f.ultima || f.ultima.slice(0, 10) !== f.hasta || f.hasta.slice(0, 7) !== mes) continue;
        const pisado = fs.some(g => g !== f && (g.cargado || '') > (f.cargado || '') && g.desde <= f.hasta && g.hasta >= f.hasta);
        if (!pisado) out[f.hasta] = R.toMin(f.ultima.slice(11));
      }
    }
    return out;
  }

  function records() {
    if (S.cache && S.cache.ver === S.ver) return S.cache;
    const list = [], activos = {}, have = new Set(), corte = cortes();
    for (const mes of mesesOrden()) {
      const dias = S.meses[mes].dias || {};
      activos[mes] = new Set();
      for (const id of Object.keys(dias)) {
        for (const dd of Object.keys(dias[id])) {
          const punches = String(dias[id][dd]).split(' ').filter(Boolean);
          if (!punches.length) continue;
          const iso = mes + '-' + dd;
          const c = R.calcDia(punches, iso);
          if (corte[iso] != null && (c.estado === 'falta_salida' || c.estado === 'falta_ingreso')) {
            // Una sola marca el día en que se bajó el export: la jornada seguía abierta.
            c.ingreso = c.ingreso != null ? c.ingreso : c.salida; c.salida = null;
            c.estado = 'en_curso'; c.corte = corte[iso]; c.obs = 'En curso al exportar';
          }
          list.push(Object.assign({ iso, id }, c));
          activos[mes].add(id); have.add(id + '|' + iso);
        }
      }
    }
    S.cache = { ver: S.ver, list, activos, have, corte };
    return S.cache;
  }

  function rango(f) {
    if (f.periodo === 'todo') return ['0000-00-00', '9999-99-99'];
    if (f.periodo === 'rango') return [f.desde || '0000-00-00', f.hasta || '9999-99-99'];
    return [f.periodo + '-01', f.periodo + '-31'];
  }
  const incompleto = r => r.estado === 'falta_ingreso' || r.estado === 'falta_salida';
  const conAlerta = r => !!(r.alertas && r.alertas.length);
  const esInc = r => incompleto(r) || r.estado === 'ausente' || conAlerta(r);
  const sev = r => (r.estado === 'ausente' || (r.alertas || []).includes('mas12')) ? 'crit' : (esInc(r) ? 'warn' : '');
  const PASO = 600; // filas por tanda en Horarios
  const VER = { todos: () => true, revisar: esInc, excesos: conAlerta, incompletas: r => incompleto(r) || r.estado === 'ausente' };

  function ausencias(desde, hasta, emp) {
    const { activos, have, corte } = records(); const out = [];
    for (const mes of mesesOrden()) {
      for (const dd of (S.meses[mes].cubiertos || [])) {
        const iso = mes + '-' + dd;
        if (iso < desde || iso > hasta || dateOf(iso).getDay() === 0 || corte[iso] != null) continue;
        for (const id of (activos[mes] || [])) {
          if (oculto(id) || (emp && id !== emp) || have.has(id + '|' + iso)) continue;
          out.push({ iso, id, marcas: [], ingreso: null, salida: null, minutos: 0, estado: 'ausente', extras: 0, alertas: [], exceso: 0 });
        }
      }
    }
    return out;
  }

  function coberturaTxt(mes) {
    const c = (S.meses[mes].cubiertos || []).map(Number).sort((a, b) => a - b);
    if (!c.length || c.length === daysInMonth(mes)) return '';
    return ' (' + c[0] + ' al ' + c[c.length - 1] + ')';
  }

  /* ---------- filtros ---------- */
  function periodoOptions(f) {
    const ms = mesesOrden().slice().reverse();
    return ms.map(m => `<option value="${m}"${f.periodo === m ? ' selected' : ''}>${mesLabel(m)}${coberturaTxt(m)}</option>`).join('')
      + `<option value="todo"${f.periodo === 'todo' ? ' selected' : ''}>Todo el historial</option>`
      + `<option value="rango"${f.periodo === 'rango' ? ' selected' : ''}>Rango de fechas…</option>`;
  }
  function empOptions(sel) {
    const ids = Object.keys(S.empleados).filter(id => !oculto(id));
    records().list.forEach(r => { if (!S.empleados[r.id] && !ids.includes(r.id)) ids.push(r.id); });
    return ids.sort(byNombre).map(id => `<option value="${esc(id)}"${sel === id ? ' selected' : ''}>${esc(nombreDe(id))} · Leg. ${esc(id)}</option>`).join('');
  }
  function filtersHTML(key, f, extra) {
    return `<div class="filters">
      <div class="field"><label for="${key}-periodo">Período</label><select id="${key}-periodo" data-f="${key}" data-k="periodo">${periodoOptions(f)}</select></div>
      ${f.periodo === 'rango' ? `<div class="field"><label for="${key}-desde">Desde</label><input type="date" id="${key}-desde" data-f="${key}" data-k="desde" value="${esc(f.desde)}"></div>
      <div class="field"><label for="${key}-hasta">Hasta</label><input type="date" id="${key}-hasta" data-f="${key}" data-k="hasta" value="${esc(f.hasta)}"></div>` : ''}
      <div class="field"><label for="${key}-emp">Empleado</label><select id="${key}-emp" data-f="${key}" data-k="emp"><option value="">Todos</option>${empOptions(f.emp)}</select></div>
      ${extra || ''}
    </div>`;
  }

  function stateHTML() {
    if (!S.mesesLoaded) return `<div class="tablebox"><div class="empty"><strong>Cargando historial…</strong>${S.loadSlow ? 'El almacenamiento todavía no responde. Revisá tu conexión.' : ''}</div></div>`;
    return `<div class="tablebox"><div class="empty"><strong>Todavía no hay marcas cargadas</strong>Cargá el export del reloj (.TXT) con el botón de arriba o arrastrá el archivo a esta página.${S.local ? ' El historial y los nombres quedan guardados en este navegador.' : ''}</div></div>`;
  }

  const exportBtn = id => `<button class="btn small" id="${id}" type="button">Descargar Excel</button>`;

  /* ---------- Horarios ---------- */
  function obsHTML(r) {
    const out = [];
    if (r.estado === 'ausente') out.push('<span class="chip crit">Sin marcas</span>');
    if (r.estado === 'falta_salida') out.push('<span class="chip warn">Falta salida</span>');
    if (r.estado === 'falta_ingreso') out.push('<span class="chip warn">Falta ingreso</span>');
    if (r.estado === 'en_curso') out.push(`<span class="chip info" title="El export se bajó a las ${R.fmtClock(r.corte)}: la salida se verá en la próxima carga">En curso al exportar (${R.fmtClock(r.corte)})</span>`);
    (r.alertas || []).forEach(a => out.push(`<span class="chip ${a === 'mas12' ? 'crit' : 'warn'}">${esc(R.ALERTA_TXT[a])}</span>`));
    if (r.extras) out.push(`<span class="muted small">${r.extras} marca${r.extras > 1 ? 's' : ''} intermedia${r.extras > 1 ? 's' : ''}</span>`);
    return out.join(' ');
  }
  function obsTxt(r) {
    const o = [];
    if (r.estado === 'ausente') o.push('Sin marcas');
    if (r.estado === 'falta_salida') o.push('Falta salida');
    if (r.estado === 'falta_ingreso') o.push('Falta ingreso');
    if (r.estado === 'en_curso') o.push('En curso al exportar');
    (r.alertas || []).forEach(a => o.push(R.ALERTA_TXT[a]));
    if (r.extras) o.push(r.extras + ' marca(s) intermedia(s)');
    return o.join(' · ');
  }
  const horaCell = (min, r) => min != null ? R.fmtClock(min) : ((r.estado === 'ausente' || r.estado === 'en_curso') ? '<span class="muted">—</span>' : '<span class="miss" title="Marca faltante">falta</span>');
  const ICON_ST = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.6v4.1"/><circle cx="8" cy="11.2" r=".5" fill="currentColor"/></svg>';
  const stIcon = sv => sv ? `<span class="st ${sv}" role="img" aria-label="${sv === 'crit' ? 'Crítico' : 'A revisar'}">${ICON_ST}</span>` : '<span class="st none" aria-hidden="true"></span>';

  function horariosRows() {
    const f = S.fh; const [d, h] = rango(f);
    let rows = records().list.filter(r => r.iso >= d && r.iso <= h && !oculto(r.id) && (!f.emp || r.id === f.emp));
    if (f.aus) rows = rows.concat(ausencias(d, h, f.emp));
    const all = rows;
    rows = rows.filter(VER[f.ver] || VER.todos);
    if (f.agrupar === 'dia') rows.sort((a, b) => b.iso.localeCompare(a.iso) || byNombre(a.id, b.id));
    else rows.sort((a, b) => byNombre(a.id, b.id) || a.iso.localeCompare(b.iso));
    return { all, rows };
  }

  function renderHorarios() {
    const el = $('#tab-horarios'); const f = S.fh;
    if (!hasData()) { el.innerHTML = stateHTML(); return; }
    if (!f.periodo || (f.periodo !== 'todo' && f.periodo !== 'rango' && !S.meses[f.periodo])) f.periodo = mesesOrden().slice(-1)[0];
    const { all, rows } = horariosRows();
    const conMarca = all.filter(r => r.estado !== 'ausente');
    const totMin = conMarca.reduce((s, r) => s + r.minutos, 0);
    const nEmp = new Set(conMarca.map(r => r.id)).size;
    const nInc = all.filter(esInc).length;
    const nExc = all.filter(conAlerta).length;
    const nIncomp = all.filter(r => incompleto(r) || r.estado === 'ausente').length;
    const totExc = all.reduce((s, r) => s + (r.exceso || 0), 0);

    const verOpt = [['todos', 'Todos los días'], ['revisar', 'Solo a revisar'], ['excesos', 'Excesos de horas'], ['incompletas', 'Marcas incompletas']]
      .map(([v, t]) => `<option value="${v}"${f.ver === v ? ' selected' : ''}>${t}</option>`).join('');
    const extra = `<div class="field"><label for="h-ver">Ver</label><select id="h-ver" data-f="fh" data-k="ver">${verOpt}</select></div>
      <label class="check" title="Días de lunes a sábado sin ninguna marca, para empleados que marcaron ese mes. Incluye feriados."><input type="checkbox" id="h-aus" data-f="fh" data-k="aus"${f.aus ? ' checked' : ''}> Mostrar días sin marca</label>
      <span class="spacer"></span>
      <div class="field"><span class="lbl" id="lbl-agrupar">Agrupar por</span><div class="seg" role="group" aria-labelledby="lbl-agrupar">
        <button type="button" data-agrupar="dia" aria-pressed="${f.agrupar === 'dia'}">Día</button>
        <button type="button" data-agrupar="empleado" aria-pressed="${f.agrupar === 'empleado'}">Empleado</button></div></div>`;

    let body = '', cur = null;
    const groupMeta = {};
    const lim = f.lim || PASO;
    rows.forEach(r => {
      const k = f.agrupar === 'dia' ? r.iso : r.id;
      const g = groupMeta[k] || (groupMeta[k] = { n: 0, min: 0, inc: 0 });
      if (r.estado !== 'ausente') g.n++;
      g.min += r.minutos; if (esInc(r)) g.inc++;
    });
    for (const r of rows.slice(0, lim)) {
      const k = f.agrupar === 'dia' ? r.iso : r.id;
      if (k !== cur) {
        cur = k; const g = groupMeta[k];
        const meta = f.ver !== 'todos' ? `${g.inc} a revisar` : (f.agrupar === 'dia'
          ? `${g.n} con marca · ${R.fmtHM(g.min)} h`
          : `Leg. ${esc(r.id)} · ${g.n} día${g.n === 1 ? '' : 's'} · ${R.fmtHM(g.min)} h`) + (g.inc ? ` · ${g.inc} a revisar` : '');
        body += `<tr class="group"><td colspan="7">${f.agrupar === 'dia' ? esc(fmtFechaLarga(r.iso)) : nombreHTML(r.id)}<span class="meta">${meta}</span></td></tr>`;
      }
      body += `<tr class="row ${sev(r)}"><td class="mono">${stIcon(sev(r))}${fmtFecha(r.iso)}</td><td>${nombreHTML(r.id)} <span class="muted small">Leg. ${esc(r.id)}</span></td>
        <td class="mono">${horaCell(r.ingreso, r)}</td><td class="mono">${horaCell(r.salida, r)}</td>
        <td class="mono num">${r.minutos ? R.fmtHM(r.minutos) + (r.exceso ? ` <span class="over" title="Por encima del límite del día (${R.fmtHM(r.limite)} h)">+${R.fmtHM(r.exceso)}</span>` : '') : '<span class="muted">—</span>'}</td>
        <td class="mono muted small">${esc(r.marcas.join(' · '))}</td><td>${obsHTML(r)}</td></tr>`;
    }
    const resto = rows.length - lim;
    const mas = resto > 0 ? `<div class="more"><span class="muted small">Mostrando ${lim.toLocaleString('es-AR')} de ${rows.length.toLocaleString('es-AR')} filas</span><button class="btn small" type="button" data-mas="1">Mostrar ${Math.min(PASO, resto).toLocaleString('es-AR')} más</button>${resto > PASO ? '<button class="btn small" type="button" data-mas="all">Mostrar todas</button>' : ''}</div>` : '';
    const tabla = rows.length
      ? `<div class="tablebox tall"><table><thead><tr><th>Fecha</th><th>Nombre y apellido</th><th>Ingreso</th><th>Salida</th><th class="num">Horas</th><th>Marcas del reloj</th><th>Observación</th></tr></thead><tbody>${body}</tbody></table>${mas}</div>`
      : `<div class="tablebox"><div class="empty"><strong>Sin registros para este filtro</strong>Probá con otro período o empleado.</div></div>`;

    el.innerHTML = filtersHTML('fh', f, extra) + `
      <div class="stats">
        <div class="stat"><div class="k">Días con marca</div><div class="v">${conMarca.length}</div></div>
        <div class="stat"><div class="k">Horas registradas</div><div class="v">${R.fmtHM(totMin)}</div></div>
        <div class="stat"><div class="k">Empleados</div><div class="v">${nEmp}</div></div>
        <div class="stat${nExc ? ' alert' : ''}"><div class="k">Excesos de horas</div><div class="v">${nExc}<span class="muted small"> ${nExc === 1 ? 'día' : 'días'} · +${R.fmtHM(totExc)} h</span></div></div>
        <div class="stat${nIncomp ? ' alert' : ''}"><div class="k">Marcas incompletas</div><div class="v">${nIncomp}</div></div>
      </div>
      <div class="toolbar"><h2>${periodoTitulo(f)}</h2>${exportBtn('btnXlsH')}</div>
      ${tabla}
      ${cortesTxt(all)}
      <p class="note">Avisos de horas: lunes a viernes, más de 8 h; sábado, más de 4 h; cualquier día, más de 12 h (en rojo). El “+” al lado de las horas es el tiempo por encima del límite del día. Ingreso = primera marca del día; salida = última marca; horas = salida − ingreso. Las marcas repetidas con menos de ${R.DUP_MIN} minutos de diferencia cuentan como una sola. Un día con una sola marca queda como “falta salida” (antes de las 12:00) o “falta ingreso” (después) y no suma horas.</p>`;
  }

  function cortesTxt(rows) {
    const c = records().corte;
    const dias = Object.keys(c).filter(iso => rows.some(r => r.iso === iso)).sort();
    if (!dias.length) return '';
    return `<p class="note"><span class="chip info">En curso al exportar</span> ${dias.map(iso => `El ${fmtDMY(iso)} el export se bajó a las ${R.fmtClock(c[iso])}`).join('; ')}: quien tenía una sola marca ese día figura “en curso” y no como marca faltante. Se completa al cargar el próximo export.</p>`;
  }

  function periodoTitulo(f) {
    if (f.periodo === 'todo') return 'Todo el historial';
    if (f.periodo === 'rango') return 'Del ' + (fmtDMY(f.desde) || 'inicio') + ' al ' + (fmtDMY(f.hasta) || 'hoy');
    return mesLabel(f.periodo) + coberturaTxt(f.periodo);
  }

  /* ---------- Excel: celdas con formato ---------- */
  const XL = {
    fecha: iso => ({ t: 'n', v: (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 864e5, z: 'dd/mm/yyyy' }),
    hora: min => min == null ? null : { t: 'n', v: min / 1440, z: 'hh:mm' },
    dur: min => ({ t: 'n', v: (min || 0) / 1440, z: '[h]:mm' }),
    dec: min => ({ t: 'n', v: dec(min || 0), z: '0.00' }),
  };
  const estadoTxt = r => r.estado === 'ausente' ? 'Sin marcas' : r.estado === 'falta_salida' ? 'Falta salida' : r.estado === 'falta_ingreso' ? 'Falta ingreso' : r.estado === 'en_curso' ? 'En curso al exportar' : 'Completo';
  const HOR_HDR = ['Fecha', 'Día', 'Legajo', 'Nombre y apellido', 'Nombre en el reloj', 'Ingreso', 'Salida', 'Horas', 'Horas (decimal)', 'Límite del día', 'Exceso', 'Exceso (decimal)', 'Aviso de horas', 'Marcas', 'Marcas del reloj'];
  const HOR_COLS = [11, 10, 8, 28, 16, 8, 8, 8, 10, 10, 8, 10, 22, 13, 30];
  const horRow = r => [XL.fecha(r.iso), DIAS_L[dateOf(r.iso).getDay()], +r.id || r.id, nombreDe(r.id), empInfo(r.id).reloj || '',
    XL.hora(r.ingreso), XL.hora(r.salida), r.minutos ? XL.dur(r.minutos) : null, r.minutos ? XL.dec(r.minutos) : null,
    r.limite != null ? XL.dur(r.limite) : null, r.exceso ? XL.dur(r.exceso) : null, r.exceso ? XL.dec(r.exceso) : null,
    (r.alertas || []).map(a => R.ALERTA_TXT[a]).join(' · ') || null, estadoTxt(r), r.marcas.join(' ')];

  function exportHorarios() {
    const { rows } = horariosRows();
    const aoa = [HOR_HDR].concat(rows.map(horRow));
    const nombre = 'horarios_delorenzi_' + (S.fh.periodo === 'todo' ? 'historial' : S.fh.periodo === 'rango' ? (S.fh.desde + '_' + S.fh.hasta) : S.fh.periodo) + '.xlsx';
    descargar(nombre, [{ name: 'Horarios', aoa, cols: HOR_COLS }]);
  }

  /* ---------- Acumulado ---------- */
  function acumular(rs) {
    const by = {};
    for (const r of rs) {
      const o = by[r.id] || (by[r.id] = { id: r.id, dias: 0, min: 0, inc: 0, exc: 0, diasExc: 0, ing: [], sal: [], meses: {}, primero: r.iso, ultimo: r.iso });
      const mk = r.iso.slice(0, 7);
      const mm = o.meses[mk] || (o.meses[mk] = { min: 0, dias: 0, exc: 0, diasExc: 0, inc: 0 });
      if (r.minutos > 0) { o.dias++; o.min += r.minutos; o.ing.push(r.ingreso); o.sal.push(r.salida); mm.min += r.minutos; mm.dias++; }
      if (conAlerta(r)) { o.diasExc++; mm.diasExc++; }
      if (r.exceso) { o.exc += r.exceso; mm.exc += r.exceso; }
      if (incompleto(r)) { o.inc++; mm.inc++; }
      if (r.iso < o.primero) o.primero = r.iso; if (r.iso > o.ultimo) o.ultimo = r.iso;
    }
    return Object.values(by).map(o => Object.assign(o, { nombre: nombreDe(o.id), prom: o.dias ? o.min / o.dias : 0, ingMed: median(o.ing), salMed: median(o.sal) }));
  }

  function acumuladoData() {
    const f = S.fa; const [d, h] = rango(f);
    const rs = records().list.filter(r => r.iso >= d && r.iso <= h && !oculto(r.id) && (!f.emp || r.id === f.emp));
    const meses = mesesOrden().filter(m => m + '-31' >= d && m + '-01' <= h);
    const rows = acumular(rs);
    const s = f.sort, dir = f.dir;
    rows.sort((a, b) => {
      let v;
      if (s === 'nombre') v = byNombre(a.id, b.id);
      else if (s.startsWith('m:')) v = ((a.meses[s.slice(2)] || {}).min || 0) - ((b.meses[s.slice(2)] || {}).min || 0);
      else v = (a[s] || 0) - (b[s] || 0);
      return v * dir || byNombre(a.id, b.id);
    });
    return { rows, meses };
  }

  function renderAcumulado() {
    const el = $('#tab-acumulado'); const f = S.fa;
    if (!hasData()) { el.innerHTML = stateHTML(); return; }
    if (f.periodo !== 'todo' && f.periodo !== 'rango' && !S.meses[f.periodo]) f.periodo = 'todo';
    const { rows, meses } = acumuladoData();
    let max = 0; rows.forEach(o => meses.forEach(m => { const v = (o.meses[m] || {}).min || 0; if (v > max) max = v; }));
    const th = (key, label, cls) => {
      const on = f.sort === key; const arrow = on ? `<svg class="arrow" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="${f.dir > 0 ? 'M3 7.5 6 4.5l3 3' : 'M3 4.5 6 7.5l3-3'}"/></svg>` : '';
      return `<th class="sortable ${key === 'nombre' ? 'stick ' : ''}${cls || ''}" data-sort="${key}" aria-sort="${on ? (f.dir > 0 ? 'ascending' : 'descending') : 'none'}" tabindex="0">${label}${arrow}</th>`;
    };
    const tot = { dias: 0, min: 0, inc: 0, exc: 0, diasExc: 0, meses: {} };
    const body = rows.map(o => {
      tot.dias += o.dias; tot.min += o.min; tot.inc += o.inc; tot.exc += o.exc; tot.diasExc += o.diasExc;
      const cells = meses.map(m => {
        const v = o.meses[m]; if (!v || !v.min) return '<td class="heat mono muted">—</td>';
        tot.meses[m] = (tot.meses[m] || 0) + v.min;
        const pct = max ? Math.round(6 + 30 * v.min / max) : 0;
        return `<td class="heat mono" style="background: color-mix(in srgb, var(--accent) ${pct}%, transparent)" title="${esc(nombreDe(o.id))} · ${mesLabel(m)}: ${v.dias} días, ${R.fmtHM(v.min)} h${v.exc ? ' · ' + v.diasExc + ' días con exceso (+' + R.fmtHM(v.exc) + ' h)' : ''}">${R.fmtHM(v.min)}</td>`;
      }).join('');
      return `<tr class="row"><td class="stick"><button class="btn small" type="button" data-ver="${esc(o.id)}" title="Ver los días de este empleado" style="border:0;padding:0;background:none;font-weight:500">${nombreHTML(o.id)}</button> <span class="muted small">Leg. ${esc(o.id)}</span></td>
        <td class="num">${o.dias}</td><td class="num mono"><strong>${R.fmtHM(o.min)}</strong></td><td class="num mono">${R.fmtHM(o.prom)}</td>
        <td class="mono">${o.ingMed != null ? R.fmtClock(o.ingMed) : '—'}</td><td class="mono">${o.salMed != null ? R.fmtClock(o.salMed) : '—'}</td>
        <td class="num">${o.diasExc ? `<span class="chip warn">${o.diasExc}</span>` : '<span class="muted">0</span>'}</td>
        <td class="num mono">${o.exc ? '<span class="over">+' + R.fmtHM(o.exc) + '</span>' : '<span class="muted">—</span>'}</td>
        <td class="num">${o.inc ? `<span class="chip warn">${o.inc}</span>` : '<span class="muted">0</span>'}</td>${cells}</tr>`;
    }).join('');
    const foot = rows.length ? `<tfoot><tr><td class="stick">Total · ${rows.length} empleados</td><td class="num">${tot.dias}</td><td class="num mono">${R.fmtHM(tot.min)}</td><td class="num mono">${tot.dias ? R.fmtHM(tot.min / tot.dias) : '—'}</td><td></td><td></td><td class="num">${tot.diasExc}</td><td class="num mono">+${R.fmtHM(tot.exc)}</td><td class="num">${tot.inc}</td>${meses.map(m => `<td class="num mono">${tot.meses[m] ? R.fmtHM(tot.meses[m]) : '—'}</td>`).join('')}</tr></tfoot>` : '';
    const tabla = rows.length ? `<div class="tablebox tall"><table><thead><tr>${th('nombre', 'Nombre y apellido')}${th('dias', 'Días trab.', 'num')}${th('min', 'Horas totales', 'num')}${th('prom', 'Prom. por día', 'num')}<th>Ingreso típico</th><th>Salida típica</th>${th('diasExc', 'Días con exceso', 'num')}${th('exc', 'Horas excedentes', 'num')}${th('inc', 'Días incompletos', 'num')}${meses.map(m => th('m:' + m, mesCorto(m), 'num')).join('')}</tr></thead><tbody>${body}</tbody>${foot}</table></div>`
      : `<div class="tablebox"><div class="empty"><strong>Sin registros para este filtro</strong>Probá con otro período o empleado.</div></div>`;
    el.innerHTML = filtersHTML('fa', f) + `
      <div class="toolbar"><h2>Horas acumuladas · ${periodoTitulo(f)}</h2>${exportBtn('btnXlsA')}</div>
      ${tabla}
      <p class="note">Suma las horas de todos los exports cargados. Días trabajados = días con ingreso y salida. Ingreso y salida típicos = mediana del período. Días con exceso = lunes a viernes con más de 8 h, sábados con más de 4 h o cualquier día con más de 12 h; horas excedentes = tiempo por encima de esos límites (los domingos no tienen límite). Los días incompletos (una sola marca) no suman horas. Hacé clic en un nombre para ver sus días.</p>`;
  }

  const ACU_HDR = ['Legajo', 'Nombre y apellido', 'Nombre en el reloj', 'Días trabajados', 'Horas', 'Horas (decimal)', 'Promedio por día', 'Ingreso típico', 'Salida típica', 'Días con exceso', 'Horas excedentes', 'Horas excedentes (decimal)', 'Días incompletos', 'Primera marca', 'Última marca'];
  const ACU_COLS = [8, 28, 16, 10, 9, 10, 10, 10, 10, 10, 11, 12, 10, 12, 12];
  const acuRow = o => [+o.id || o.id, nombreDe(o.id), empInfo(o.id).reloj || '', o.dias, XL.dur(o.min), XL.dec(o.min), XL.dur(Math.round(o.prom)),
    XL.hora(o.ingMed), XL.hora(o.salMed), o.diasExc, XL.dur(o.exc), XL.dec(o.exc), o.inc, XL.fecha(o.primero), XL.fecha(o.ultimo)];

  function exportAcumulado() {
    const { rows, meses } = acumuladoData();
    const aoa = [ACU_HDR.concat(meses.map(m => mesCorto(m) + ' (horas)'))];
    rows.forEach(o => aoa.push(acuRow(o).concat(meses.map(m => o.meses[m] ? XL.dec(o.meses[m].min) : 0))));
    const nombre = 'acumulado_delorenzi_' + (S.fa.periodo === 'todo' ? 'historial' : S.fa.periodo === 'rango' ? (S.fa.desde + '_' + S.fa.hasta) : S.fa.periodo) + '.xlsx';
    descargar(nombre, [{ name: 'Acumulado', aoa, cols: ACU_COLS.concat(meses.map(() => 11)) }]);
  }

  /** Libro completo: todo el historial, todos los legajos. */
  function exportTodo() {
    if (!hasData()) { toast('Todavía no hay marcas cargadas para exportar.'); return; }
    const all = records().list.slice().sort((a, b) => a.iso.localeCompare(b.iso) || byNombre(a.id, b.id));
    const meses = mesesOrden();
    const acc = acumular(all).sort((a, b) => byNombre(a.id, b.id));
    const hor = [HOR_HDR].concat(all.map(horRow));
    const acu = [ACU_HDR.concat(meses.map(m => mesCorto(m) + ' (horas)'))].concat(acc.map(o => acuRow(o).concat(meses.map(m => o.meses[m] ? XL.dec(o.meses[m].min) : 0))));
    const pm = [['Mes', 'Legajo', 'Nombre y apellido', 'Días trabajados', 'Horas', 'Horas (decimal)', 'Días con exceso', 'Horas excedentes', 'Horas excedentes (decimal)', 'Días incompletos', 'Días cubiertos por el export']];
    meses.forEach(m => acc.slice().sort((a, b) => byNombre(a.id, b.id)).forEach(o => {
      const v = o.meses[m]; if (!v) return;
      pm.push([{ t: 'n', v: XL.fecha(m + '-01').v, z: 'mmm yyyy' }, +o.id || o.id, nombreDe(o.id), v.dias, XL.dur(v.min), XL.dec(v.min), v.diasExc, XL.dur(v.exc), XL.dec(v.exc), v.inc, (S.meses[m].cubiertos || []).length]);
    }));
    const st = {}; all.forEach(r => { const s = st[r.id] || (st[r.id] = { n: 0, a: r.iso, b: r.iso }); s.n++; if (r.iso < s.a) s.a = r.iso; if (r.iso > s.b) s.b = r.iso; });
    const emp = [['Legajo', 'Nombre en el reloj', 'Nombre y apellido', 'Oculto en la página', 'Días con marca', 'Primera marca', 'Última marca']];
    Object.keys(S.empleados).sort((a, b) => (+a - +b) || a.localeCompare(b)).forEach(id => {
      const e = empInfo(id), s = st[id];
      emp.push([+id || id, e.reloj || '', e.nombre || '', e.oculto ? 'Sí' : 'No', s ? s.n : 0, s ? XL.fecha(s.a) : null, s ? XL.fecha(s.b) : null]);
    });
    const a = all[0].iso, z = all[all.length - 1].iso;
    descargar('asistencia_delorenzi_' + a + '_al_' + z + '.xlsx', [
      { name: 'Horarios', aoa: hor, cols: HOR_COLS },
      { name: 'Acumulado', aoa: acu, cols: ACU_COLS.concat(meses.map(() => 11)) },
      { name: 'Por mes', aoa: pm, cols: [10, 8, 28, 10, 9, 10, 10, 11, 12, 10, 12] },
      { name: 'Empleados', aoa: emp, cols: [8, 16, 28, 12, 10, 12, 12] },
    ]);
  }

  /* ---------- Empleados ---------- */
  function renderEmpleados() {
    const el = $('#tab-empleados');
    if (!S.empLoaded || (!hasData() && !Object.keys(S.empleados).length)) { el.innerHTML = stateHTML(); return; }
    const stats = {};
    records().list.forEach(r => { const s = stats[r.id] || (stats[r.id] = { n: 0, a: r.iso, b: r.iso }); s.n++; if (r.iso < s.a) s.a = r.iso; if (r.iso > s.b) s.b = r.iso; });
    const ids = Object.keys(S.empleados).sort((a, b) => (+a - +b) || a.localeCompare(b));
    const faltan = ids.filter(id => !oculto(id) && !tieneNombre(id)).length;
    const dis = S.canWrite ? '' : ' disabled';
    const body = ids.map(id => {
      const e = empInfo(id); const s = stats[id];
      return `<tr class="row${e.oculto ? ' muted' : ''}"><td class="mono">${esc(id)}</td><td class="mono">${esc(e.reloj || '—')}</td>
        <td><input class="name" type="text" id="nom-${esc(id)}" data-emp="${esc(id)}" value="${esc(e.nombre || '')}" placeholder="Nombre y apellido de ${esc(cap(e.reloj) || 'legajo ' + id)}" aria-label="Nombre y apellido del legajo ${esc(id)}"${dis}><span class="saved" id="ok-${esc(id)}"></span></td>
        <td class="num">${s ? s.n : 0}</td><td class="mono">${s ? fmtDMY(s.a) : '—'}</td><td class="mono">${s ? fmtDMY(s.b) : '—'}</td>
        <td><label class="check"><input type="checkbox" id="oc-${esc(id)}" data-ocultar="${esc(id)}"${e.oculto ? ' checked' : ''}${dis}> Ocultar</label></td></tr>`;
    }).join('');
    el.innerHTML = `<div class="toolbar"><h2>Empleados del reloj</h2><p class="muted">${faltan ? faltan + ' sin nombre completo' : 'Todos tienen nombre completo'}</p></div>
      <div class="tablebox"><table><thead><tr><th>Legajo</th><th>Nombre en el reloj</th><th>Nombre y apellido</th><th class="num">Días con marca</th><th>Primera marca</th><th>Última marca</th><th>Listados</th></tr></thead><tbody>${body}</tbody></table></div>
      <p class="note">El reloj guarda solo un nombre corto por legajo. Escribí el nombre y apellido una vez y se usa en todas las cargas, pasadas y futuras; se guarda al salir del campo. “Ocultar” saca al legajo de Horarios y Acumulado (por ejemplo, alguien que ya no trabaja) sin borrar sus marcas.</p>`;
  }

  /* ---------- Cargas ---------- */
  function renderCargas() {
    const el = $('#tab-cargas');
    if (!hasData()) { el.innerHTML = stateHTML(); return; }
    const ms = mesesOrden().slice().reverse();
    const cards = ms.map(m => {
      const n = daysInMonth(m); const cub = new Set(S.meses[m].cubiertos || []);
      let strip = ''; for (let d = 1; d <= 31; d++) strip += d > n ? '<i class="off"></i>' : `<i class="${cub.has(R.pad2(d)) ? 'on' : ''}" title="${d}/${m.slice(5)}"></i>`;
      const parcial = cub.size < n;
      return `<div class="covcard"><div class="m">${mesLabel(m)}</div><div class="muted small">${cub.size} de ${n} días${parcial ? ' · <span class="chip warn">parcial</span>' : ''}</div><div class="daystrip">${strip}</div></div>`;
    }).join('');
    const fuentes = []; const seen = new Set();
    ms.forEach(m => (S.meses[m].fuentes || []).forEach(x => { const k = x.archivo + '|' + x.cargado + '|' + x.desde; if (!seen.has(k)) { seen.add(k); fuentes.push(x); } }));
    fuentes.sort((a, b) => (b.cargado || '').localeCompare(a.cargado || '') || b.desde.localeCompare(a.desde));
    const ultTxt = x => x.ultima ? fmtDMY(x.ultima.slice(0, 10)) + ' ' + x.ultima.slice(11) : (x.impreso ? fmtDMY(x.impreso) : '—');
    const filas = fuentes.map(x => `<tr class="row"><td>${esc(x.archivo)}</td><td class="mono">${fmtDMY(x.desde)} al ${fmtDMY(x.hasta)}</td><td class="mono">${esc(ultTxt(x))}</td><td class="mono">${x.cargado ? new Date(x.cargado).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : '—'}</td></tr>`).join('');
    el.innerHTML = `<div class="toolbar"><h2>Días cubiertos por mes</h2></div><div class="cov">${cards}</div>
      <div class="toolbar"><h2>Archivos cargados</h2><p class="muted">${fuentes.length} carga${fuentes.length === 1 ? '' : 's'}</p></div>
      <div class="tablebox"><table><thead><tr><th>Archivo</th><th>Período</th><th>Última marca del archivo</th><th>Cargado el</th></tr></thead><tbody>${filas}</tbody></table></div>
      <p class="note">El reloj exporta todas las marcas que tiene guardadas, así que cada export nuevo suele repetir días ya cargados: esos días se reemplazan con lo que trae el archivo nuevo, desde su primera hasta su última marca. El resto del historial no cambia.</p>${S.local ? '<p class="note">El historial y los nombres se guardan en este navegador, en esta computadora. En otra computadora, cargá ahí el último export: el reloj exporta todas las marcas que tiene guardadas, así que trae el historial completo.</p>' : ''}`;
  }

  /* ---------- encabezado y avisos ---------- */
  function renderHeader() {
    const ms = mesesOrden();
    const sub = $('#sub');
    if (!ms.length) sub.textContent = S.mesesLoaded ? 'Reloj de huella · sin marcas cargadas' : 'Reloj de huella · cargando historial…';
    else {
      const cubs = ms.flatMap(m => (S.meses[m].cubiertos || []).map(d => m + '-' + d)).sort();
      const nFuentes = new Set(ms.flatMap(m => (S.meses[m].fuentes || []).map(x => x.archivo + '|' + x.cargado))).size;
      const nEmp = Object.keys(S.empleados).filter(id => !oculto(id)).length;
      sub.textContent = `Reloj de huella · historial del ${fmtDMY(cubs[0])} al ${fmtDMY(cubs[cubs.length - 1])} · ${nEmp} empleados · ${nFuentes} ${nFuentes === 1 ? 'archivo cargado' : 'archivos cargados'}`;
    }
    const faltan = Object.keys(S.empleados).filter(id => !oculto(id) && !tieneNombre(id)).length;
    $('#badgeNombres').textContent = faltan ? String(faltan) : '';
    $('#badgeNombres').title = faltan ? faltan + ' empleados sin nombre completo' : '';
    $('#btnCargar').hidden = !S.canWrite;
    $('#btnExportar').hidden = !ms.length;
  }

  function renderBanners() {
    const b = [];
    if (S.local && !window.AlmacenLocal.persistente) b.push(`<div class="banner warn"><p>Este navegador no deja guardar datos (por ejemplo, en una ventana privada): lo que cargues se ve ahora pero se pierde al cerrar la página.</p></div>`);
    if (S.mode === 'memory') b.push(`<div class="banner warn"><p>No hay conexión con el almacenamiento del historial: lo que cargues se ve ahora pero no queda guardado. Abrí la página desde claude.ai con tu cuenta para guardar.</p></div>`);
    if (S.mode === 'db' && S.loadSlow && !S.mesesLoaded) b.push(`<div class="banner warn"><p>El historial todavía no responde. Puede ser la conexión; la página sigue intentando.</p></div>`);
    if (S.loadErr) b.push(`<div class="banner warn"><p>No se pudo leer el historial (${esc(S.loadErr.code || 'error')}). Recargá la página más tarde.</p></div>`);
    if (!S.canWrite) b.push(`<div class="banner"><p>Tenés acceso de solo lectura: podés ver y descargar, pero no cargar archivos ni editar nombres.</p></div>`);
    if (S.seed && !hasData() && S.canWrite && S.mesesLoaded) {
      const a = S.seed[0], z = S.seed[S.seed.length - 1];
      b.push(`<div class="banner info"><p><strong>Historial inicial listo para importar:</strong> ${S.seed.length === 1 ? 'el export del reloj' : S.seed.length + ' exports del reloj'} del ${fmtDMY(a.desde)} al ${fmtDMY(z.hasta)}.</p><button class="btn primary small" type="button" id="btnSeed">Revisar e importar</button></div>`);
    }
    $('#banners').innerHTML = b.join('');
  }

  const RENDER = { horarios: renderHorarios, acumulado: renderAcumulado, empleados: renderEmpleados, cargas: renderCargas };
  function renderTab() {
    const a = document.activeElement;
    const keep = a && a.id && a.closest && a.closest('main') ? { id: a.id, v: a.value, s: a.selectionStart, e: a.selectionEnd, text: a.type === 'text' } : null;
    RENDER[S.tab]();
    if (keep) {
      const n = document.getElementById(keep.id);
      if (n) { if (keep.text) { n.value = keep.v; } n.focus({ preventScroll: true }); if (keep.text) { try { n.setSelectionRange(keep.s, keep.e); } catch (e) { /* */ } } }
    }
  }
  function renderAll() { renderHeader(); renderBanners(); renderTab(); }

  function route() {
    const h = (location.hash || '').slice(1);
    S.tab = TABS.includes(h) ? h : 'horarios';
    TABS.forEach(t => { $('#tab-' + t).hidden = t !== S.tab; const b = $('#t-' + t); b.setAttribute('aria-selected', String(t === S.tab)); b.tabIndex = t === S.tab ? 0 : -1; });
    renderTab();
  }

  /* ---------- guardar ---------- */
  let queue = Promise.resolve();
  function enqueue(fn) { const p = queue.then(fn); queue = p.catch(() => {}); return p; }
  async function withRetry(fn) {
    try { return await fn(); } catch (e) {
      if (e && e.code === 'unavailable') { await sleep(700 + Math.random() * 800); return fn(); }
      throw e;
    }
  }
  function writeError(e) {
    const code = e && e.code;
    if (code === 'invalid_argument') { toast('No se pudo guardar: tu acceso a esta página es de solo lectura.'); S.canWrite = false; renderAll(); }
    else if (code === 'quota_exceeded') toast('El almacenamiento está lleno: ' + (e.message || ''));
    else if (code === 'resource_exhausted') toast('Demasiadas escrituras seguidas. Esperá unos segundos y probá de nuevo.');
    else toast('No se pudo guardar (' + (code || (e && e.message) || 'error') + '). Probá de nuevo.');
  }
  function writeEmpleados(changes) {
    return enqueue(() => withRetry(async () => {
      const ref = S.db.doc('config/empleados');
      if (S.empDocExists) await ref.update({ lista: changes });
      else { await ref.set({ lista: Object.assign(clone(S.empleados), changes) }); S.empDocExists = true; }
    }));
  }
  async function saveEmpleado(id, patch) {
    const next = Object.assign({}, empInfo(id), { id }, patch);
    if (S.mode !== 'db') { S.empleados[id] = next; renderAll(); return true; }
    try { await writeEmpleados({ [id]: next }); return true; } catch (e) { writeError(e); return false; }
  }

  function buildImport(list) {
    const now = new Date().toISOString();
    const sorted = list.slice().sort((a, b) => (a.impreso || '').localeCompare(b.impreso || '') || a.hasta.localeCompare(b.hasta));
    const touched = {};
    const getDoc = mes => touched[mes] || (touched[mes] = S.meses[mes] ? clone(S.meses[mes]) : { mes, dias: {}, cubiertos: [], fuentes: [] });
    for (const p of sorted) {
      const mesesP = new Set();
      for (const iso of p.dias) {
        const mes = iso.slice(0, 7), dd = iso.slice(8); const doc = getDoc(mes); mesesP.add(mes);
        doc.dias = doc.dias || {}; doc.cubiertos = doc.cubiertos || []; doc.fuentes = doc.fuentes || [];
        for (const id of Object.keys(doc.dias)) delete doc.dias[id][dd];
        if (!doc.cubiertos.includes(dd)) doc.cubiertos.push(dd);
      }
      for (const id of Object.keys(p.marcas)) for (const iso of Object.keys(p.marcas[id])) {
        const doc = getDoc(iso.slice(0, 7)); (doc.dias[id] || (doc.dias[id] = {}))[iso.slice(8)] = p.marcas[id][iso].join(' ');
      }
      for (const mes of mesesP) getDoc(mes).fuentes.push({ archivo: p.archivo, desde: p.desde, hasta: p.hasta, impreso: p.impreso || '', ultima: p.ultima || '', cargado: now });
    }
    for (const doc of Object.values(touched)) {
      doc.cubiertos.sort();
      for (const id of Object.keys(doc.dias)) if (!Object.keys(doc.dias[id]).length) delete doc.dias[id];
      doc.actualizado = now;
    }
    const emp = {};
    for (const p of sorted) for (const e of p.empleados) {
      const cur = emp[e.id] || S.empleados[e.id];
      if (!cur) emp[e.id] = { id: e.id, reloj: e.reloj, nombre: '', oculto: false };
      else if (e.reloj && cur.reloj !== e.reloj) emp[e.id] = Object.assign({}, cur, { reloj: e.reloj });
    }
    return { touched, emp };
  }

  async function applyImport(list) {
    const { touched, emp } = buildImport(list);
    if (S.mode !== 'db') {
      Object.assign(S.meses, touched); Object.assign(S.empleados, emp); S.ver++; return;
    }
    for (const mes of Object.keys(touched).sort()) {
      await enqueue(() => withRetry(() => S.db.doc('meses/' + mes).set(touched[mes])));
    }
    if (Object.keys(emp).length) await writeEmpleados(emp);
  }

  /* ---------- lectura de archivos ---------- */
  let xlsxP = null;
  function ensureXLSX() {
    if (window.XLSX) return Promise.resolve(true);
    if (!xlsxP) xlsxP = new Promise(res => {
      const sc = document.createElement('script');
      sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
      sc.onload = () => res(!!window.XLSX); sc.onerror = () => { xlsxP = null; res(false); };
      document.head.appendChild(sc);
    });
    return xlsxP;
  }
  /** Texto del archivo: UTF-8, UTF-16 (con BOM) o, si no, Windows-1252 (acentos del reloj). */
  async function leerTexto(f) {
    const b = new Uint8Array(await f.arrayBuffer());
    if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b);
    if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (e) { return new TextDecoder('windows-1252').decode(b); }
  }
  async function readFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const ok = [], err = [];
    for (const f of files) {
      try {
        if (/\.(txt|dat|csv)$/i.test(f.name)) {
          const p = R.parseTxt(await leerTexto(f)); p.archivo = f.name; ok.push(p); continue;
        }
        if (!/\.xlsx?$/i.test(f.name)) throw new Error('No es un export del reloj: tiene que ser el archivo de texto (.TXT).');
        if (!(await ensureXLSX())) throw new Error('No se pudo cargar el lector de Excel. Revisá la conexión y recargá la página.');
        const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
        const sn = R.findLogsSheet(wb);
        if (!sn) throw new Error('No tiene la hoja de marcas (“Logs”). Exportá el reporte de asistencia completo desde el software del reloj.');
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', raw: false });
        const p = R.parseLogsRows(rows); p.archivo = f.name; ok.push(p);
      } catch (e) { err.push({ archivo: f.name, msg: (e && e.message) || String(e) }); }
    }
    openReview(ok, err, false);
  }

  function openReview(ok, err, inicial) {
    S.pending = ok;
    const items = ok.map(p => {
      let n = 0, inc = 0;
      for (const id of Object.keys(p.marcas)) for (const iso of Object.keys(p.marcas[id])) { n++; const c = R.calcDia(p.marcas[id][iso], iso); if (c.estado === 'falta_ingreso' || c.estado === 'falta_salida') inc++; }
      const solapa = p.dias.filter(iso => { const d = S.meses[iso.slice(0, 7)]; return d && (d.cubiertos || []).includes(iso.slice(8)); }).length;
      const ult = p.ultima ? `<br><span class="muted small">Última marca del archivo: ${fmtDMY(p.ultima.slice(0, 10))} a las ${esc(p.ultima.slice(11))}. Si el export se bajó durante la jornada, ese día queda incompleto hasta la próxima carga.</span>` : '';
      const ign = p.ignoradas ? `<br><span class="small">${p.ignoradas} fila${p.ignoradas === 1 ? '' : 's'} sin fecha u hora válida no se tomaron en cuenta.</span>` : '';
      return `<li><strong>${esc(p.archivo)}</strong> · ${fmtDMY(p.desde)} al ${fmtDMY(p.hasta)}${p.ultima ? '' : (p.impreso ? ` · generado el ${fmtDMY(p.impreso)}` : '')}<br>
        <span class="muted small">${p.filas ? p.filas.toLocaleString('es-AR') + ' marcas · ' : ''}${p.empleados.length} empleados · ${n.toLocaleString('es-AR')} días con marca${inc ? ` · ${inc} con una sola marca` : ''} · ${solapa ? `<span class="chip info">Actualiza ${solapa} día${solapa === 1 ? '' : 's'} ya cargado${solapa === 1 ? '' : 's'}</span>` : 'Período nuevo'}</span>${ult}${ign}</li>`;
    }).join('') + err.map(e => `<li class="err"><strong>${esc(e.archivo)}</strong><br><span class="small">${esc(e.msg)}</span></li>`).join('');
    $('#reviewCard').innerHTML = `<h2 id="reviewTitle">${inicial ? 'Importar historial inicial' : 'Revisar antes de guardar'}</h2>
      <p class="muted">${ok.length ? 'Los días de cada período se guardan con lo que trae el archivo; si ya estaban cargados, se reemplazan. El resto del historial no cambia.' : 'Ningún archivo se pudo leer.'}</p>
      <ul>${items}</ul>
      <div class="row-actions"><button class="btn" type="button" id="rvCancel">${ok.length ? 'Cancelar' : 'Cerrar'}</button>${ok.length ? `<button class="btn primary" type="button" id="rvSave">Guardar ${ok.length > 1 ? ok.length + ' archivos' : 'en el historial'}</button>` : ''}</div>`;
    abrirDialogo();
    const btn = $('#rvSave') || $('#rvCancel'); btn.focus();
  }
  function abrirDialogo() { const d = $('#review'); if (!d.open) { try { d.showModal(); } catch (e) { d.setAttribute('open', ''); } } }
  function closeReview() { const d = $('#review'); if (d.open) d.close(); S.pending = null; S.copySheets = null; }

  async function confirmReview() {
    if (!S.pending || S.saving) return;
    const list = S.pending; const btn = $('#rvSave');
    S.saving = true; btn.disabled = true; btn.textContent = 'Guardando…';
    try {
      await applyImport(list);
      closeReview();
      const ultimo = list.map(p => p.hasta).sort().slice(-1)[0];
      S.fh.periodo = ultimo.slice(0, 7); S.fh.emp = ''; S.fh.lim = PASO;
      if (location.hash !== '#horarios' && S.tab !== 'horarios') location.hash = 'horarios';
      renderAll();
      toast(list.length > 1 ? `Se guardaron ${list.length} archivos en el historial.` : 'Export guardado en el historial.');
    } catch (e) { writeError(e); btn.disabled = false; btn.textContent = 'Reintentar'; }
    finally { S.saving = false; }
  }

  /* ---------- descargas ---------- */
  const ARTIFACT_URL = 'https://claude.ai/artifact/Mf3Kc2MrKFQGEqvF6x9HDa';

  /** Texto de una celda tal como se ve en Excel (para copiar y pegar). */
  const numES = n => String(Math.round(n * 100) / 100).replace('.', ',');
  function cellTxt(v) {
    if (v == null) return '';
    if (typeof v !== 'object') return typeof v === 'number' ? numES(v) : String(v);
    const n = v.v;
    const isoDe = x => new Date(Date.UTC(1899, 11, 30) + Math.round(x * 864e5)).toISOString().slice(0, 10);
    switch (v.z) {
      case 'dd/mm/yyyy': return fmtDMY(isoDe(n));
      case 'mmm yyyy': return mesLabel(isoDe(n).slice(0, 7));
      case 'hh:mm': return R.fmtClock(Math.round(n * 1440));
      case '[h]:mm': return R.fmtHM(Math.round(n * 1440));
      default: return typeof n === 'number' ? numES(n) : String(n == null ? '' : n);
    }
  }
  async function copiarHoja(aoa) {
    const rows = aoa.map(r => r.map(cellTxt));
    const tsv = rows.map(r => r.map(v => v.replace(/[\t\r\n]/g, ' ')).join('\t')).join('\n');
    const html = '<table>' + rows.map((r, i) => '<tr>' + r.map(v => (i ? '<td>' : '<th>') + esc(v) + (i ? '</td>' : '</th>')).join('') + '</tr>').join('') + '</table>';
    try {
      if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([tsv], { type: 'text/plain' }) })]);
        return true;
      }
    } catch (e) { /* se intenta como texto */ }
    try { await navigator.clipboard.writeText(tsv); return true; } catch (e) { return false; }
  }

  /** Cuando esta vista no deja bajar archivos: abrir en el navegador o copiar cada hoja. */
  function abrirSinDescarga(sheets) {
    S.copySheets = sheets;
    const externo = S.canWrite === false;
    const optNav = `<li><strong>Abrir la página en el navegador y descargar ahí el .xlsx</strong><br><span class="muted small">Sirve si la estás viendo dentro de la app de escritorio de Claude. Se abre en Chrome, Edge o el navegador que uses, con tu cuenta.</span>
          <div class="row-actions" style="justify-content:flex-start;margin-top:8px"><a class="btn small" href="${ARTIFACT_URL}" target="_blank" rel="noopener">Abrir en el navegador</a></div></li>`;
    const optCopiar = `<li><strong>Copiar y pegar en Excel</strong><br><span class="muted small">Copia la hoja con sus columnas; en Excel hacé clic en la celda A1 y pegá (Ctrl+V). Repetí con cada hoja que necesites.</span>
          <div class="row-actions" style="justify-content:flex-start;margin-top:8px">${sheets.map((h, i) => `<button class="btn ${i ? '' : 'primary '}small" type="button" data-copiar="${i}">Copiar ${esc(h.name)}</button>`).join('')}</div>
          <p class="small" id="copyStatus" role="status" style="margin:6px 0 0"></p></li>`;
    $('#reviewCard').innerHTML = `<h2 id="reviewTitle">Esta vista no permite bajar archivos</h2>
      <p class="muted">${externo
        ? 'Con la cuenta con la que abriste la página (de solo lectura o de fuera de la organización) no se pueden bajar archivos. Podés copiar cada hoja y pegarla en Excel.'
        : 'Pasa cuando la página se abre dentro de la app de escritorio de Claude o con una cuenta que no tiene permiso para descargar.'}</p>
      <ul>${optCopiar}${externo || !ARTIFACT_URL ? '' : optNav}</ul>
      <div class="row-actions"><button class="btn" type="button" id="rvCancel">Cerrar</button></div>`;
    abrirDialogo();
    $('#rvCancel').focus();
  }

  async function descargar(filename, sheets) {
    if (!S.downloads && S.claude) { try { S.downloads = await S.claude.use('downloads'); } catch (e) { S.downloads = null; } }
    if (!S.downloads) { abrirSinDescarga(sheets); return; }
    if (!(await ensureXLSX())) { toast('No se pudo cargar el generador de Excel. Recargá la página.'); return; }
    const wb = XLSX.utils.book_new();
    sheets.forEach(s => { const ws = XLSX.utils.aoa_to_sheet(s.aoa); if (s.cols) ws['!cols'] = s.cols.map(w => ({ wch: w })); if (ws['!ref']) ws['!autofilter'] = { ref: ws['!ref'] }; XLSX.utils.book_append_sheet(wb, ws, s.name); });
    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    try { await S.downloads.save({ filename, data: new Uint8Array(buf) }); }
    catch (e) {
      const c = e && e.code;
      if (c === 'declined') return;
      if (c === 'rate_limited') toast('Ya hay una descarga esperando confirmación.');
      else if (c === 'unavailable' || c === 'not_granted' || c === 'capability_disabled' || c === 'capability_removed') { S.downloads = null; abrirSinDescarga(sheets); }
      else toast('No se pudo descargar (' + (c || 'error') + ').');
    }
  }

  /* ---------- modo oscuro ---------- */
  const MODO_KEY = 'asistencia-dsa-modo';
  const ICON_LUNA = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z"/></svg>';
  const ICON_SOL = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3 3l1.1 1.1M11.9 11.9 13 13M3 13l1.1-1.1M11.9 4.1 13 3"/></svg>';
  function temaActual() {
    const root = document.documentElement;
    if (root.dataset.modo) return root.dataset.modo;
    const t = root.getAttribute('data-theme');
    if (t === 'dark') return 'oscuro';
    if (t === 'light') return 'claro';
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro';
  }
  function pintarBtnTema() {
    const b = $('#btnTema'); if (!b) return;
    const osc = temaActual() === 'oscuro';
    b.innerHTML = (osc ? ICON_SOL : ICON_LUNA) + '<span>' + (osc ? 'Modo claro' : 'Modo oscuro') + '</span>';
    b.setAttribute('aria-pressed', String(osc));
    b.title = osc ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro';
  }
  function aplicarModo(m) { if (m) document.documentElement.dataset.modo = m; else delete document.documentElement.dataset.modo; pintarBtnTema(); }
  try { const m = localStorage.getItem(MODO_KEY); if (m === 'oscuro' || m === 'claro') document.documentElement.dataset.modo = m; } catch (e) { /* */ }

  /* ---------- eventos ---------- */
  function bindUI() {
    window.addEventListener('hashchange', route);
    document.querySelectorAll('nav.tabs [data-tab]').forEach(b => b.addEventListener('click', () => { location.hash = b.dataset.tab; if (S.tab !== b.dataset.tab) route(); }));
    $('nav.tabs').addEventListener('keydown', e => {
      const i = TABS.indexOf(S.tab); let j = null;
      if (e.key === 'ArrowRight') j = (i + 1) % TABS.length;
      else if (e.key === 'ArrowLeft') j = (i - 1 + TABS.length) % TABS.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = TABS.length - 1;
      if (j == null) return;
      e.preventDefault(); location.hash = TABS[j]; S.tab = TABS[j]; route(); $('#t-' + TABS[j]).focus();
    });
    $('#btnCargar').addEventListener('click', () => $('#fileInput').click());
    $('#btnExportar').addEventListener('click', exportTodo);
    $('#btnTema').addEventListener('click', () => {
      const next = temaActual() === 'oscuro' ? 'claro' : 'oscuro';
      aplicarModo(next);
      try { localStorage.setItem(MODO_KEY, next); } catch (e) { /* sin almacenamiento local */ }
    });
    try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', pintarBtnTema); } catch (e) { /* */ }
    new MutationObserver(pintarBtnTema).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    $('#fileInput').addEventListener('change', e => { readFiles(e.target.files); e.target.value = ''; });
    $('#review').addEventListener('click', e => {
      if ((e.target.id === 'review' || e.target.id === 'rvCancel') && !S.saving) closeReview();
      if (e.target.id === 'rvSave') confirmReview();
      const cp = e.target.closest && e.target.closest('[data-copiar]');
      if (cp && S.copySheets) {
        const h = S.copySheets[+cp.dataset.copiar];
        copiarHoja(h.aoa).then(ok => { const st = $('#copyStatus'); if (st) st.textContent = ok ? `Listo: copié “${h.name}” (${h.aoa.length - 1} filas). Pegala en Excel con Ctrl+V.` : 'No se pudo copiar. Probá con “Abrir en el navegador”.'; });
      }
    });
    $('#banners').addEventListener('click', e => { if (e.target.id === 'btnSeed' && S.seed) openReview(S.seed.map(p => Object.assign({}, p)), [], true); });
    $('#review').addEventListener('cancel', e => { e.preventDefault(); if (!S.saving) closeReview(); });

    // arrastrar y soltar
    let depth = 0;
    const isFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragenter', e => { if (!isFiles(e) || !S.canWrite) return; e.preventDefault(); depth++; $('#drop').hidden = false; });
    window.addEventListener('dragover', e => { if (isFiles(e)) e.preventDefault(); });
    window.addEventListener('dragleave', e => { if (!isFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) $('#drop').hidden = true; });
    window.addEventListener('drop', e => { if (!isFiles(e)) return; e.preventDefault(); depth = 0; $('#drop').hidden = true; if (S.canWrite) readFiles(e.dataTransfer.files); });

    const main = $('main');
    main.addEventListener('change', async e => {
      const t = e.target;
      if (t.dataset.f) {
        const f = S[t.dataset.f]; const k = t.dataset.k; f.lim = PASO;
        f[k] = t.type === 'checkbox' ? t.checked : t.value;
        if (k === 'periodo' && t.value === 'rango' && !f.desde) {
          const ms = mesesOrden(); const last = ms[ms.length - 1];
          f.desde = last + '-01'; f.hasta = last + '-' + R.pad2(daysInMonth(last));
        }
        renderTab(); return;
      }
      if (t.dataset.emp) {
        const id = t.dataset.emp; const v = t.value.trim();
        if (v === String(empInfo(id).nombre || '')) return;
        const ok = await saveEmpleado(id, { nombre: v });
        const m = document.getElementById('ok-' + id); if (ok && m) { m.textContent = 'Guardado'; setTimeout(() => { if (m) m.textContent = ''; }, 2000); }
        return;
      }
      if (t.dataset.ocultar) { await saveEmpleado(t.dataset.ocultar, { oculto: t.checked }); }
    });
    main.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.dataset && e.target.dataset.emp) e.target.blur();
      if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset && e.target.dataset.sort) { e.preventDefault(); e.target.click(); }
    });
    main.addEventListener('click', e => {
      const t = e.target.closest('button, th');
      if (!t) return;
      if (t.dataset.agrupar) { S.fh.agrupar = t.dataset.agrupar; S.fh.lim = PASO; renderTab(); }
      else if (t.dataset.mas) {
        const total = horariosRows().rows.length;
        S.fh.lim = t.dataset.mas === 'all' ? total : (S.fh.lim || PASO) + PASO;
        renderTab();
      }
      else if (t.dataset.sort) {
        const k = t.dataset.sort;
        if (S.fa.sort === k) S.fa.dir = -S.fa.dir; else { S.fa.sort = k; S.fa.dir = k === 'nombre' ? 1 : -1; }
        renderTab();
      }
      else if (t.dataset.ver) {
        S.fh.emp = t.dataset.ver; S.fh.lim = PASO; S.fh.periodo = S.fa.periodo; S.fh.desde = S.fa.desde; S.fh.hasta = S.fa.hasta; S.fh.agrupar = 'empleado';
        location.hash = 'horarios';
      }
      else if (t.id === 'btnXlsH') exportHorarios();
      else if (t.id === 'btnXlsA') exportAcumulado();
    });
  }

  /* ---------- conexión ---------- */
  /** Historial inicial que viene con la página: se ofrece importarlo solo si la base está vacía. */
  async function loadSeed() {
    if (S.seedChecked) return; S.seedChecked = true;
    if (hasData() || S.local) return;
    try { const r = await fetch('historial-inicial.json'); if (r.ok) { const j = await r.json(); if (Array.isArray(j) && j.length) { S.seed = j; renderBanners(); } } } catch (e) { /* sin historial inicial */ }
  }

  function subscribe() {
    S.db.collection('meses').onSnapshot(snap => {
      const m = {}; snap.docs.forEach(d => { if (d.exists) m[d.id] = d.data(); });
      S.meses = m; S.ver++;
      if (!snap.metadata.fromCache || snap.size) { S.mesesLoaded = true; }
      if (!snap.metadata.fromCache) { S.loadSlow = false; clearTimeout(S.loadTimer); loadSeed(); }
      renderAll();
    }, err => { S.mesesLoaded = true; S.loadErr = err; clearTimeout(S.loadTimer); renderAll(); });
    S.db.doc('config/empleados').onSnapshot(snap => {
      S.empDocExists = snap.exists;
      S.empleados = snap.exists ? clone((snap.data() || {}).lista || {}) : {};
      S.empLoaded = true; renderAll();
    }, () => { S.empLoaded = true; renderAll(); });
  }

  async function waitClaude() {
    for (let i = 0; i < 100; i++) { if (window.claude && typeof window.claude.use === 'function') return window.claude; await sleep(100); }
    return null;
  }

  /** Abierta fuera de claude.ai (GitHub Pages, archivo local): no hay window.claude ni va a llegar. */
  function fueraDeClaude() {
    if (window.claude || !window.AlmacenLocal) return false;
    let arriba = true; try { arriba = window.top === window; } catch (e) { arriba = false; }
    return arriba || /\.github\.io$/i.test(location.hostname);
  }

  async function init() {
    bindUI(); pintarBtnTema(); route(); renderAll();
    if (fueraDeClaude()) {
      S.local = true; S.db = window.AlmacenLocal.db; S.downloads = window.AlmacenLocal.downloads; S.mode = 'db';
      subscribe(); renderAll(); return;
    }
    S.loadTimer = setTimeout(() => { if (!S.mesesLoaded) { S.loadSlow = true; renderAll(); } }, 10000);
    const claude = await waitClaude();
    S.claude = claude;
    let db = null;
    if (claude) { try { db = await claude.use('db'); } catch (e) { db = null; } }
    if (!db) {
      S.mode = 'memory'; S.mesesLoaded = true; S.empLoaded = true; clearTimeout(S.loadTimer);
      renderAll(); loadSeed();
    } else { S.db = db; S.mode = 'db'; subscribe(); }
    if (claude) {
      try { const u = await claude.use('user'); if (u && typeof u.can === 'function') { const c = await u.can('data.write'); if (c === false) S.canWrite = false; } } catch (e) { /* sin datos del usuario */ }
      try { S.downloads = await claude.use('downloads'); } catch (e) { S.downloads = null; }
    }
    renderAll();
  }

  init();
})();
