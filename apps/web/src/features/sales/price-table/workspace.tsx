"use client";
// (ADR-0062) A tela nova de "Preços e serviços": abas Preços, Serviços e Alçadas; a lista de preços vigentes da unidade
// com busca, filtros e ordem na hora; histórico em painel lateral; preço novo com a diferença calculada antes de
// confirmar. Liga por unidade (`PRICES_REDESIGN_UNITS`) e grava pelas mesmas rotas da tela anterior.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import * as C from "@sl/contracts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CatalogReturn, catalogArrival } from "@/features/catalog/workspace/arrival";
import { usePackageWorkspace } from "@/features/packages/rollout";
import { useCommerce, useLoad, Modal, Result } from "../shared";
import { DiscountLimits } from "../price-parts";
import {
  DEFAULT_SORT,
  EMPTY_FILTERS,
  dateParts,
  filterRows,
  nextChangeDelay,
  priceText,
  sharedSource,
  sortRows,
  toRows,
  type PriceFilters,
  type PriceRow,
  type PriceSort,
} from "./model";
import { PriceList, priceRowKey } from "./price-list";
import { PriceHistory } from "./price-history";
import { NewPriceForm, type PriceSaved, type PriceStart } from "./price-form";
import { ServicesTab } from "./services-tab";
import { LoadProblem } from "./states";
import { useLayoutWidth } from "./use-width";

/** Os atalhos que abrem a tela já com um preço: o do catálogo (vacina) e o da tela de pacotes (pacote). */
export function PricesWorkspaceStart() {
  const packages = usePackageWorkspace();
  const { session, unitId, network } = useCommerce();
  const params = useSearchParams();
  const manage = network("sales.prices.manage");
  const arrival = catalogArrival(params, session);
  if (arrival)
    return (
      <>
        <CatalogReturn arrival={arrival} />
        <PricesWorkspace
          key={arrival.vaccineId}
          start={manage && arrival.vaccineId ? { itemKind: "vaccine", itemId: arrival.vaccineId } : undefined}
        />
      </>
    );
  const id = C.UuidSchema.safeParse(params.get("pacote"));
  const target = packages && id.success && params.get("unidade") === unitId && manage ? id.data : undefined;
  return <PricesWorkspace key={target} target={target} />;
}

type Opened = { start?: PriceStart; target?: string } | null;

export function PricesWorkspace({ start, target }: { start?: PriceStart; target?: string }) {
  const { sales, unitId, timezone, network } = useCommerce();
  const manage = network("sales.prices.manage");
  const limits = network("admin.settings.manage");
  const [tab, setTab] = useState("prices");
  const [result, setResult] = useState("");
  const state = useLoad(useCallback(() => sales.priceTable({ unitId }), [sales, unitId]));
  // Uma resposta atrasada de outra unidade nunca aparece sob o nome desta.
  const table = state.data?.unitId === unitId ? state.data : undefined;
  const all = useMemo(() => (table ? toRows(table) : []), [table]);
  const [filters, setFilters] = useState<PriceFilters>(EMPTY_FILTERS);
  const [sort, setSort] = useState<PriceSort>(DEFAULT_SORT);
  const rows = useMemo(() => sortRows(filterRows(all, filters), sort), [all, filters, sort]);
  const kinds = useMemo(() => [...new Set(all.map((r) => r.itemKind))], [all]);
  const [ref, layout] = useLayoutWidth<HTMLDivElement>();
  const [history, setHistory] = useState<PriceRow | null>(null);
  // O atalho (catálogo ou pacote) abre o formulário depois que a tabela chega, para mostrar o preço de hoje.
  const [opened, setOpened] = useState<Opened>(start || target ? { start, target } : null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const reload = state.reload;

  // A próxima troca agendada entra sozinha, sem F5: a tabela é relida um segundo depois da vigência.
  const receivedAt = useRef(0);
  useEffect(() => {
    if (!table) return;
    receivedAt.current = Date.now();
    const wait = nextChangeDelay(table, receivedAt.current);
    if (wait === null) return;
    const timer = setTimeout(reload, wait);
    return () => clearTimeout(timer);
  }, [table, reload]);
  // De volta à aba depois de um tempo, a tabela é relida (o relógio do navegador pode ter dormido).
  useEffect(() => {
    const refresh = () => {
      if (document.hidden || !receivedAt.current || Date.now() - receivedAt.current <= 60_000) return;
      // A volta à aba dispara "visibilitychange" e "focus": marcar antes evita a segunda leitura.
      receivedAt.current = Date.now();
      reload();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [reload]);
  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(null), 4000);
    return () => clearTimeout(timer);
  }, [highlight]);

  const saved = ({ entry, itemName, scheduled }: PriceSaved) => {
    setOpened(null);
    reload();
    setHighlight(priceRowKey(entry));
    const when = dateParts(entry.validFrom, timezone);
    setResult(
      scheduled
        ? `Preço de ${itemName} agendado: ${priceText(entry.price)} a partir de ${when.date} às ${when.time}. Até lá, vale o preço atual.`
        : `Preço de ${itemName} atualizado: ${priceText(entry.price)} vale a partir de agora${entry.unitId ? "" : " na rede"}.`,
    );
  };
  const status = table ? "ready" : state.error ? "error" : "loading";
  return (
    <TooltipProvider delayDuration={300}>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          setTab(next);
          setResult("");
        }}
        className="min-w-0 gap-3"
      >
        <TabsList
          aria-label="Preços, serviços e alçadas"
          className="h-auto flex-wrap [&_button]:flex-none [&_button]:whitespace-nowrap!"
        >
          <TabsTrigger value="prices">Preços</TabsTrigger>
          <TabsTrigger value="services">Serviços</TabsTrigger>
          {limits && <TabsTrigger value="limits">Alçadas</TabsTrigger>}
        </TabsList>
        <Result focusKey={result}>{result}</Result>
        <TabsContent value="prices" className="min-w-0">
          <div ref={ref} className="min-w-0">
            <PriceList
              layout={layout}
              rows={rows}
              total={all.length}
              filters={filters}
              onFilters={setFilters}
              sort={sort}
              onSort={setSort}
              kinds={kinds}
              shared={sharedSource(all)}
              manage={manage}
              timezone={timezone}
              highlight={highlight}
              onHistory={setHistory}
              onNew={(row) => {
                // Sem a tabela (carregando ou com falha) não há preço de hoje para comparar: o botão nem aparece ativo.
                if (table) setOpened({ start: row ? { itemKind: row.itemKind, itemId: row.itemId } : undefined });
              }}
              status={status}
              problem={<LoadProblem error={state.error} reload={reload} what="os preços desta unidade" />}
            />
          </div>
        </TabsContent>
        <TabsContent value="services" className="min-w-0">
          {tab === "services" && (
            <ServicesTab
              onResult={(message) => {
                reload();
                setResult(message);
              }}
            />
          )}
        </TabsContent>
        {limits && (
          <TabsContent value="limits" className="min-w-0">
            {tab === "limits" && <DiscountLimits compact />}
          </TabsContent>
        )}
      </Tabs>
      {opened && table && (
        <Modal
          title="Novo preço"
          description="Confira o item, o valor, a unidade e a vigência antes de cadastrar."
          onClose={() => setOpened(null)}
        >
          <NewPriceForm start={opened.start} target={opened.target} rows={all} onDone={saved} />
        </Modal>
      )}
      {history && (
        <PriceHistory
          // Depois de salvar, o painel mostra a linha nova da tabela, e não a de quando foi aberto.
          // Item que saiu da tabela (o agendado era o único preço e foi excluído): fica sem preço no topo do painel.
          row={
            all.find((r) => priceRowKey(r) === priceRowKey(history)) ??
            (table ? { ...history, current: null, scheduled: null } : history)
          }
          onClose={() => setHistory(null)}
          onReuse={(entry) => {
            setHistory(null);
            setOpened({
              start: {
                itemKind: entry.itemKind,
                itemId: entry.itemId,
                scope: entry.unitId ? "unit" : "network",
                price: entry.price,
              },
            });
          }}
          onChange={(message) => {
            reload();
            setResult(message);
          }}
        />
      )}
    </TooltipProvider>
  );
}
