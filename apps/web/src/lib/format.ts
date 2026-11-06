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
export function maskCPF(value: string) {
  const digits = value.replace(/\D/g, "");
  return digits.length === 11 ? `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**` : "***.***.***-**";
}
export function maskPhone(value: string) {
  const digits = value.replace(/\D/g, "").slice(0, 11);
  return digits.replace(/^(\d{2})(\d)/, "($1) $2").replace(/(\d{4,5})(\d{4})$/, "$1-$2");
}
