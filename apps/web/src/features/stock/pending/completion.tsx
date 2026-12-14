"use client";
import Link from "next/link";
import { useCallback } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { StockForm, Field, Notice, useStock, useSupplies, useLoad, allPages } from "../shared";
import { PendingLoadState } from "./states";
import { approvalHref, integer, LinesError } from "./common";
export function PendingCompletion({
  item,
  onDone,
}: {
  item: C.StockPendingItemDetail;
  onDone: (request: C.StockRequest) => void;
}) {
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
  return <CompletionCatalog item={item} onDone={onDone} />;
}
const emptyLine = { productId: "", lotNumber: "", expiresOn: "", manufacturedOn: "", doses: 1 };
function CompletionCatalog({
  item,
  onDone,
}: {
  item: C.StockPendingItemDetail;
  onDone: (request: C.StockRequest) => void;
}) {
  const { stock, session, timezone } = useStock();
  const { catalog } = useSupplies();
  const vaccineId = item.vaccine.id;
  const products = useLoad(
    useCallback(
      () => allPages((cursor) => catalog.listProducts({ vaccineId, status: "active", cursor })),
      [catalog, vaccineId],
    ),
  );
  const schema = z
    .object({
      reason: z.string(),
      lines: z.array(
        z.object({ ...emptyLineShape(), expiresOn: z.string().transform((v) => C.expiryFromMonthYear(v) ?? v) }),
      ),
    })
    .transform((value): C.StockPendingCompletionRequest => value)
    .pipe(C.StockPendingCompletionRequestSchema)
    .refine((v) => v.lines.reduce((sum, line) => sum + line.doses, 0) <= item.dosesRemaining, {
      path: ["lines"],
      message: "A soma das doses não pode passar das doses restantes",
    });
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
          <StockForm
            schema={schema}
            label="Completar o cadastro"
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
            onSave={async (value) => onDone(await stock.requestPendingCompletion(item.id, value))}
          >
            <Notice>As doses só passam ao lote real depois da aprovação de outra pessoa.</Notice>
            <CompletionLines
              remaining={item.dosesRemaining}
              products={products.data}
              timezone={session.units.find((u) => u.id === item.unitId)?.timezone ?? timezone}
            />
            <Field name="reason" label="Motivo" type="textarea" />
          </StockForm>
        ))}
    </>
  );
}
function emptyLineShape() {
  return {
    productId: z.string(),
    lotNumber: z.string(),
    manufacturedOn: z.string(),
    doses: z.number({ error: "Informe as doses" }),
  };
}
function CompletionLines({
  remaining,
  products,
  timezone,
}: {
  remaining: number;
  products: C.VaccineProduct[];
  timezone: string;
}) {
  const { control } = useFormContext();
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const lines: { doses?: number | null; expiresOn?: string }[] = useWatch({ control, name: "lines" }) ?? [];
  const total = lines.reduce((sum, line) => sum + (Number.isFinite(line.doses) ? line.doses! : 0), 0);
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
  return (
    <div className="min-w-0 space-y-4">
      <p>Doses restantes: {integer(remaining)}</p>
      <p role="status">Continuarão pendentes: {integer(Math.max(0, remaining - total))} doses</p>
      {total > remaining && (
        <p role="alert" className="text-danger">
          A soma das doses não pode passar das doses restantes
        </p>
      )}
      {expired && <Notice>Validade vencida: as doses entram bloqueadas como vencidas e vão para o descarte.</Notice>}
      <LinesError />
      {fields.map((field, i) => (
        <fieldset key={field.id} className="min-w-0 space-y-3 rounded-lg border p-4" aria-describedby="lines-error">
          <legend>Lote real {i + 1}</legend>
          <Field
            name={`lines.${i}.productId`}
            label="Apresentação"
            options={Object.fromEntries(
              products.map((p) => [
                p.id,
                `${p.tradeName} · ${p.manufacturer} · ${integer(p.dosesPerVial)} doses por frasco`,
              ]),
            )}
          />
          <Field name={`lines.${i}.lotNumber`} label="Lote" format={C.normalizeLotNumber} />
          <Field name={`lines.${i}.expiresOn`} label="Validade (aaaa-mm-dd ou mês/ano)" />
          <Field name={`lines.${i}.manufacturedOn`} label="Fabricação (opcional)" type="date" />
          <Field name={`lines.${i}.doses`} label="Doses" type="number" />
          {fields.length > 1 && (
            <Button type="button" variant="ghost" onClick={() => remove(i)}>
              Remover lote real {i + 1}
            </Button>
          )}
        </fieldset>
      ))}
      <Button type="button" variant="outline" disabled={fields.length >= 20} onClick={() => append(emptyLine)}>
        Adicionar lote real
      </Button>
    </div>
  );
}
