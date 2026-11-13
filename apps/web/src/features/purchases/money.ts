import { z } from "zod";
import { centsToMoney, lineTotalCents, MONEY_PATTERN, UNIT_PRICE_PATTERN } from "@sl/contracts";
/** Entrada brasileira: ponto só como agrupador de milhar, vírgula decimal. */
export function parseBrazilianMoney(value: string, places: 2 | 4 = 2): string {
  const raw = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/.test(raw)) throw new Error("Informe um valor em reais, como 1.234,50");
  const decimal = raw.replace(/\./g, "").replace(",", ".");
  if (!(places === 2 ? MONEY_PATTERN : UNIT_PRICE_PATTERN).test(decimal))
    throw new Error(`Use até ${places} casas decimais e um valor dentro do limite`);
  const [whole, fraction = ""] = decimal.split(".");
  return `${BigInt(whole!).toString()}.${fraction.padEnd(places, "0")}`;
}
export const moneyInput = (value: string) => value.replace(".", ",");
/** Arredondamento em inteiros, sem converter reais/centavos para Number. */
export function formatMoney(value: string, places: 2 | 4 = 2) {
  const normalized = places === 2 ? centsToMoney(lineTotalCents(1, value)) : value;
  const [whole, fraction = ""] = normalized.split(".");
  return `R$ ${new Intl.NumberFormat("pt-BR").format(BigInt(whole!))},${fraction.padEnd(places, "0").slice(0, places)}`;
}
export const brazilianMoneySchema = (places: 2 | 4 = 2) =>
  z.string().transform((value, ctx) => {
    try {
      return parseBrazilianMoney(value, places);
    } catch (error) {
      ctx.addIssue({ code: "custom", message: (error as Error).message });
      return z.NEVER;
    }
  });
