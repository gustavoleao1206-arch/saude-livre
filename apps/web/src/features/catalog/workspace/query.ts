import * as C from "@sl/contracts";

/**
 * O endereço da tela do catálogo: consulta, filtros, ordem, ficha aberta e itens marcados. Assim o botão Voltar do
 * navegador e a volta de outro módulo devolvem a mesma pesquisa. Só entram códigos e ids de cadastro, nada pessoal.
 */
type Codes<T extends string> = Readonly<Record<string, T>>;
const STATUS: Codes<"active" | "inactive" | "all"> = { ativas: "active", desativadas: "inactive", todas: "all" };
const PRESENTATION: Codes<(typeof C.CATALOG_PRESENTATION_FILTERS)[number]> = {
  ativa: "with",
  sem: "without",
  nenhuma: "none",
  desativadas: "inactive",
};
const STOCK: Codes<(typeof C.CATALOG_STOCK_FILTERS)[number]> = {
  disponivel: "available",
  sem: "none",
  "outra-unidade": "elsewhere",
};
const PRICE: Codes<(typeof C.CATALOG_PRICE_FILTERS)[number]> = { definido: "set", sem: "missing" };
const INTEGRATION: Codes<(typeof C.CATALOG_INTEGRATION_FILTERS)[number]> = {
  pendente: "any",
  "sem-sipni": "sipni_missing",
  "sem-fabricante": "manufacturer_missing",
  "envio-com-erro": "delivery_failed",
};
const REGISTRATION: Codes<(typeof C.CATALOG_REGISTRATION_FILTERS)[number]> = {
  incompleto: "any",
  "sem-apresentacao": "no_presentation",
  "apresentacoes-desativadas": "presentations_inactive",
  "sem-ncm": "ncm_missing",
};
const ORDER: Codes<C.CatalogOrder> = {
  relevancia: "relevance",
  nome: "name",
  "nome-z-a": "name_desc",
  doses: "doses_desc",
  "menor-preco": "price_asc",
  "maior-preco": "price_desc",
  alteradas: "updated_desc",
};
const ROUTE = Object.fromEntries(C.VaccineRouteSchema.options.map((r) => [r, r])) as Codes<C.VaccineRoute>;
const TYPE = Object.fromEntries([...C.ImmunizerTypeSchema.options, "unset" as const].map((t) => [t, t])) as Codes<
  C.ImmunizerType | "unset"
>;

export type CatalogFilterState = Partial<
  Pick<
    C.CatalogListQueryParsed,
    "route" | "manufacturer" | "immunizerType" | "presentation" | "stock" | "price" | "integration" | "registration"
  >
> & { contractId?: string };
export type CatalogStatus = C.CatalogListQueryParsed["status"];
/** Cada filtro: o nome no endereço e os códigos aceitos. */
const FILTERS = {
  route: ["via", ROUTE],
  immunizerType: ["tipo", TYPE],
  presentation: ["apresentacao", PRESENTATION],
  stock: ["estoque", STOCK],
  price: ["preco", PRICE],
  integration: ["integracao", INTEGRATION],
  registration: ["cadastro", REGISTRATION],
} as const;
const codeOf = (codes: Codes<string>, value: string | undefined) =>
  Object.entries(codes).find(([, v]) => v === value)?.[0];
const own = <T extends string>(codes: Codes<T>, key: string | null): T | undefined =>
  key !== null && Object.hasOwn(codes, key) ? codes[key] : undefined;

export interface CatalogView {
  area: "vaccines" | "products" | "consumables";
  mode: C.CatalogMode;
  unitId: string;
  q: string;
  status: CatalogStatus;
  filters: CatalogFilterState;
  order: C.CatalogOrder | undefined;
  /** Nulo = o padrão do modo e da largura. */
  layout: "list" | "cards" | null;
  /** A ficha aberta. */
  vaccineId: string | undefined;
  productId: string | undefined;
  section: CatalogSection;
  selection: CatalogPick[];
  comparing: boolean;
}
export interface CatalogPick {
  kind: "vaccine" | "product";
  id: string;
}
export const CATALOG_SECTIONS = {
  geral: "Geral",
  clinica: "Clínica",
  estoque: "Estoque",
  comercial: "Comercial",
  integracoes: "Integrações",
  historico: "Histórico",
} as const;
export type CatalogSection = keyof typeof CATALOG_SECTIONS;
const AREAS = { vacinas: "vaccines", apresentacoes: "products", insumos: "consumables" } as const;

/** O cadastro desativado é assunto da Gestão: no Atendimento só vale ter ou não ter apresentação ativa. */
export const attendancePresentation = <T extends string | undefined>(value: T) =>
  value === "with" || value === "without" ? value : undefined;

const id = (value: string | null) => (C.UuidSchema.safeParse(value).success ? value! : undefined);
export function parseSelection(value: string | null): CatalogPick[] {
  const picks = (value ?? "").split(",").flatMap((item): CatalogPick[] => {
    const [kind, raw] = [item.slice(0, 2), item.slice(2)];
    const found = id(raw);
    return found && (kind === "a." || kind === "v.")
      ? [{ kind: kind === "a." ? "product" : "vaccine", id: found }]
      : [];
  });
  return picks.filter((p, i) => picks.findIndex((q) => q.id === p.id) === i).slice(0, C.CATALOG_COMPARE_MAX);
}
export const selectionParam = (picks: readonly CatalogPick[]) =>
  picks.map((p) => `${p.kind === "product" ? "a" : "v"}.${p.id}`).join(",") || undefined;

export function parseView(
  params: URLSearchParams,
  access: { management: boolean; unitIds: readonly string[]; activeUnitId: string },
): CatalogView {
  const mode: C.CatalogMode = access.management && params.get("modo") !== "atendimento" ? "management" : "attendance";
  const management = mode === "management";
  const filters: Record<string, string | undefined> = {};
  for (const [key, [param, codes]] of Object.entries(FILTERS)) {
    if (!management && (key === "integration" || key === "registration")) continue;
    filters[key] = own(codes as Codes<string>, params.get(param));
  }
  if (!management) filters.presentation = attendancePresentation(filters.presentation);
  const unitId = params.get("unidade");
  const section = params.get("secao") ?? "geral";
  const layout = params.get("exibir");
  const area = own(AREAS as Codes<CatalogView["area"]>, params.get("aba")) ?? "vaccines";
  return {
    // Os insumos são da Gestão.
    area: area === "consumables" && !access.management ? "vaccines" : area,
    mode,
    unitId: unitId && access.unitIds.includes(unitId) ? unitId : access.activeUnitId,
    q: (params.get("busca") ?? "").slice(0, 100),
    status: (management && own(STATUS, params.get("situacao"))) || "active",
    filters: {
      ...(filters as CatalogFilterState),
      manufacturer: params.get("fabricante")?.slice(0, 120) || undefined,
      contractId: id(params.get("contrato")),
    },
    order: own(ORDER, params.get("ordem")),
    layout: layout === "lista" ? "list" : layout === "cartoes" ? "cards" : null,
    vaccineId: id(params.get("ficha")),
    productId: id(params.get("item")),
    section: Object.hasOwn(CATALOG_SECTIONS, section) ? (section as CatalogSection) : "geral",
    selection: parseSelection(params.get("itens")),
    comparing: params.get("comparar") === "1",
  };
}

type Params = Record<string, string | undefined>;
const filterParams = (filters: CatalogFilterState): Params => ({
  ...Object.fromEntries(
    Object.entries(FILTERS).map(([key, [param, codes]]) => [
      param,
      codeOf(codes as Codes<string>, filters[key as keyof typeof FILTERS]),
    ]),
  ),
  fabricante: filters.manufacturer,
  contrato: filters.contractId,
});
/** Os parâmetros do endereço para trocar parte da visão. Filtro ausente em `filters` sai do endereço. */
export function viewParams(change: Partial<CatalogView>): Params {
  const out: Params = {};
  if (change.area) out.aba = change.area === "vaccines" ? undefined : codeOf(AREAS, change.area);
  if (change.mode) out.modo = change.mode === "attendance" ? "atendimento" : undefined;
  if ("unitId" in change) out.unidade = change.unitId;
  if ("q" in change) out.busca = change.q?.trim() ? change.q : undefined;
  if (change.status) out.situacao = change.status === "active" ? undefined : codeOf(STATUS, change.status);
  if (change.filters) Object.assign(out, filterParams(change.filters));
  if ("order" in change) out.ordem = codeOf(ORDER, change.order);
  if ("layout" in change)
    out.exibir = change.layout === "list" ? "lista" : change.layout === "cards" ? "cartoes" : undefined;
  if ("vaccineId" in change) out.ficha = change.vaccineId;
  if ("productId" in change) out.item = change.productId;
  if ("section" in change) out.secao = change.section === "geral" ? undefined : change.section;
  if (change.selection) out.itens = selectionParam(change.selection);
  if ("comparing" in change) out.comparar = change.comparing ? "1" : undefined;
  return out;
}

/** A consulta da API para a visão. */
export function listQuery(view: CatalogView): C.CatalogListQuery {
  const { presentation, ...filters } = view.filters;
  return {
    unitId: view.unitId,
    mode: view.mode,
    q: view.q.trim() || undefined,
    status: view.status,
    ...filters,
    // Na lista de apresentações, "sem apresentação" não quer dizer nada.
    presentation: view.area === "products" ? undefined : presentation,
    order: view.order,
  };
}
const FILTER_KEYS = [...Object.keys(FILTERS), "manufacturer", "contractId"] as (keyof CatalogFilterState)[];
export const activeFilters = (filters: CatalogFilterState) => FILTER_KEYS.filter((key) => filters[key] !== undefined);

/** O indicador está aberto quando a lista usa exatamente o filtro dele: só assim os dois números são o mesmo. */
export function openIndicator(view: CatalogView): C.CatalogIndicatorKey | null {
  if (view.q.trim() || view.area !== "vaccines") return null;
  const keys = activeFilters(view.filters).filter((key) => key !== "contractId");
  // Sem filtro nenhum, a lista é a das vacinas cadastradas.
  if (!keys.length) return "registered";
  if (keys.length !== 1) return null;
  const found = (Object.entries(C.CATALOG_INDICATOR_FILTERS) as [C.CatalogIndicatorKey, object][]).find(
    ([, filters]) =>
      Object.keys(filters).length === 1 &&
      Object.entries(filters).every(([key, value]) => view.filters[key as keyof CatalogFilterState] === value),
  );
  return found?.[0] ?? null;
}

/** Com um contrato escolhido, o preço da lista é o combinado nele. */
export const priceFilterLabels = (contract: boolean): Record<(typeof C.CATALOG_PRICE_FILTERS)[number], string> =>
  contract ? { set: "Com preço no contrato", missing: "Fora do contrato" } : C.CATALOG_PRICE_FILTER_LABELS;
export const filterLabel = (
  key: keyof CatalogFilterState,
  filters: CatalogFilterState,
  contractName?: string,
): string => {
  switch (key) {
    case "route":
      return `Via: ${C.VACCINE_ROUTE_LABELS[filters.route!]}`;
    case "manufacturer":
      return `Fabricante: ${filters.manufacturer}`;
    case "immunizerType":
      return filters.immunizerType === "unset"
        ? "Tipo não informado"
        : `Tipo: ${C.IMMUNIZER_TYPE_LABELS[filters.immunizerType as C.ImmunizerType]}`;
    case "presentation":
      return C.CATALOG_PRESENTATION_FILTER_LABELS[filters.presentation!];
    case "stock":
      return C.CATALOG_STOCK_FILTER_LABELS[filters.stock!];
    case "price":
      return priceFilterLabels(!!filters.contractId)[filters.price!];
    case "integration":
      return filters.integration === "any"
        ? "Com pendência de integração"
        : C.CATALOG_ISSUE_LABELS[filters.integration as C.CatalogIntegrationIssueCode];
    case "registration":
      return filters.registration === "any"
        ? "Cadastro incompleto"
        : C.CATALOG_ISSUE_LABELS[filters.registration as C.CatalogRegistrationIssueCode];
    default:
      return `Contrato: ${contractName ?? "selecionado"}`;
  }
};
