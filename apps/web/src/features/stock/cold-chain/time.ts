export function localMeasurement(iso: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
  return parts.replace(" ", "T");
}
export function measurementIso(local: string, timeZone: string) {
  const base = Date.parse(`${local}:00Z`);
  if (!Number.isFinite(base)) return "";
  let utc = base;
  for (let i = 0; i < 3; i++) {
    const shown = Date.parse(`${localMeasurement(new Date(utc).toISOString(), timeZone)}:00Z`);
    utc += base - shown;
  }
  return new Date(utc).toISOString();
}
