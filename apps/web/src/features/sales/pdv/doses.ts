import { UuidSchema, type DoseEntitlement, type SaleContext } from "@sl/contracts";

/**
 * (ADR-0063, 2.5) As doses já pagas escolhidas para este atendimento vão no endereço (`?usar=`), só pelo id opaco de
 * cada direito: atualizar a página, voltar ou confirmar a venda não perde a escolha, e nada é gravado por escolher.
 */
export const USED = "usar";
export const MAX_USED = 10;
export function readUsed(value: string | null | undefined): string[] {
  const ids = (value ?? "").split(",").filter((id) => UuidSchema.safeParse(id).success);
  return [...new Set(ids)].slice(0, MAX_USED);
}
/** O endereço com as doses escolhidas, mantendo os outros parâmetros. */
export function withUsed(href: string, ids: readonly string[]) {
  const [path, query = ""] = href.split("?");
  const params = new URLSearchParams(query);
  params.delete(USED);
  const rest = params.toString();
  // Vírgulas legíveis: são só UUIDs separados.
  const used = ids.length ? `${USED}=${ids.join(",")}` : "";
  const next = [rest, used].filter(Boolean).join("&");
  return next ? `${path}?${next}` : path!;
}

const open = ["pending", "scheduled", "reserved"];
type Right = SaleContext["entitlements"][number];
/**
 * Pode ser usada agora sem nova cobrança: só o que a API diz que está pago. `false` é venda com saldo; `null` é venda de
 * outra unidade, com o pagamento a conferir lá. Nenhum dos dois vira "já paga" na tela.
 */
export const usable = (e: Right) => open.includes(e.status) && !e.package?.expired && e.paid === true;
export const isOpen = (e: Pick<DoseEntitlement, "status">) => open.includes(e.status);
