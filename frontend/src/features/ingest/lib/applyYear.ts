import type { IngestPreview } from "../api/ingest";

export type ApplyYearResult =
  | { ok: true; preview: IngestPreview; rangeStart: string; rangeEnd: string }
  | { ok: false; error: string };

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Cambia SOLO el año de las fechas de ventas de la vista previa (día y mes no se tocan).
 * Se rechaza si el año no es razonable, si alguna fecha deja de existir (29-feb) o si quedaría en el futuro.
 */
export function applyYear(preview: IngestPreview, year: number, today: Date = new Date()): ApplyYearResult {
  const thisYear = today.getFullYear();
  if (!Number.isInteger(year) || year < 2000 || year > thisYear) {
    return { ok: false, error: `No cambié las fechas: el año ${year} no es válido (entre 2000 y ${thisYear}).` };
  }
  if (preview.records.length === 0) {
    return { ok: false, error: "No cambié las fechas: la vista previa no tiene registros de ventas con fecha." };
  }
  const todayStr = `${thisYear}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const records = [];
  for (const r of preview.records) {
    const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(r.date);
    if (!m) return { ok: false, error: `No cambié las fechas: no pude leer la fecha "${r.date}".` };
    const date = `${year}-${m[1]}-${m[2]}`;
    const check = new Date(`${date}T12:00:00`);
    if (check.getMonth() + 1 !== Number(m[1]) || check.getDate() !== Number(m[2])) {
      return { ok: false, error: `No cambié las fechas: el ${m[2]}/${m[1]} no existe en ${year}.` };
    }
    if (date > todayStr) {
      return { ok: false, error: `No cambié las fechas: con el año ${year} el ${m[2]}/${m[1]} quedaría en el futuro.` };
    }
    records.push({ ...r, date });
  }
  const dates = records.map((r) => r.date).sort();
  const rangeStart = dates[0];
  const rangeEnd = dates[dates.length - 1];
  return {
    ok: true,
    rangeStart,
    rangeEnd,
    preview: { ...preview, records, date_range_start: rangeStart, date_range_end: rangeEnd },
  };
}
