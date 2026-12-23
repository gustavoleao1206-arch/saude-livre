"use client";
import { useCallback, useId } from "react";
import { Building2, Check, FileSearch } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Chip, Problem, Segments } from "@/features/finance/workspace/ui";
import { allPages, selectClass, useCommerce, useLoad } from "@/features/sales/shared";
import { cn } from "cn";
import type { ImportPatch } from "./import-draft";
import { fieldId, type ReviewTools } from "./import-field";
import { period } from "./view";

/** Com quem é o contrato, e se ele é novo ou muda um que já existe. */
export function LinkReview({
  data: d,
  onApply,
  show,
}: {
  data: C.ContractImport;
  onApply: (patch: ImportPatch) => void;
  show: ReviewTools["show"];
}) {
  const cnpj = d.fields.find((f) => f.key === "cnpj")?.value ?? null;
  const parties = d.parties.filter((p) => p.cnpj || p.role === "client");
  const amendment = d.kind === "amendment";
  return (
    <div className="space-y-4">
      <Segments
        label="O que é este documento"
        value={d.kind}
        options={[
          ["contract", "Contrato novo"],
          ["amendment", "Aditivo de um contrato"],
        ]}
        onChange={(kind) => kind !== d.kind && onApply({ kind, ...(kind === "contract" && { contractId: null }) })}
      />
      {!amendment && (
        <div className="flex items-start gap-3 text-sm">
          <Building2 className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
          {d.company ? (
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 font-semibold break-words">
                {d.company.corporateName}
                <Chip tone={d.company.active ? "success" : "danger"}>
                  {d.company.active ? "Já cadastrada" : "Desativada"}
                </Chip>
              </p>
              <p className="text-muted-foreground">
                {C.formatCnpj(d.company.cnpj)}. O contrato será vinculado a este cadastro.
              </p>
            </div>
          ) : (
            <div className="min-w-0">
              <p className="font-semibold">Empresa nova</p>
              <p className="text-muted-foreground">
                {cnpj
                  ? `Nenhuma empresa com o CNPJ ${C.formatCnpj(cnpj)}. O cadastro será criado junto com o contrato.`
                  : "Informe o CNPJ abaixo para procurar o cadastro."}
              </p>
            </div>
          )}
        </div>
      )}
      {!amendment && parties.length > 0 && (
        <fieldset className="space-y-1.5">
          <legend className="mb-1.5 text-sm font-medium">Partes no contrato: qual é a conveniada?</legend>
          {parties.map((p, i) => {
            const chosen = !!p.cnpj && p.cnpj === cnpj;
            return (
              <div
                key={i}
                className={cn(
                  "flex min-w-0 items-start gap-3 rounded-lg border px-3 py-2 text-sm",
                  chosen && "border-primary ring-1 ring-primary",
                )}
              >
                <label className="flex min-w-0 flex-1 items-start gap-3">
                  <input
                    type="radio"
                    name="conveniada"
                    className="mt-1 size-4 accent-primary"
                    checked={chosen}
                    disabled={p.ours || !p.cnpj}
                    onChange={() => p.cnpj && onApply({ clientCnpj: p.cnpj, reset: ["cnpj"] })}
                  />
                  <span className="min-w-0">
                    <span className="block font-medium break-words">{p.name}</span>
                    <span className="block text-xs break-words text-muted-foreground">
                      {[
                        p.cnpj ? C.formatCnpj(p.cnpj) : "Sem CNPJ no texto",
                        p.ours ? "Nossa unidade" : C.CONTRACT_PARTY_ROLE_LABELS[p.role],
                        p.roleText && `no contrato: ${p.roleText}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </label>
                {p.source && (
                  <button
                    type="button"
                    aria-label={`Ver ${p.name} no PDF, página ${p.source.page}`}
                    onClick={() => show(p.source!, true)}
                    className="inline-flex min-h-6 shrink-0 items-center gap-1 text-xs font-medium text-link hover:underline"
                  >
                    <FileSearch className="size-3.5" aria-hidden="true" />
                    Página {p.source.page}
                  </button>
                )}
              </div>
            );
          })}
        </fieldset>
      )}
      {!amendment && d.related.length > 0 && (
        <div className="space-y-2 rounded-lg border border-warning/40 bg-warning-soft/40 p-3 text-sm">
          <p className="font-medium">Esta empresa já tem contrato parecido. Confira se não é o mesmo.</p>
          <ul className="space-y-2">
            {d.related.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words">
                  Contrato nº {r.number}
                  {r.externalNumber && ` (${r.externalNumber})`} · {period(r)} ·{" "}
                  <span className="text-muted-foreground">
                    {C.IMPORT_RELATED_REASON_LABELS[r.reason].toLowerCase()}
                  </span>
                </span>
                {r.status === "active" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-9 bg-card px-3"
                    onClick={() => onApply({ kind: "amendment", contractId: r.id })}
                  >
                    É um aditivo dele
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {amendment && <AmendedContract data={d} onApply={onApply} />}
    </div>
  );
}

/** O aditivo só entra no contrato que a pessoa confirmar. */
function AmendedContract({ data: d, onApply }: { data: C.ContractImport; onApply: (patch: ImportPatch) => void }) {
  const { companies } = useCommerce();
  const id = useId();
  const options = useLoad(
    useCallback(() => allPages((cursor) => companies.contracts({ status: "active", cursor, limit: 100 })), [companies]),
  );
  const chosen = d.contract;
  return (
    <div className="space-y-3 text-sm" id={fieldId("link")} tabIndex={-1}>
      <Problem state={options} />
      <div className="space-y-1.5">
        <label htmlFor={id} className="font-medium">
          Contrato que este aditivo muda
        </label>
        <select
          id={id}
          className={cn(selectClass, "h-10 bg-card")}
          value={chosen?.id ?? ""}
          onChange={(e) => onApply({ contractId: e.target.value || null })}
        >
          <option value="">Escolha o contrato</option>
          {chosen && !options.data?.some((c) => c.id === chosen.id) && (
            <option value={chosen.id}>
              Nº {chosen.number} · {chosen.companyName}
            </option>
          )}
          {options.data?.map((c) => (
            <option key={c.id} value={c.id}>
              Nº {c.number}
              {c.externalNumber && ` (${c.externalNumber})`} · {c.company.corporateName}
            </option>
          ))}
        </select>
        {options.data?.length === 0 && (
          <p className="text-xs text-muted-foreground">Nenhum contrato ativo. O aditivo só muda contrato ativo.</p>
        )}
      </div>
      {chosen &&
        (d.linkConfirmed ? (
          <p className="flex items-center gap-2 font-medium text-success">
            <Check className="size-4" aria-hidden="true" />
            Vínculo confirmado com o contrato nº {chosen.number}, de {chosen.companyName}.
          </p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-soft/40 p-3">
            <p className="min-w-0 flex-1 basis-56">
              Contrato nº {chosen.number}, de <strong>{chosen.companyName}</strong>, {period(chosen)}.
            </p>
            <Button type="button" size="sm" className="h-9 px-3" onClick={() => onApply({ linkConfirmed: true })}>
              Confirmar que é este
            </Button>
          </div>
        ))}
    </div>
  );
}
