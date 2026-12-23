/** Datas do documento oficial no fuso da unidade (Maceió é UTC−3 o ano todo; as outras unidades seguem o próprio). */
const parts = (date: Date, timezone: string): Record<string, string> =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'longOffset',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );

/** `AAAA-MM-DD` do dia local. */
export function localDate(date: Date, timezone: string): string {
  const p = parts(date, timezone);
  return `${p.year!}-${p.month!}-${p.day!}`;
}

/** `AAAA-MM-DDTHH:mm:ss-03:00`: o instante exato, com a diferença do fuso da unidade. */
export function localIso(date: Date, timezone: string): string {
  const p = parts(date, timezone);
  const offset = /([+-]\d{2}:\d{2})/.exec(p.timeZoneName ?? '')?.[1] ?? '+00:00';
  return `${p.year!}-${p.month!}-${p.day!}T${p.hour!}:${p.minute!}:${p.second!}${offset}`;
}
