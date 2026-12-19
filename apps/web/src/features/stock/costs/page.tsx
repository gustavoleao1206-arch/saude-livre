"use client";
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { Button } from "@/components/ui/button";
import {
  StockPage,
  Section,
  Filter,
  Table,
  Result,
  Modal,
  SupplyForm,
  Field,
  useLoad,
  useStock,
  optionsFor,
  dateLabel,
  brazilianMoneySchema,
} from "../shared";
import { AutomationState, count, money, number } from "../automation/common";
import { cnpjLabel } from "../profitability/common";
import { useStockLocation, validId } from "../center/url";

/** (ADR-0053) O custo médio por apresentação e CNPJ, e as doses que ainda não têm custo. */
export function StockCostsPage() {
  return (
    <StockPage title="Custo médio" permission="stock.costs.read">
      <Costs />
    </StockPage>
  );
}

function Costs() {
  const { session, unitId: activeUnitId } = useStock();
  const url = useStockLocation();
  const units = unitsWithPermission(session, "stock.costs.read");
  const requested = url.params.get("unidade");
  const unitId =
    requested === "0" ? undefined : (units.find((u) => u.id === validId(requested))?.id ?? activeUnitId ?? undefined);
  return (
    <>
      <section className="surface min-w-0 space-y-4 p-4 sm:p-5" aria-label="Seleção do custo médio">
        <p className="max-w-3xl text-sm text-muted-foreground">
          O custo por dose é a média ponderada das entradas de cada CNPJ. Cada aplicação, perda ou transferência grava o
          custo do momento, e ele não muda quando chega uma nota nova.
        </p>
        {units.length > 1 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Filter
              label="Unidade"
              value={unitId ?? "0"}
              onChange={(v) => url.update({ unidade: v })}
              options={{ "0": "Todas as unidades", ...optionsFor(units) }}
            />
          </div>
        )}
      </section>
      <CostList key={unitId ?? "0"} unitId={unitId} />
    </>
  );
}

function CostList({ unitId }: { unitId?: string }) {
  const { stock } = useStock();
  const state = useLoad(useCallback(() => stock.costs({ unitId }), [stock, unitId]));
  const [informing, setInforming] = useState<C.StockUncostedLot>();
  const [notice, setNotice] = useState("");
  const data = state.data;
  return (
    <>
      <Result focusKey={notice}>{notice}</Result>
      <AutomationState state={data ? { ...state, loading: false } : state} />
      {data && (
        <>
          <dl aria-label="Totais do estoque" className="grid gap-3 sm:grid-cols-3">
            {(
              [
                ["Valor do estoque", money(data.totals.value)],
                ["Doses com custo", number(data.totals.costedDoses)],
                ["Doses sem custo", number(data.totals.uncostedDoses)],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="surface min-w-0 p-4">
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {data.uncostedLots.length > 0 && (
            <Section title="Doses sem custo">
              <p className="text-sm text-muted-foreground">
                Estas doses entraram sem nota nem custo. Elas ficam fora da média e do valor do estoque. Se saírem
                assim, a saída fica sem custo gravado.
              </p>
              <ul className="grid gap-3 lg:grid-cols-2">
                {data.uncostedLots.map((l) => (
                  <li
                    key={`${l.unitId}:${l.lot.id}`}
                    className="flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-lg border p-4 text-sm"
                  >
                    <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                      <p className="font-semibold">{l.lot.product.vaccineName}</p>
                      <p>
                        {l.lot.product.tradeName} · Lote {l.lot.lotNumber}
                      </p>
                      <p className="text-muted-foreground">
                        {l.unitName} · Validade {dateLabel(l.lot.expiresOn)}
                      </p>
                      <p>{count(l.doses, "dose sem custo", "doses sem custo")}</p>
                    </div>
                    {l.canInform && (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Informar custo · ${l.lot.product.vaccineName} · Lote ${l.lot.lotNumber} · ${l.unitName}`}
                        onClick={() => {
                          setNotice("");
                          setInforming(l);
                        }}
                      >
                        Informar custo
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <Section title="Custo médio por vacina">
            {data.items.length === 0 ? (
              <p>Nenhuma dose em estoque nesta seleção.</p>
            ) : (
              <Positions items={data.items} showUnits={!unitId} />
            )}
          </Section>
        </>
      )}
      {informing && (
        <InformCost
          lot={informing}
          onClose={() => setInforming(undefined)}
          onSaved={(text) => {
            setInforming(undefined);
            setNotice(text);
            state.reload();
          }}
        />
      )}
    </>
  );
}

const unitsText = (item: C.StockCostPosition) =>
  item.units.map((u) => `${u.unitName}: ${number(u.costedDoses + u.uncostedDoses)}`).join(" · ");

function Positions({ items, showUnits }: { items: C.StockCostPosition[]; showUnits: boolean }) {
  const key = (i: C.StockCostPosition) => `${i.legalEntity.id}:${i.product.id}`;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:hidden">
        {items.map((i) => (
          <article key={key(i)} className="min-w-0 space-y-2 rounded-lg border p-4 text-sm [overflow-wrap:anywhere]">
            <div>
              <h3 className="font-semibold">{i.product.vaccineName}</h3>
              <p>{i.product.tradeName}</p>
              <p className="text-muted-foreground">CNPJ {cnpjLabel(i.legalEntity.cnpj)}</p>
            </div>
            <dl className="grid grid-cols-2 gap-3">
              {(
                [
                  ["Custo médio por dose", money(i.averageCost, true)],
                  ["Valor", money(i.value)],
                  ["Doses com custo", number(i.costedDoses)],
                  ["Doses sem custo", number(i.uncostedDoses)],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            {showUnits && i.units.length > 1 && <p className="text-xs text-muted-foreground">{unitsText(i)}</p>}
          </article>
        ))}
      </div>
      <div className="hidden xl:block">
        <Table
          caption="Custo médio por vacina e CNPJ"
          labels={["Vacina", "CNPJ", "Custo médio por dose", "Doses com custo", "Doses sem custo", "Valor"]}
        >
          {items.map((i) => (
            <tr key={key(i)}>
              <td>
                <span className="font-medium">{i.product.vaccineName}</span>
                <br />
                <span className="text-xs text-muted-foreground">
                  {i.product.tradeName} · {i.product.manufacturer}
                </span>
                {showUnits && i.units.length > 1 && (
                  <>
                    <br />
                    <span className="text-xs text-muted-foreground">{unitsText(i)}</span>
                  </>
                )}
              </td>
              <td>
                {i.legalEntity.name}
                <br />
                <span className="whitespace-nowrap text-xs text-muted-foreground">{cnpjLabel(i.legalEntity.cnpj)}</span>
              </td>
              <td className="whitespace-nowrap tabular-nums">{money(i.averageCost, true)}</td>
              <td className="tabular-nums">{number(i.costedDoses)}</td>
              <td className="tabular-nums">{number(i.uncostedDoses)}</td>
              <td className="whitespace-nowrap tabular-nums">{money(i.value)}</td>
            </tr>
          ))}
        </Table>
      </div>
    </>
  );
}

const informSchema = z.object({
  unitCost: brazilianMoneySchema(4),
  reason: C.StockCostInformRequestSchema.shape.reason,
});

function InformCost({
  lot,
  onClose,
  onSaved,
}: {
  lot: C.StockUncostedLot;
  onClose: () => void;
  onSaved: (notice: string) => void;
}) {
  const { stock } = useStock();
  return (
    <Modal
      title={`Informar custo · ${lot.lot.product.vaccineName}`}
      description={`Lote ${lot.lot.lotNumber}, ${lot.unitName}. O custo vale para as ${number(lot.doses)} doses sem custo deste lote e entra na média do CNPJ. Depois de confirmar, não dá para alterar por aqui.`}
      onClose={onClose}
    >
      <SupplyForm
        schema={informSchema}
        defaults={{ unitCost: "", reason: "" }}
        label="Confirmar custo"
        onSave={async (input) => {
          try {
            const position = await stock.informCost({
              unitId: lot.unitId,
              lotId: lot.lot.id,
              doses: lot.doses,
              ...input,
            });
            onSaved(
              `Custo informado. Custo médio de ${position.product.vaccineName}: ${money(position.averageCost, true)} por dose.`,
            );
          } catch (error) {
            if (
              error instanceof ProblemError &&
              (error.code === "stock.cost_changed" || error.code === "stock.cost_not_pending")
            )
              onSaved("O estoque deste lote mudou enquanto você preenchia. Confira os dados atuais e informe de novo.");
            else throw error;
          }
        }}
      >
        <Field
          name="unitCost"
          label="Custo por dose (R$)"
          help="Informe em reais, com até 4 casas decimais, como 169,1234."
          required
        />
        <Field
          name="reason"
          label="De onde vem este custo"
          type="textarea"
          help="Cite o documento, como o número da nota fiscal."
          required
        />
      </SupplyForm>
    </Modal>
  );
}
