import { UuidSchema } from "@sl/contracts";
import { sendsHref } from "@/features/official-records/return";

/**
 * (ADR-0065) De onde a pessoa veio e para onde volta depois de salvar a ficha. O endereço leva só um nome desta lista
 * e os ids da venda e do item: nunca um link pronto, para ninguém ser levado a outro lugar.
 */
const places = {
  orcamento: {
    href: (sale?: string) => (sale ? `/vendas/${sale}/editar` : "/vendas/nova"),
    save: "Salvar e voltar ao orçamento",
    back: "Voltar ao orçamento",
  },
  venda: {
    href: (sale?: string) => (sale ? `/vendas/${sale}` : "/vendas"),
    save: "Salvar e voltar à venda",
    back: "Voltar à venda",
  },
  termo: {
    href: (sale?: string, item?: string) => (sale && item ? `/vendas/${sale}/pacote/${item}` : "/pacotes"),
    save: "Salvar e voltar ao termo",
    back: "Voltar ao termo",
  },
  // (ADR-0066) A dose que esperava o documento: a lista volta como estava, e o envio continua sozinho.
  envio: {
    href: () => sendsHref(),
    save: "Salvar e voltar ao envio",
    back: "Voltar ao Envio ao DATASUS",
  },
} as const;
export type ReturnPlace = keyof typeof places;
export type ReturnTarget = {
  place: ReturnPlace;
  sale?: string;
  item?: string;
  href: string;
  save: string;
  back: string;
};
/** O que a tela de origem pede para abrir na ficha. */
export const FOCUS_FIELDS = ["cpf", "nascimento", "contato", "responsavel", "vinculos"] as const;
export type FocusField = (typeof FOCUS_FIELDS)[number];
export type RecordParams = { voltar?: unknown; venda?: unknown; item?: unknown; abrir?: unknown };
const id = (value: unknown) => UuidSchema.safeParse(value).data;

export function returnTarget({ voltar, venda, item }: RecordParams): ReturnTarget | undefined {
  if (typeof voltar !== "string" || !Object.hasOwn(places, voltar)) return;
  const place = voltar as ReturnPlace;
  const sale = id(venda);
  const saleItem = id(item);
  const { href, save, back } = places[place];
  return { place, sale, item: saleItem, href: href(sale, saleItem), save, back };
}
/** Depois de salvar. Um paciente cadastrado a partir do orçamento já volta escolhido para os novos itens. */
export const arrivalHref = (target: ReturnTarget, created?: { id: string; isPatient: boolean }) =>
  target.place === "orcamento" && created?.isPatient ? `${target.href}?${ARRIVAL}=${created.id}` : target.href;
/** O paciente que chega da ficha, no endereço do orçamento: só o identificador. */
const ARRIVAL = "paciente";
export const arrivingPatient = (params: { get: (name: string) => string | null }) => id(params.get(ARRIVAL));
export function focusField({ abrir }: RecordParams): FocusField | undefined {
  return FOCUS_FIELDS.find((field) => field === abrir);
}
/** O endereço da ficha (nova ou de uma pessoa), com a volta para o ponto de origem. */
export function recordHref(
  personId: string | null,
  from?: { place: ReturnPlace; sale?: string; item?: string },
  focus?: FocusField,
) {
  const query = new URLSearchParams();
  if (from) {
    query.set("voltar", from.place);
    if (from.sale) query.set("venda", from.sale);
    if (from.item) query.set("item", from.item);
  }
  if (focus) query.set("abrir", focus);
  const search = query.toString();
  return (personId ? `/pacientes/${personId}/editar` : "/pacientes/novo") + (search && `?${search}`);
}
