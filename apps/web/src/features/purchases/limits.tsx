"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback } from "react";
import Link from "next/link";
import { useWatch } from "react-hook-form";
import { ProblemError } from "@/lib/api/problem";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Table, TableHeader, TableHead, TableRow, TableBody, TableCell } from "@/components/ui/table";
import { Field, SupplyError, SupplyForm, SupplyPage, useLoad, useSupplies } from "./shared";
import { brazilianMoneySchema, moneyInput } from "./money";
const options = { none: "Sem alçada (não aprova)", unlimited: "Sem limite", limited: "Valor máximo" };
const rowSchema = z.discriminatedUnion("state", [
  z.object({ roleId: z.uuid(), state: z.literal("none") }),
  z.object({ roleId: z.uuid(), state: z.literal("unlimited") }),
  z.object({ roleId: z.uuid(), state: z.literal("limited"), value: brazilianMoneySchema() }),
]);
const schema = z.object({ rows: z.array(rowSchema) });
export function ApprovalLimitsPage() {
  return (
    <SupplyPage title="Alçadas de aprovação" permission="admin.settings.manage" network>
      <ApprovalLimits />
    </SupplyPage>
  );
}
function ApprovalLimits() {
  const { purchases } = useSupplies();
  const load = useLoad(useCallback(() => purchases.approvalLimits(), [purchases]));
  if (!load.data)
    return (
      <>
        <SupplyError error={load.error} reload={load.reload} />
        {load.loading && <p role="status">Carregando alçadas…</p>}
      </>
    );
  return (
    <>
      <Link className="text-link underline" href="/compras">
        Voltar aos pedidos
      </Link>
      <p className="rounded-lg border bg-muted p-4 text-sm">
        Todo pedido é aprovado por outra pessoa. Com vários vínculos, vale o maior limite
      </p>
      <SupplyError error={load.error} reload={load.reload} />
      {load.loading && <p role="status">Atualizando alçadas…</p>}
      <RecordControls
        label="Alçadas de aprovação"
        variant="detail"
        edit={{ onSelect: () => document.getElementById("limites-compra")?.querySelector("select")?.focus() }}
      />
      <div id="limites-compra" tabIndex={-1}>
        <SupplyForm
          key={JSON.stringify(load.data.items)}
          schema={schema}
          defaults={{
            rows: load.data.items.map((l) => ({
              roleId: l.roleId,
              state: !l.configured ? "none" : l.maxTotal === null ? "unlimited" : "limited",
              value: l.maxTotal === null ? "" : moneyInput(l.maxTotal),
            })),
          }}
          onSave={async (data) => {
            const included = data.rows.map((row, index) => ({ row, index })).filter(({ row }) => row.state !== "none");
            try {
              await purchases.updateApprovalLimits({
                limits: data.rows.flatMap((row) =>
                  row.state === "none"
                    ? []
                    : [{ roleId: row.roleId, maxTotal: row.state === "unlimited" ? null : row.value }],
                ),
              });
            } catch (error) {
              if (!(error instanceof ProblemError)) throw error;
              throw new ProblemError({
                ...error.problem,
                errors: error.problem.errors?.map((issue) => {
                  const match = /^limits\.(\d+)\.(maxTotal|roleId)$/.exec(issue.path);
                  const index = match ? included[Number(match[1])]?.index : undefined;
                  return {
                    ...issue,
                    path:
                      index === undefined
                        ? issue.path
                        : `rows.${index}.${match![2] === "maxTotal" ? "value" : "state"}`,
                  };
                }),
              });
            }
          }}
          label="Salvar alçadas"
          onReload={load.reload}
        >
          <div className="min-w-0 rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Papel</TableHead>
                  <TableHead>Escopo</TableHead>
                  <TableHead>Alçada</TableHead>
                  <TableHead>Valor máximo</TableHead>
                  <TableHead>Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {load.data.items.map((l, i) => (
                  <LimitRow key={l.roleId} limit={l} index={i} />
                ))}
              </TableBody>
            </Table>
          </div>
        </SupplyForm>
      </div>
    </>
  );
}
function LimitRow({ limit, index }: { limit: C.PurchaseApprovalLimit; index: number }) {
  const state = useWatch({ name: `rows.${index}.state` });
  return (
    <TableRow>
      <TableCell className="font-medium">{limit.roleName}</TableCell>
      <TableCell>{limit.scope === "network" ? "Rede" : "Unidade"}</TableCell>
      <TableCell className="min-w-64" id={`alcada-${index}`} tabIndex={-1}>
        <Field name={`rows.${index}.state`} label={`Alçada de ${limit.roleName}`} options={options} />
      </TableCell>
      <TableCell className="min-w-56">
        {state === "limited" ? (
          <Field name={`rows.${index}.value`} label={`Valor máximo de ${limit.roleName}`} type="money" required />
        ) : (
          <span className="text-muted-foreground">{state === "none" ? "Sem alçada (não aprova)" : "Sem limite"}</span>
        )}
      </TableCell>
      <TableCell>
        <RecordControls
          label={limit.roleName}
          edit={{ onSelect: () => document.getElementById(`alcada-${index}`)?.querySelector("select")?.focus() }}
        />
      </TableCell>
    </TableRow>
  );
}
