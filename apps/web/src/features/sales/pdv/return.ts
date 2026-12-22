import { UuidSchema } from "@sl/contracts";
import { readUsed, USED, withUsed } from "./doses";

/**
 * (ADR-0063) A volta do cadastro de caixa ao ponto em que a pessoa estava. O endereço leva só um nome desta lista e,
 * quando há, o id da venda e os das doses já escolhidas: nunca um link, para ninguém ser levado a outro lugar.
 */
const places = {
  balcao: { href: () => "/vendas", label: "Voltar ao balcão" },
  caixa: { href: () => "/caixa", label: "Voltar ao meu caixa" },
  nova: { href: (id?: string) => (id ? `/vendas/${id}/editar` : "/vendas/nova"), label: "Voltar à venda" },
  atendimento: {
    href: (id?: string) => (id ? `/vendas/${id}?acao=receber` : "/vendas"),
    label: "Voltar ao atendimento",
  },
  "outra-unidade": { href: () => "/vendas/outra-unidade", label: "Voltar ao recebimento" },
  precos: { href: () => "/vendas/precos", label: "Voltar aos preços" },
  gestao: { href: () => "/financeiro/caixas", label: "Voltar à gestão de caixas" },
} as const;
type Place = keyof typeof places;
const id = (value: unknown) => UuidSchema.safeParse(value).data;

export function returnTarget(
  place: unknown,
  sale: unknown,
  used?: unknown,
): { href: string; label: string } | undefined {
  if (typeof place !== "string" || !Object.hasOwn(places, place)) return;
  const found = places[place as Place];
  const doses = place === "nova" || place === "atendimento" ? readUsed(typeof used === "string" ? used : null) : [];
  return { href: withUsed(found.href(id(sale)), doses), label: found.label };
}

/** O cadastro de caixa, com a volta para a tela atual. */
export function registerSetupHref(path: string, search = "") {
  const params = new URLSearchParams(search);
  const [, area, first, second] = path.split("/");
  let place: Place = "balcao";
  let sale: string | undefined;
  if (path === "/caixa") place = "caixa";
  else if (area === "financeiro") place = "gestao";
  else if (path === "/vendas/outra-unidade") place = "outra-unidade";
  else if (path === "/vendas/precos") place = "precos";
  else if (path === "/vendas/nova") {
    place = "nova";
    sale = id(params.get("rascunho"));
  } else if (area === "vendas" && id(first)) {
    place = second === "editar" ? "nova" : "atendimento";
    sale = first;
  }
  const query = new URLSearchParams({ voltar: place });
  if (sale) query.set("venda", sale);
  const doses = place === "nova" || place === "atendimento" ? readUsed(params.get(USED)) : [];
  return withUsed(`/financeiro/contas?${query}`, doses);
}
