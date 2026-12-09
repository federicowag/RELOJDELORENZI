/*
 * Almacenamiento local para cuando la página se abre fuera de claude.ai (por ejemplo, en GitHub Pages).
 * Imita la parte de la base de datos que usa app.js — doc(path).get/set/update/onSnapshot y
 * collection(path).onSnapshot — y guarda cada documento en el localStorage de este navegador.
 * También ofrece downloads.save() para bajar el Excel como un archivo común.
 */
(function () {
  'use strict';
  const PREFIJO = 'asistencia-dsa:';
  let ls = null;
  try {
    ls = window.localStorage;
    ls.setItem(PREFIJO + '__prueba', '1');
    ls.removeItem(PREFIJO + '__prueba');
  } catch (e) { ls = null; }

  const mem = {};
  const subs = new Set();
  const copia = v => JSON.parse(JSON.stringify(v));

  function leer(path) {
    try {
      const v = ls ? ls.getItem(PREFIJO + path) : mem[path];
      return v == null ? undefined : JSON.parse(v);
    } catch (e) { return undefined; }
  }
  function escribir(path, val) {
    const s = JSON.stringify(val);
    if (!ls) { mem[path] = s; return; }
    try { ls.setItem(PREFIJO + path, s); }
    catch (e) {
      const err = new Error('el navegador no tiene más espacio para guardar el historial');
      err.code = 'quota_exceeded';
      throw err;
    }
  }
  function claves() {
    if (!ls) return Object.keys(mem);
    const out = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && k.startsWith(PREFIJO)) out.push(k.slice(PREFIJO.length));
    }
    return out;
  }
  function snapDoc(path) {
    const v = leer(path);
    return { id: path.split('/').pop(), exists: v !== undefined, data: () => (v === undefined ? undefined : copia(v)), metadata: { fromCache: false } };
  }
  function mezclar(dst, src) {
    for (const k of Object.keys(src)) {
      const v = src[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && dst[k] && typeof dst[k] === 'object' && !Array.isArray(dst[k])) mezclar(dst[k], v);
      else dst[k] = copia(v);
    }
    return dst;
  }
  function avisar() { subs.forEach(f => { try { f(); } catch (e) { /* un oyente con error no corta a los demás */ } }); }

  const db = {
    doc(path) {
      return {
        async get() { return snapDoc(path); },
        async set(v) { escribir(path, v); setTimeout(avisar, 0); },
        async update(v) {
          const cur = leer(path);
          if (cur === undefined) { const e = new Error('el documento no existe'); e.code = 'not_found'; throw e; }
          escribir(path, mezclar(cur, v)); setTimeout(avisar, 0);
        },
        onSnapshot(cb) { const f = () => cb(snapDoc(path)); subs.add(f); setTimeout(f, 0); return () => subs.delete(f); },
      };
    },
    collection(path) {
      return {
        onSnapshot(cb) {
          const n = path.split('/').length + 1;
          const f = () => {
            const docs = claves().filter(k => k.startsWith(path + '/') && k.split('/').length === n).sort().map(snapDoc);
            cb({ docs, size: docs.length, metadata: { fromCache: false } });
          };
          subs.add(f); setTimeout(f, 0);
          return () => subs.delete(f);
        },
      };
    },
  };

  // Otra pestaña de este navegador guardó algo: se vuelve a leer.
  window.addEventListener('storage', e => { if (!e.key || e.key.startsWith(PREFIJO)) avisar(); });

  const downloads = {
    async save({ filename, data }) {
      const blob = new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.hidden = true;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      return true;
    },
  };

  window.AlmacenLocal = { db, downloads, persistente: !!ls };
})();
