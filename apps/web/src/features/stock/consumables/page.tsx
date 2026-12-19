"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { StatusBadge } from "@/components/ds/status-badge";
import { Button } from "@/components/ui/button";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { AutomationState, money, number } from "../automation/common";
import { useStockLocation, validId } from "../center/url";
import {
  dateTime,
  Filter,
  ListState,
  optionsFor,
  Result,
  Section,
  Stamp,
  StockPage,
  SupplyBadge,
  Table,
  useCursor,
  useLoad,
  useStock,
} from "../shared";
import { OperationForm, ReverseForm, type Operation, type StockItem } from "./forms";

/** (ADR-0054 §11) O saldo dos insumos da unidade, com uso, perda, contagem, saldo inicial e histórico. */
export function ConsumablesPage() {
  return (
    <StockPage title="Insumos">
      <Consumables />
    </StockPage>
  );
}

function Consumables() {
  const { session, unitId: activeUnitId } = useStock();
  const url = useStockLocation();
  const units = unitsWithPermission(session, "stock.read");
  const unitId = units.find((u) => u.id === validId(url.params.get("unidade")))?.id ?? activeUnitId;
  return (
    <>
      <section className="surface min-w-0 space-y-4 p-4 sm:p-5" aria-label="Seleção dos insumos">
        <p className="max-w-3xl text-sm text-muted-foreground">
          Seringas, agulhas, luvas e o que mais a unidade gasta. A entrada vem da nota, no recebimento. A saída é
          registrada quando o insumo sai do estoque ou pela contagem.
        </p>
        {units.length > 1 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Filter
              label="Unidade"
              value={unitId}
              onChange={(v) => url.update({ unidade: v })}
              options={optionsFor(units)}
            />
          </div>
        )}
      </section>
      <UnitConsumables key={unitId} unitId={unitId} />
    </>
  );
}

const ACTIONS = [
  ["consumption", "Registrar uso", "stock.loss"],
  ["count", "Contar", "stock.count"],
  ["loss", "Registrar perda", "stock.loss"],
  ["opening", "Saldo inicial", "stock.receive"],
] as const satisfies readonly (readonly [Operation, string, C.PermissionCode])[];

function UnitConsumables({ unitId }: { unitId: string }) {
  const { session, stock } = useStock();
  const state = useLoad(useCallback(() => stock.consumableStock({ unitId }), [stock, unitId]));
  const [operation, setOperation] = useState<Operation>();
  const [filters, setFilters] = useState({ consumableId: "", kind: "" });
  const [notice, setNotice] = useState({ text: "", key: 0 });
  const can = (code: C.PermissionCode) => unitsWithPermission(session, code).some((u) => u.id === unitId);
  const manage = session.networkPermissions.includes("stock.catalog.manage");
  const data = state.data;
  const saved = (text: string) => {
    setOperation(undefined);
    setNotice((n) => ({ text, key: n.key + 1 }));
    state.reload();
  };
  return (
    <>
      <Result focusKey={notice.key}>{notice.text}</Result>
      <AutomationState state={data ? { ...state, loading: false } : state} />
      {data && (
        <>
          <Section title="Saldo da unidade">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {data.items.filter((i) => i.onHand > 0).length} de {data.items.length} insumos com saldo
                {data.totalValue !== null && (
                  <>
                    {" "}
                    · Valor: <strong className="text-foreground">{money(data.totalValue)}</strong>
                  </>
                )}
              </p>
              {data.items.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {ACTIONS.filter(([, , code]) => can(code)).map(([kind, label], i) => (
                    <Button
                      key={kind}
                      variant={i === 0 ? "default" : "outline"}
                      onClick={() => {
                        setNotice((n) => ({ ...n, text: "" }));
                        setOperation(kind);
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              )}
            </div>
            {data.items.length === 0 ? (
              <p>
                Nenhum insumo cadastrado.{" "}
                {manage ? (
                  <Link href="/catalogo?aba=insumos" className="text-link hover:underline">
                    Cadastrar no catálogo
                  </Link>
                ) : (
                  "Quem gere o catálogo da rede faz o cadastro."
                )}
              </p>
            ) : (
              <Balances items={data.items} costs={data.totalValue !== null} />
            )}
          </Section>
          <History
            key={notice.key}
            unitId={unitId}
            items={data.items}
            filters={filters}
            onFilter={(value) => setFilters((f) => ({ ...f, ...value }))}
            onReversed={saved}
          />
        </>
      )}
      {operation && data && (
        <OperationForm
          operation={operation}
          unitId={unitId}
          items={data.items}
          onClose={() => setOperation(undefined)}
          onSaved={saved}
          onStale={state.reload}
        />
      )}
    </>
  );
}

function Balances({ items, costs }: { items: StockItem[]; costs: boolean }) {
  const { timezone } = useStock();
  const last = (i: StockItem) => (i.lastMovementAt ? dateTime(i.lastMovementAt, timezone) : "Sem movimento");
  return (
    <>
      <ul className="grid gap-3 sm:grid-cols-2 xl:hidden">
        {items.map((i) => (
          <li
            key={i.consumable.id}
            className="min-w-0 space-y-2 rounded-lg border p-4 text-sm [overflow-wrap:anywhere]"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="font-semibold">{i.consumable.name}</h3>
              {i.consumable.status === "inactive" && <StatusBadge status="Desativado" />}
            </div>
            <p className="text-lg font-semibold tabular-nums">
              {C.consumableQuantityText(i.onHand, i.consumable.unit)}
            </p>
            {costs && (
              <p className="tabular-nums text-muted-foreground">
                Custo médio {money(i.averageCost, true)} · Valor {money(i.value)}
              </p>
            )}
            <p className="text-xs text-muted-foreground">Último movimento: {last(i)}</p>
          </li>
        ))}
      </ul>
      <div className="hidden xl:block">
        <Table
          caption="Saldo dos insumos"
          labels={["Insumo", "Saldo", ...(costs ? ["Custo médio", "Valor"] : []), "Último movimento"]}
        >
          {items.map((i) => (
            <tr key={i.consumable.id}>
              <td>
                <span className="font-medium">{i.consumable.name}</span>
                <br />
                <span className="text-xs text-muted-foreground">
                  {C.CONSUMABLE_CATEGORY_LABELS[i.consumable.category]}
                  {i.consumable.status === "inactive" && " · Desativado"}
                </span>
              </td>
              <td className="whitespace-nowrap tabular-nums">
                {C.consumableQuantityText(i.onHand, i.consumable.unit)}
              </td>
              {costs && (
                <>
                  <td className="whitespace-nowrap tabular-nums">{money(i.averageCost, true)}</td>
                  <td className="whitespace-nowrap tabular-nums">{money(i.value)}</td>
                </>
              )}
              <td>{last(i)}</td>
            </tr>
          ))}
        </Table>
      </div>
    </>
  );
}

function History({
  unitId,
  items,
  filters: { consumableId, kind },
  onFilter,
  onReversed,
}: {
  unitId: string;
  items: StockItem[];
  filters: { consumableId: string; kind: string };
  onFilter: (value: { consumableId?: string; kind?: string }) => void;
  onReversed: (notice: string) => void;
}) {
  const { stock } = useStock();
  const [reversing, setReversing] = useState<C.ConsumableMovement>();
  const list = useCursor<C.ConsumableMovement>(
    useCallback(
      (cursor) =>
        stock.consumableMovements({
          unitId,
          consumableId: consumableId || undefined,
          kind: (kind as C.ConsumableMovementKind) || undefined,
          cursor,
        }),
      [stock, unitId, consumableId, kind],
    ),
  );
  return (
    <Section title="Histórico">
      <div className="grid gap-4 sm:grid-cols-2">
        <Filter
          label="Insumo"
          value={consumableId}
          onChange={(value) => onFilter({ consumableId: value })}
          options={{ "": "Todos", ...Object.fromEntries(items.map((i) => [i.consumable.id, i.consumable.name])) }}
        />
        <Filter
          label="Tipo"
          value={kind}
          onChange={(value) => onFilter({ kind: value })}
          options={{ "": "Todos", ...C.CONSUMABLE_MOVEMENT_KIND_LABELS }}
        />
      </div>
      <ul aria-label="Movimentos dos insumos" className="divide-y rounded-lg border">
        {list.items.map((m) => (
          <li key={m.id} className="flex min-w-0 flex-wrap items-start justify-between gap-3 p-4 text-sm">
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <p className="font-semibold">{m.consumable.name}</p>
              <p>
                {C.CONSUMABLE_MOVEMENT_KIND_LABELS[m.kind]} ·{" "}
                <span className="font-medium tabular-nums">
                  {m.quantity > 0 ? "+" : "−"}
                  {C.consumableQuantityText(Math.abs(m.quantity), m.consumable.unit)}
                </span>
              </p>
              {m.totalCost !== null && (
                <p className="tabular-nums text-muted-foreground">
                  Custo {money(m.totalCost)} ({money(m.unitCost, true)} cada)
                </p>
              )}
              {m.receipt && (
                <p>
                  <Link href={`/estoque/recebimentos/${m.receipt.id}`} className="text-link hover:underline">
                    Nota nº {number(m.receipt.invoiceNumber)}
                  </Link>
                </p>
              )}
              {m.transfer ? (
                <p>
                  <Link href={`/estoque/transferencias/${m.transfer.id}`} className="text-link hover:underline">
                    {m.reason ?? `Transferência nº ${number(m.transfer.number)}`}
                  </Link>
                </p>
              ) : (
                m.reason && <p className="whitespace-pre-line">{m.reason}</p>
              )}
              <p className="text-xs text-muted-foreground">
                <Stamp value={m.recorded} />
              </p>
            </div>
            <div className="flex items-center gap-2">
              {m.reversed && <SupplyBadge>Estornado</SupplyBadge>}
              {m.canReverse && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Estornar ${C.CONSUMABLE_MOVEMENT_KIND_LABELS[m.kind]} · ${m.consumable.name}`}
                  onClick={() => setReversing(m)}
                >
                  Estornar
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <ListState list={list} />
      {reversing && (
        <ReverseForm
          movement={reversing}
          onClose={() => setReversing(undefined)}
          onSaved={(text) => {
            setReversing(undefined);
            onReversed(text);
          }}
        />
      )}
    </Section>
  );
}
