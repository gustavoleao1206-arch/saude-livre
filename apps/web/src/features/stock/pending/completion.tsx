"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, CircleAlert, Layers3, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { StockForm, Field, Notice, useStock, useSupplies, useLoad, allPages, brazilianMoneySchema } from "../shared";
import { PendingLoadState } from "./states";
import { useApprovalLink, integer, LinesError } from "./common";

type CompletionProps = {
  item: C.StockPendingItemDetail;
  onDone: (request: C.StockRequest) => void;
  onReload: () => void;
};

export function PendingCompletion(props: CompletionProps) {
  const { item } = props;
  const approvalHref = useApprovalLink(item.unitId);
  const { session } = useStock();
  const canReceive = unitsWithPermission(session, "stock.receive").some((unit) => unit.id === item.unitId);
  if (item.status === "completed") return <Notice>Já completado</Notice>;
  if (item.pendingRequestId)
    return (
      <Notice>
        Já há um pedido aguardando aprovação.{" "}
        <Link className="underline" href={approvalHref(item.pendingRequestId)}>
          Ver aprovação
        </Link>
      </Notice>
    );
  if (!canReceive) return <Notice>Precisa da permissão de recebimento</Notice>;
  return <CompletionCatalog {...props} />;
}

const emptyLine = {
  productId: "",
  lotNumber: "",
  expiresOn: "",
  manufacturedOn: "",
  doses: null,
  documentedCost: { unitCostPerDose: "", reference: "" },
};
const lineInput = z.object({
  productId: z.string(),
  lotNumber: z.string(),
  expiresOn: z.string().transform((v) => C.expiryFromMonthYear(v) ?? v),
  manufacturedOn: z.string(),
  doses: z.number({ error: "Informe as doses" }),
  documentedCost: z
    .object({
      unitCostPerDose: z.union([z.literal(""), brazilianMoneySchema(4)]),
      reference: z.string().trim(),
    })
    .transform((value) => (value.unitCostPerDose || value.reference ? value : undefined))
    .optional(),
});

function CompletionCatalog({ item, onDone, onReload }: CompletionProps) {
  const { stock, session, timezone } = useStock();
  const { catalog } = useSupplies();
  const [conflict, setConflict] = useState(false);
  const vaccineId = item.vaccine.id;
  const products = useLoad(
    useCallback(
      () => allPages((cursor) => catalog.listProducts({ vaccineId, status: "active", cursor })),
      [catalog, vaccineId],
    ),
  );
  const schema = z
    .object({ reason: z.string(), lines: z.array(lineInput) })
    .transform((value): C.StockPendingCompletionRequest => ({
      ...value,
      expectedDosesRemaining: item.dosesRemaining,
      expectedMovementCount: item.movements.length,
    }))
    .pipe(C.StockPendingCompletionRequestSchema)
    .refine((v) => v.lines.reduce((sum, line) => sum + line.doses, 0) <= item.dosesRemaining, {
      path: ["lines"],
      message: "A soma das doses não pode passar das doses restantes",
    });
  async function request(value: C.StockPendingCompletionRequest) {
    try {
      onDone(await stock.requestPendingCompletion(item.id, value));
    } catch (err) {
      if (
        err instanceof ProblemError &&
        [
          "resource.version_conflict",
          "stock.pending_item_closed",
          "stock.pending_completion_open",
          "stock.pending_doses_exceeded",
        ].includes(err.code)
      )
        setConflict(true);
      throw err;
    }
  }
  return (
    <>
      <PendingLoadState state={products} />
      {products.data &&
        !products.loading &&
        !products.error &&
        (products.data.length === 0 ? (
          <Notice>
            Cadastre a apresentação desta vacina no catálogo antes de completar.{" "}
            <Link className="underline" href="/catalogo">
              Abrir o catálogo
            </Link>
          </Notice>
        ) : (
          <>
            {conflict && (
              <div
                role="alert"
                className="space-y-2 rounded-lg border border-warning/30 bg-warning-soft p-3 text-sm text-warning"
              >
                <p>A origem mudou desde a conferência. Recarregue o saldo para refazer a distribuição.</p>
                <Button variant="outline" className="text-foreground" onClick={onReload}>
                  <RefreshCw aria-hidden="true" />
                  Recarregar origem
                </Button>
              </div>
            )}
            <StockForm
              schema={schema}
              label="Completar o cadastro"
              confirmationUnit={item.unitId}
              disabled={conflict}
              defaults={{
                reason: "",
                lines: [
                  {
                    ...emptyLine,
                    lotNumber: item.lotNumber ?? "",
                    expiresOn: item.expiresOn ?? "",
                    doses: item.dosesRemaining,
                  },
                ],
              }}
              onSave={request}
            >
              <CompletionLines
                item={item}
                products={products.data}
                timezone={session.units.find((u) => u.id === item.unitId)?.timezone ?? timezone}
              />
              <Field name="reason" label="Motivo" type="textarea" required />
              <p className="text-sm text-muted-foreground">
                A aprovação reclassifica as doses em <strong>{item.unitName}</strong> e mantém o estoque físico.
                Bloqueios, quarentenas e vencimentos continuam valendo.
              </p>
            </StockForm>
          </>
        ))}
    </>
  );
}

function CompletionLines({
  item,
  products,
  timezone,
}: {
  item: C.StockPendingItemDetail;
  products: C.VaccineProduct[];
  timezone: string;
}) {
  const { control, watch, setValue, getValues } = useFormContext();
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const lines: { doses?: number | null; expiresOn?: string }[] = useWatch({ control, name: "lines" }) ?? [];
  const remaining = item.dosesRemaining;
  const missingCost = item.costVisible && item.unitCostPerDose === null;
  const total = lines.reduce(
    (sum, line) => sum + (line.doses && Number.isSafeInteger(line.doses) && line.doses > 0 ? line.doses : 0),
    0,
  );
  const left = remaining - total;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const today = ["year", "month", "day"].map((part) => parts.find((p) => p.type === part)?.value).join("-");
  const expired = lines.some((line) => {
    const value = C.expiryFromMonthYear(line.expiresOn ?? "") ?? line.expiresOn;
    return C.IsoDateSchema.safeParse(value).success && value! < today;
  });
  useEffect(() => {
    // A confirmação vale apenas para a distribuição e o motivo que a pessoa acabou de revisar.
    const changes = watch((_, { name }) => {
      if (name && name !== "confirmation" && getValues("confirmation")) setValue("confirmation", false);
    });
    return () => changes.unsubscribe();
  }, [getValues, setValue, watch]);
  const options = Object.fromEntries(
    products.map((p) => [
      p.id,
      `${p.tradeName} · ${p.manufacturer} · ${integer(p.dosesPerVial)} ${p.dosesPerVial === 1 ? "dose" : "doses"} por frasco`,
    ]),
  );
  return (
    <div className="min-w-0 space-y-4">
      <LinesError />
      {fields.map((field, i) => (
        <fieldset
          key={field.id}
          className="min-w-0 space-y-3 rounded-xl border bg-muted/25 px-3 pb-4 sm:px-4"
          aria-describedby="lines-error"
        >
          <legend className="flex items-center gap-2 bg-card px-2 text-sm font-semibold">
            <Layers3 className="size-4 text-link" aria-hidden="true" />
            Lote real {i + 1}
          </legend>
          <Field name={`lines.${i}.productId`} label="Apresentação" options={options} required />
          <div className="grid min-w-0 gap-3 sm:grid-cols-2 [&>*]:min-w-0">
            <Field name={`lines.${i}.lotNumber`} label="Lote" format={C.normalizeLotNumber} required />
            <Field name={`lines.${i}.doses`} label="Doses" type="number" required />
            <Field name={`lines.${i}.expiresOn`} label="Validade (aaaa-mm-dd ou mês/ano)" required />
            <Field name={`lines.${i}.manufacturedOn`} label="Fabricação (opcional)" type="date" />
            {missingCost && (
              <>
                <Field
                  name={`lines.${i}.documentedCost.unitCostPerDose`}
                  label="Custo por dose (opcional)"
                  type="money"
                  help="Use até quatro casas decimais, como 149,9012."
                />
                <Field
                  name={`lines.${i}.documentedCost.reference`}
                  label="Documento de origem"
                  help="Obrigatório ao informar o custo de um lote novo."
                />
              </>
            )}
          </div>
          {fields.length > 1 && (
            <Button type="button" size="sm" variant="ghost" className="text-danger" onClick={() => remove(i)}>
              <Trash2 aria-hidden="true" />
              Remover lote real {i + 1}
            </Button>
          )}
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={fields.length >= 20}
          onClick={() => append({ ...emptyLine, doses: left > 0 ? left : null })}
        >
          <Plus aria-hidden="true" />
          Adicionar lote real
        </Button>
        <span className="text-xs text-muted-foreground">Até 20 lotes por pedido</span>
      </div>
      <section
        className="space-y-3 rounded-xl border border-primary/15 bg-secondary p-4 text-secondary-foreground"
        aria-label="Prévia da distribuição"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Prévia após aprovação</h3>
          <span className="rounded-full bg-card px-2.5 py-1 text-xs font-medium text-card-foreground">
            {left < 0 ? "Excesso de doses" : left > 0 ? "Parcial" : "Completa"}
          </span>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] [overflow-wrap:anywhere] items-center gap-1 text-xs tabular-nums sm:gap-4 sm:text-sm">
          <div>
            <p>Pendentes</p>
            <p className="text-xl font-semibold sm:text-2xl">{integer(remaining)}</p>
          </div>
          <ArrowRight className="size-4" aria-hidden="true" />
          <div>
            <p>Distribuídas</p>
            <p className="text-xl font-semibold sm:text-2xl">{integer(total)}</p>
          </div>
          <ArrowRight className="size-4" aria-hidden="true" />
          <div>
            <p>Restantes</p>
            <p className="text-xl font-semibold sm:text-2xl">{left < 0 ? "—" : integer(left)}</p>
          </div>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-primary/15" aria-hidden="true">
          <div
            className={left < 0 ? "h-full bg-danger" : "h-full bg-primary motion-safe:transition-[width]"}
            style={{ width: `${Math.min(100, (total * 100) / remaining)}%` }}
          />
        </div>
        {left < 0 ? (
          <p role="alert" className="flex items-center gap-2 text-sm text-danger">
            <CircleAlert aria-hidden="true" className="size-4 shrink-0" />A soma das doses não pode passar das doses
            restantes
          </p>
        ) : (
          <p role="status" className="text-sm">
            {left === 0
              ? "A origem ficará sem doses pendentes."
              : left === 1
                ? "Continuará pendente 1 dose."
                : `Continuarão pendentes: ${integer(left)} doses`}
          </p>
        )}
      </section>
      {expired && <Notice>Validade vencida: as doses entram bloqueadas como vencidas e vão para o descarte.</Notice>}
    </div>
  );
}
