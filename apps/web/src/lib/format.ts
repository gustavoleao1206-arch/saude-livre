const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const number = new Intl.NumberFormat("pt-BR");
const date = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" });
export const formatBRL = (value: number) => currency.format(value);
export const formatNumber = (value: number) => number.format(value);
/** Datas de calendário são interpretadas em UTC, sem deslocamento de dia. */
export function formatDate(value: string | Date) {
  const parsed = typeof value === "string" ? new Date(value.length === 10 ? `${value}T12:00:00Z` : value) : value;
  return Number.isNaN(parsed.getTime()) ? "—" : date.format(parsed);
}
/**
 * Data e hora num fuso explícito (ex.: o da unidade ativa). Com o fuso fixo, o servidor e o
 * navegador formatam igual (sem divergência na hidratação).
 */
export function formatDateTimeIn(value: string | Date, timeZone: string) {
  const parsed = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone }).format(parsed);
}
/** Contagem regressiva legível ("13 min 08 s", "45 s"), para bloqueios temporários. */
export function formatCountdown(totalSeconds: number) {
  const seconds = Math.max(0, Math.ceil(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes ? `${minutes} min ${String(rest).padStart(2, "0")} s` : `${rest} s`;
}
/** Iniciais para o avatar: primeira letra do primeiro e do último nome ("Luis Thiago Leão Amorim" → "LA"). */
export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = [...words[0]!][0]!;
  const last = words.length > 1 ? [...words[words.length - 1]!][0]! : ([...words[0]!][1] ?? "");
  return (first + last).toLocaleUpperCase("pt-BR");
}
export function maskCPF(value: string) {
  const digits = value.replace(/\D/g, "");
  return digits.length === 11 ? `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**` : "***.***.***-**";
}
export function maskPhone(value: string) {
  const digits = value.replace(/\D/g, "").slice(0, 11);
  return digits.replace(/^(\d{2})(\d)/, "($1) $2").replace(/(\d{4,5})(\d{4})$/, "$1-$2");
}
