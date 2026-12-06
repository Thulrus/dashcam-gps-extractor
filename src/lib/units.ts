export type UnitSystem = 'metric' | 'imperial';

/** Imperial for the US, Liberia and Myanmar (and the UK for road speeds). */
export function defaultUnits(): UnitSystem {
  const lang = typeof navigator !== 'undefined' ? navigator.language : 'en-US';
  return /-(US|LR|MM|GB)$/i.test(lang) ? 'imperial' : 'metric';
}

export const speedUnit = (u: UnitSystem) => (u === 'metric' ? 'km/h' : 'mph');
export const distUnit = (u: UnitSystem) => (u === 'metric' ? 'km' : 'mi');
export const altUnit = (u: UnitSystem) => (u === 'metric' ? 'm' : 'ft');

export const convSpeed = (kmh: number, u: UnitSystem) => (u === 'metric' ? kmh : kmh / 1.609344);
export const convDist = (m: number, u: UnitSystem) => (u === 'metric' ? m / 1000 : m / 1609.344);
export const convAlt = (m: number, u: UnitSystem) => (u === 'metric' ? m : m * 3.28084);

export function fmtSpeed(kmh: number | undefined, u: UnitSystem): string {
  return kmh === undefined ? '–' : `${Math.round(convSpeed(kmh, u))} ${speedUnit(u)}`;
}
export function fmtDist(m: number, u: UnitSystem): string {
  const v = convDist(m, u);
  return `${v < 10 ? v.toFixed(2) : v.toFixed(1)} ${distUnit(u)}`;
}
export function fmtAlt(m: number | undefined, u: UnitSystem): string {
  return m === undefined ? '–' : `${Math.round(convAlt(m, u)).toLocaleString()} ${altUnit(u)}`;
}
export function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h} h ${String(m).padStart(2, '0')} min`;
  if (m) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${s} s`;
}
export const fmtTime = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
export const fmtDate = (t: number) =>
  new Date(t).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
export const fmtCoord = (lat: number, lon: number) => `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
