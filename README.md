# Control de Asistencia · Delorenzi

Página para leer los exports del reloj de huella de Delorenzi y ver, por empleado y por día, el ingreso, la salida y las horas trabajadas, con el acumulado histórico por mes.

Se usa desde GitHub Pages: https://federicowag.github.io/RELOJDELORENZI/

## Cómo se usa

1. Bajá el export del reloj (el archivo de texto, por ejemplo `Base_Reloj_DSA_2026.TXT`).
2. En la página, tocá **Cargar export del reloj** o arrastrá el archivo.
3. Revisá el resumen y tocá **Guardar en el historial**.
4. En la pestaña **Empleados**, completá el nombre y apellido de cada legajo (el reloj solo guarda nombres cortos).

## Dónde se guardan los datos

El historial y los nombres se guardan en el navegador de quien usa la página (localStorage), en esa computadora. Nada se sube a este repositorio ni a ningún servidor.

En otra computadora o navegador, hay que cargar ahí el último export. El reloj exporta todas las marcas que tiene guardadas, así que ese archivo trae el historial completo.

No subas exports del reloj ni planillas con datos de empleados a este repositorio: es público.

## Cómo calcula

- Ingreso = primera marca del día; salida = última marca; horas = salida − ingreso, sin descontar pausas.
- Las marcas con menos de 10 minutos de diferencia cuentan como una sola.
- Un día con una sola marca queda como "falta salida" (antes de las 12:00) o "falta ingreso" (después) y no suma horas.
- Si el export se bajó durante la jornada, ese último día figura como "en curso al exportar" hasta la próxima carga.
- Avisos: lunes a viernes, más de 8 h; sábado, más de 4 h; cualquier día, más de 12 h.

## Archivos

- `index.html`: estructura y estilos.
- `core.js`: lectura del export y cálculo de cada día.
- `app.js`: pantallas, filtros, historial y exportación a Excel.
- `local-store.js`: guardado en el navegador cuando la página se abre fuera de claude.ai.
