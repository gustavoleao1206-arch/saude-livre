"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { CirclePlus, History as HistoryIcon, MapPin, Network, Settings2 } from "lucide-react";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { createCompaniesData } from "@/features/companies/data";
import { ConsumablesList } from "@/features/catalog/consumables";
import { SupplyError } from "@/features/purchases/shared";
import { useStockLocation } from "@/features/stock/center/url";
import { problemFieldErrors } from "@/lib/api/problem";
import { useHydrated } from "@/hooks/use-hydrated";
import { useIsMobile } from "@/hooks/use-mobile";
import { useSession } from "@/lib/session/session-provider";
import { useShortcuts, type ShortcutHandlers, type ShortcutTarget } from "./actions";
import { ambiguousAbbreviations, plural, SourceNotice, todayIn } from "./common";
import { CompareDialog, SelectionBar } from "./compare";
import {
  ActiveFilters,
  contractLabel,
  FilterPanel,
  LAYOUTS,
  MoreFilters,
  QuickFilters,
  SearchBox,
  Segmented,
} from "./filters";
import {
  AliasesDialog,
  ClinicalDialog,
  ImageDialog,
  LeafletDialog,
  ProductDialog,
  VaccineDialog,
  type SavedRecord,
} from "./forms";
import {
  placeKey,
  placeOf,
  rememberPlace,
  rememberReturn,
  useCatalogList,
  useCatalogWorkspace,
  useSection,
} from "./hooks";
import { Indicators } from "./indicators";
import {
  activeFilters,
  attendancePresentation,
  listQuery,
  openIndicator,
  parseView,
  viewParams,
  type CatalogPick,
  type CatalogView,
} from "./query";
import { productResult, ResultCards, ResultList, ResultSkeleton, vaccineResult, type ResultRow } from "./results";
import { useCatalogView } from "./rollout";
import { CatalogSheet, type CatalogRequest } from "./sheet";

/** Catálogo de vacinas e insumos (ADR-0060): consulta no Atendimento e cadastro na Gestão. */
export function CatalogWorkspace() {
  const session = useSession();
  const hydrated = useHydrated();
  // Trocar de rede, pessoa, unidade ou permissão remonta a tela: nada do contexto anterior fica na memória dela.
  const context = [
    session.tenant.id,
    session.user.id,
    session.activeUnitId,
    ...session.permissions,
    "network",
    ...session.networkPermissions,
  ].join(":");
  if (!hydrated) return <ResultSkeleton cards={false} />;
  return <Workspace key={context} />;
}

function Workspace() {
  const session = useSession();
  const { params, update } = useStockLocation();
  const classic = useCatalogView();
  const mobile = useIsMobile();
  const management = session.permissions.includes("stock.read");
  const network = (code: C.PermissionCode) => session.networkPermissions.includes(code);
  const manage = management && network("stock.catalog.manage");
  const view = parseView(params, {
    management,
    unitIds: session.units.map((u) => u.id),
    activeUnitId: session.activeUnitId,
  });
  const unit = session.units.find((u) => u.id === view.unitId);
  const timeZone = unit?.timezone ?? "America/Maceio";
  const set = (change: Partial<CatalogView>, replace = false) => {
    const next = { ...change };
    // Na unidade ativa o endereço não leva a unidade: trocar de unidade no topo vale para o catálogo.
    if (next.unitId === session.activeUnitId) next.unitId = undefined;
    update(viewParams(next), replace);
  };
  const [request, setRequest] = useState<CatalogRequest | null>(null);
  const [filtering, setFiltering] = useState(false);
  const [facts, setFacts] = useState<ListFacts>(NO_FACTS);
  const [searchTurn, setSearchTurn] = useState(0);
  const [message, setMessage] = useState("");
  // O aviso é da última gravação: sai quando a pessoa começa outra coisa.
  const ask = (next: CatalogRequest) => {
    setMessage("");
    setRequest(next);
  };
  const show = (change: Partial<CatalogView>, replace = false) => {
    setMessage("");
    set(change, replace);
  };
  /** Troca a pesquisa inteira: o campo recomeça, e o que estava sendo digitado não volta depois. */
  const restart = (change: Partial<CatalogView>) => {
    setSearchTurn((n) => n + 1);
    show({ q: "", ...change });
  };
  const clear = () => restart({ status: "active", filters: {} });
  const [revision, setRevision] = useState(0);
  const changed = (text: string) => {
    setRequest(null);
    setMessage(text);
    setRevision((r) => r + 1);
  };
  const savedRecord = (record: SavedRecord, text: string) => {
    changed(text);
    set({ vaccineId: record.vaccineId, productId: record.productId, section: "geral" });
  };
  const openRecord = (record: SavedRecord) => {
    setRequest(null);
    set({ vaccineId: record.vaccineId, productId: record.productId, section: "geral" });
  };
  useEffect(() => {
    rememberReturn(session, `/catalogo${window.location.search}`);
  });

  // (ADR-0066) O Envio ao DATASUS traz direto aos códigos que a RNDS não aceitou. A ficha abre primeiro e a janela por
  // cima: abertas juntas, uma esconderia a outra do leitor de tela. O pedido sai do endereço: recarregar não o repete.
  const arriving = params.get("abrir") === "datasus";
  const { vaccineId: arrivedAt, productId: arrivedProduct } = view;
  useEffect(() => {
    if (!arriving) return;
    const timer = setTimeout(() => {
      update({ abrir: undefined }, true);
      if (!manage || !arrivedAt) return;
      setRequest(
        arrivedProduct
          ? { kind: "product", id: arrivedProduct, focus: "datasus" }
          : { kind: "vaccine", id: arrivedAt, focus: "datasus" },
      );
    });
    return () => clearTimeout(timer);
  }, [arriving, manage, arrivedAt, arrivedProduct, update]);

  // Uma unidade de um link antigo, que a pessoa não acessa, não fica no endereço.
  const wanted = params.get("unidade");
  useEffect(() => {
    if (wanted && wanted !== view.unitId) update({ unidade: undefined }, true);
  }, [wanted, view.unitId, update]);

  const togglePick = (pick: CatalogPick) =>
    set(
      {
        selection: view.selection.some((s) => s.id === pick.id)
          ? view.selection.filter((s) => s.id !== pick.id)
          : [...view.selection, pick],
      },
      true,
    );
  const handlers = (vaccineId: string, productId: string | undefined): ShortcutHandlers => ({
    unitId: view.unitId,
    mode: view.mode,
    open: (section) => show({ vaccineId, productId, section }),
    addProduct: () => ask({ kind: "product", vaccineId }),
    edit: () => ask({ kind: "vaccine", id: vaccineId }),
  });
  const shortcutsFor = useShortcuts();
  const { contractId } = view.filters;
  const shortcuts = (target: ShortcutTarget) =>
    shortcutsFor(
      // Fora do contrato não é falta de preço: a venda mostra o que vale para a unidade.
      { ...target, price: contractId ? undefined : target.price },
      handlers(target.vaccine.id, target.productId),
    );
  const canContracts = session.permissions.includes("companies.read");
  const contract = useSection(
    useCallback(
      async () => (contractId && canContracts ? createCompaniesData(session).contract(contractId) : null),
      [contractId, canContracts, session],
    ),
    0,
  );

  return (
    <div className="min-w-0 space-y-3 xl:-mt-3" data-catalog-workspace data-mode={view.mode}>
      <header className="flex flex-wrap items-start gap-x-2 gap-y-2">
        <div className="mr-2 min-w-0 flex-1">
          <h1 className="text-xl leading-7 font-semibold tracking-tight sm:text-2xl sm:leading-8">
            Catálogo de vacinas e insumos
          </h1>
          <p className="flex flex-wrap items-center gap-x-3 text-xs leading-5 text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <MapPin aria-hidden="true" className="size-3.5" />
              Saldo e preço de <strong className="font-semibold text-foreground">{unit?.name}</strong>
            </span>
            <span className="inline-flex items-center gap-1">
              <Network aria-hidden="true" className="size-3.5" />
              Cadastro único da rede
            </span>
          </p>
        </div>
        <div className="order-last flex flex-wrap items-center gap-2 max-sm:w-full sm:order-none">
          {management && view.area !== "consumables" && (
            <Segmented
              label="Modo"
              value={view.mode}
              options={C.CATALOG_MODES.map((m) => ({ value: m, label: C.CATALOG_MODE_LABELS[m] }))}
              onChange={(mode) =>
                set({
                  mode,
                  // O Atendimento não tem estes filtros nem as abas da Gestão.
                  ...(mode === "attendance"
                    ? {
                        status: "active",
                        section: "geral",
                        filters: {
                          ...view.filters,
                          integration: undefined,
                          registration: undefined,
                          presentation: attendancePresentation(view.filters.presentation),
                        },
                      }
                    : {}),
                })
              }
            />
          )}
          {manage && view.mode === "management" && view.area !== "consumables" && (
            <Button onClick={() => ask({ kind: view.area === "products" ? "product" : "vaccine" })}>
              <CirclePlus aria-hidden="true" />
              {view.area === "products" ? "Nova apresentação" : "Nova vacina"}
            </Button>
          )}
        </div>
        {management && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Opções do catálogo">
                <Settings2 aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem className="min-h-10" onSelect={classic.toggle}>
                <HistoryIcon aria-hidden="true" />
                Usar o catálogo anterior
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>
      {view.unitId !== session.activeUnitId && (
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          Você está consultando {unit?.name}. Para vender ou agendar lá, troque a unidade no topo da página.
        </p>
      )}
      <nav aria-label="Áreas do catálogo" className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {management && (
          <Segmented
            label="Área"
            value={view.area === "consumables" ? "consumables" : "vaccines"}
            options={[
              { value: "vaccines", label: "Vacinas e apresentações" },
              { value: "consumables", label: "Insumos" },
            ]}
            onChange={(area) => set({ area, vaccineId: undefined, productId: undefined, section: "geral" })}
          />
        )}
        {view.area !== "consumables" && <Views view={view} set={set} />}
      </nav>
      <p role="status" tabIndex={-1} data-supply-result className="text-sm font-medium text-success empty:hidden">
        {view.vaccineId ? "" : message}
      </p>
      {view.area === "consumables" ? (
        <ConsumablesList />
      ) : (
        <Catalogue
          // Ao trocar de modo ou de unidade, os dados do contexto anterior saem da memória na hora.
          key={`${view.mode}:${view.unitId}:${view.area}`}
          view={view}
          set={set}
          mobile={mobile}
          revision={revision}
          unitName={unit?.name ?? ""}
          contractName={contract.data ? contractLabel(contract.data) : undefined}
          searchTurn={searchTurn}
          onFacts={setFacts}
          onFilters={() => setFiltering(true)}
          onRestart={restart}
          onClear={clear}
          onShow={show}
          onPick={togglePick}
          shortcuts={shortcuts}
          canCreate={manage && view.mode === "management"}
          onCreate={() => ask({ kind: "vaccine" })}
        />
      )}
      {filtering && view.area !== "consumables" && (
        // Fora da lista, que recomeça ao trocar de unidade: o painel continua aberto, com o foco no mesmo campo.
        <FilterPanel
          view={view}
          {...facts}
          onChange={(change) => set(change)}
          onClear={clear}
          onClose={() => setFiltering(false)}
        />
      )}
      {view.area !== "consumables" && (
        <SelectionBar
          count={view.selection.length}
          onCompare={() => set({ comparing: true })}
          onClear={() => set({ selection: [], comparing: false }, true)}
        />
      )}
      {view.vaccineId && view.area !== "consumables" && (
        <CatalogSheet
          key={`${view.mode}:${view.unitId}:${view.vaccineId}`}
          vaccineId={view.vaccineId}
          productId={view.productId}
          section={view.section}
          unitId={view.unitId}
          mode={view.mode}
          revision={revision}
          notice={message}
          shortcuts={(detail, productId) => {
            const active = detail.products.filter((p) => p.status === "active");
            const product = productId
              ? detail.products.find((p) => p.id === productId)
              : active.length === 1
                ? active[0]
                : undefined;
            return shortcuts({
              vaccine: { ...detail.row, hasCardGroup: detail.cardGroup !== null },
              productId: product?.id,
              chosen: !!productId && active.length > 1,
              price: detail.row.price,
              leafletUrl: product ? (product.leaflet?.url ?? null) : undefined,
            });
          }}
          onClose={() => show({ vaccineId: undefined, productId: undefined, section: "geral" }, true)}
          onRequest={ask}
          onSaved={changed}
          onSection={(section) => set({ section }, true)}
          onProduct={(productId) => set({ productId }, true)}
        />
      )}
      {view.comparing && view.selection.length > 0 && (
        <CompareDialog
          picks={view.selection}
          unitId={view.unitId}
          timeZone={timeZone}
          onRemove={(id) => {
            const selection = view.selection.filter((s) => s.id !== id);
            set({ selection, comparing: selection.length > 0 }, true);
          }}
          onClose={() => set({ comparing: false }, true)}
        />
      )}
      {request?.kind === "vaccine" && (
        <VaccineDialog
          id={request.id}
          focus={request.focus}
          onClose={() => setRequest(null)}
          onSaved={savedRecord}
          onOpenExisting={openRecord}
        />
      )}
      {request?.kind === "product" && (
        <ProductDialog
          id={request.id}
          vaccineId={request.vaccineId}
          focus={request.focus}
          onClose={() => setRequest(null)}
          onSaved={savedRecord}
          onOpenExisting={openRecord}
        />
      )}
      {request?.kind === "aliases" && (
        <AliasesDialog
          detail={request.detail}
          onClose={() => setRequest(null)}
          onSaved={changed}
          onReload={() => changed("")}
        />
      )}
      {request?.kind === "image" && (
        <ImageDialog
          product={request.product}
          onClose={() => setRequest(null)}
          onSaved={changed}
          onReload={() => changed("")}
        />
      )}
      {request?.kind === "leaflet" && (
        <LeafletDialog
          product={request.product}
          today={todayIn(timeZone)}
          onClose={() => setRequest(null)}
          onSaved={changed}
          onReload={() => changed("")}
        />
      )}
      {request?.kind === "clinical" && (
        <ClinicalDialog
          {...request}
          today={todayIn(timeZone)}
          onClose={() => setRequest(null)}
          onSaved={changed}
          onReload={() => changed("")}
        />
      )}
    </div>
  );
}

function Views({ view, set }: { view: CatalogView; set: (change: Partial<CatalogView>) => void }) {
  return (
    <Segmented
      label="Visão"
      value={view.area === "products" ? "products" : "vaccines"}
      options={[
        { value: "vaccines", label: "Por vacina" },
        { value: "products", label: "Todas as apresentações" },
      ]}
      onChange={(area) =>
        set({
          area,
          filters: { ...view.filters, ...(area === "products" ? { presentation: undefined } : {}) },
        })
      }
    />
  );
}

/** O que o painel de filtros aproveita da lista que está na tela. */
interface ListFacts {
  restricted: readonly C.CatalogSource[];
  manufacturers: readonly string[];
  total: number | null | undefined;
}
const NO_FACTS: ListFacts = { restricted: [], manufacturers: [], total: undefined };
interface CatalogueProps {
  view: CatalogView;
  set: (change: Partial<CatalogView>, replace?: boolean) => void;
  mobile: boolean;
  revision: number;
  unitName: string;
  contractName: string | undefined;
  /** Muda quando a pesquisa recomeça. */
  searchTurn: number;
  onFacts: (facts: ListFacts) => void;
  onFilters: () => void;
  onRestart: (change: Partial<CatalogView>) => void;
  onClear: () => void;
  onShow: (change: Partial<CatalogView>) => void;
  onPick: (pick: CatalogPick) => void;
  shortcuts: (target: ShortcutTarget) => ReturnType<ReturnType<typeof useShortcuts>>;
  canCreate: boolean;
  onCreate: () => void;
}
function Catalogue({ view, set, mobile, revision, unitName, shortcuts, onPick, onFacts, ...props }: CatalogueProps) {
  const api = useCatalogWorkspace();
  const session = useSession();
  const management = view.mode === "management";
  // A consulta como texto: a mesma pesquisa é sempre o mesmo carregador, e nada é consultado de novo à toa.
  const query = JSON.stringify(listQuery(view));
  const key = placeKey(session, { query, area: view.area });
  const [place] = useState(() => placeOf(key));
  const list = useCatalogList<C.CatalogVaccineRow | C.CatalogProductRow>(
    useCallback(
      (cursor?: string) => {
        const input = { ...(JSON.parse(query) as C.CatalogListQuery), cursor, limit: PAGE };
        return view.area === "products" ? api.products(input) : api.vaccines(input);
      },
      [api, query, view.area],
    ),
    revision,
    place?.count,
  );
  const { page } = list;
  const indicators = useSection(
    useCallback(
      async () =>
        management
          ? api.indicators({ unitId: view.unitId, status: view.status, contractId: view.filters.contractId })
          : null,
      [api, management, view.unitId, view.status, view.filters.contractId],
    ),
    revision,
  );
  const rows = useMemo<ResultRow[]>(
    () => (page?.items ?? []).map((row) => ("vaccine" in row ? productResult(row) : vaccineResult(row))),
    [page],
  );
  const ambiguous = useMemo(() => ambiguousAbbreviations(rows), [rows]);

  // O lugar na lista: guardado enquanto a pessoa rola e devolvido quando ela volta de outra tela.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || !page) return;
    restored.current = true;
    if (place && place.top > 0) window.scrollTo({ top: place.top, behavior: "instant" });
  }, [page, place]);
  const count = page?.items.length ?? 0;
  useEffect(() => {
    if (!count) return;
    const save = () => {
      if (document.querySelector("[data-catalog-workspace]")) rememberPlace(key, { count, top: window.scrollY });
    };
    window.addEventListener("scroll", save, { passive: true });
    window.addEventListener("click", save, true);
    return () => {
      window.removeEventListener("scroll", save);
      window.removeEventListener("click", save, true);
    };
  }, [key, count]);

  const layout = view.layout ?? (mobile || !management ? "cards" : "list");
  const clear = props.onClear;
  const filterCount = activeFilters(view.filters).length + (view.status === "active" ? 0 : 1);
  const Results = layout === "cards" ? ResultCards : ResultList;
  const total = page?.total;
  const blocked = page?.blockedBy ?? [];
  const restricted = useMemo(() => C.CATALOG_SOURCES.filter((s) => page?.sources[s] === "restricted"), [page]);
  useEffect(
    () => onFacts({ restricted, manufacturers: page?.manufacturers ?? [], total }),
    [onFacts, restricted, page, total],
  );
  // O contrato é de uma unidade e tem vigência: um endereço guardado pode trazer um que não vale mais aqui.
  const contractOver = !!view.filters.contractId && problemFieldErrors(list.error).some((e) => e.path === "contractId");
  const denied = blocked.length > 0 && blocked.every((s) => restricted.includes(s));
  const blockedNames = blocked.map((s) => C.CATALOG_SOURCE_LABELS[s].toLowerCase()).join(" e ");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {management && (
        <>
          {(indicators.data || !indicators.error) && (
            <Indicators
              data={indicators.data ?? undefined}
              unitName={unitName}
              contract={!!view.filters.contractId}
              open={openIndicator(view)}
              onOpen={(indicator) =>
                props.onRestart({
                  area: "vaccines",
                  filters: { ...C.CATALOG_INDICATOR_FILTERS[indicator], contractId: view.filters.contractId },
                })
              }
              onRetry={indicators.reload}
            />
          )}
          {!contractOver && <SupplyError error={indicators.error} reload={indicators.reload} />}
        </>
      )}
      <div
        data-catalog-toolbar
        // No celular só a busca fica presa no topo; nas telas maiores, a barra inteira.
        className="max-sm:contents sm:sticky sm:top-20 sm:z-10 sm:-mx-6 sm:space-y-2 sm:border-b sm:bg-background/95 sm:px-6 sm:py-2 sm:backdrop-blur-sm xl:-mx-8 xl:px-8"
      >
        <div className="flex flex-wrap items-center gap-2 max-sm:contents">
          <div className="flex min-w-0 flex-1 basis-80 gap-2 max-sm:sticky max-sm:top-20 max-sm:z-10 max-sm:-mx-4 max-sm:flex-none max-sm:basis-auto max-sm:border-b max-sm:bg-background max-sm:px-4 max-sm:py-2">
            <SearchBox key={props.searchTurn} value={view.q} onSearch={(q) => set({ q }, true)} />
            <MoreFilters count={filterCount} onClick={props.onFilters} />
          </div>
          <div className="flex items-center gap-2">
            <label className="min-w-0 flex-1">
              <span className="sr-only">Ordenar por</span>
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring dark:bg-card"
                value={view.order ?? (view.q.trim() ? "relevance" : "name")}
                onChange={(event) => set({ order: event.target.value as C.CatalogOrder }, true)}
              >
                {C.CATALOG_ORDERS.filter(
                  (o) =>
                    (o !== "relevance" || view.q.trim()) &&
                    (!o.startsWith("price") || o === view.order || !restricted.includes("prices")),
                ).map((o) => (
                  <option key={o} value={o}>
                    {C.CATALOG_ORDER_LABELS[o]}
                  </option>
                ))}
              </select>
            </label>
            <Segmented
              label="Exibir como"
              value={layout}
              options={LAYOUTS}
              onChange={(next) => set({ layout: next }, true)}
            />
          </div>
        </div>
        <div className="-mx-1 flex items-center gap-2 overflow-x-auto px-1">
          <p role="status" data-catalog-count className="shrink-0 pr-1 text-sm font-medium tabular-nums">
            {!page
              ? list.error
                ? "Total indisponível"
                : "Consultando…"
              : total === null
                ? "Total indisponível"
                : plural(
                    total!,
                    view.area === "products" ? "apresentação" : "vacina",
                    view.area === "products" ? "apresentações" : "vacinas",
                  )}
          </p>
          <QuickFilters view={view} restricted={restricted} onChange={(filters) => set({ filters })} />
        </div>
      </div>
      <ActiveFilters
        view={view}
        contractName={props.contractName}
        onFilters={(filters) => set({ filters })}
        onStatus={() => set({ status: "active" })}
        onClear={clear}
      />
      {page && <SourceNotice sources={page.sources} onRetry={list.reload} />}
      {ambiguous.size > 0 && !!view.q.trim() && (
        <p role="note" className="text-sm text-warning">
          Há siglas que só mudam na letra maiúscula: {[...ambiguous].join(" e ")}. São vacinas diferentes, confira o
          nome.
        </p>
      )}
      {contractOver ? (
        <EmptyState
          title="Este contrato não está em vigor nesta unidade"
          description={`Ele pode ter terminado ou ser de outra unidade. Sem ele, a lista mostra o preço de ${unitName}.`}
          action={
            <Button onClick={() => set({ filters: { ...view.filters, contractId: undefined } })}>
              Ver o preço da unidade
            </Button>
          }
        />
      ) : (
        <SupplyError error={list.error} reload={list.reload} />
      )}
      {list.loading && <ResultSkeleton cards={layout === "cards"} />}
      {page && blocked.length > 0 && (
        <EmptyState
          title={denied ? "Seu acesso não inclui este filtro" : "Não foi possível aplicar este filtro agora"}
          description={
            denied
              ? `O filtro usa uma informação que seu perfil não vê (${blockedNames}). Tire o filtro para ver a lista.`
              : `Esta informação não respondeu: ${blockedNames}. Tente de novo ou tire o filtro.`
          }
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {!denied && <Button onClick={list.reload}>Tentar de novo</Button>}
              <Button variant="outline" onClick={clear}>
                Limpar filtros
              </Button>
            </div>
          }
        />
      )}
      {page && !blocked.length && !rows.length && (
        <EmptyState
          title={view.q.trim() || filterCount ? "Nada encontrado com esta busca" : "O catálogo ainda está vazio"}
          description={
            view.q.trim() || filterCount
              ? "Confira a grafia, tente a sigla ou o fabricante, ou tire algum filtro."
              : "As vacinas da rede aparecem aqui depois do cadastro."
          }
          action={
            view.q.trim() || filterCount ? (
              <Button variant="outline" onClick={clear}>
                Limpar filtros
              </Button>
            ) : (
              props.canCreate && <Button onClick={props.onCreate}>Nova vacina</Button>
            )
          }
        />
      )}
      {rows.length > 0 && (
        <Results
          rows={rows}
          view={view}
          ambiguous={ambiguous}
          stale={list.stale}
          onPick={onPick}
          onOpen={(row, productId) =>
            props.onShow({ vaccineId: row.vaccineId, productId: productId ?? row.productId, section: "geral" })
          }
          shortcuts={(row, productId) =>
            shortcuts({
              vaccine: row.vaccine,
              productId: productId ?? row.productId,
              chosen: !!(productId ?? row.productId),
              price: row.price,
            })
          }
        />
      )}
      <SupplyError error={list.moreError} reload={list.more} />
      {page?.nextCursor && (
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button variant="outline" loading={list.loadingMore} disabled={list.stale} onClick={() => void list.more()}>
            Carregar mais
          </Button>
          <span className="text-sm text-muted-foreground">
            {rows.length} de {total ?? "…"}
          </span>
        </div>
      )}
    </div>
  );
}
const PAGE = 30;
