"use client";
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { withConflict } from "@/features/finance/shared";
import { Chip, Money, plural, shortDate, type Tone } from "@/features/finance/workspace/ui";
import { SupplyForm } from "@/features/sales/form-errors";
import { Field, Modal, Stamp, SupplyError, useCommerce } from "@/features/sales/shared";

const tones: Record<C.ContractAmendmentStatus, Tone> = { pending: "warning", approved: "success", rejected: "neutral" };

/** Os aditivos, do mais novo para o mais antigo. Quem lançou não aprova. */
export function Amendments({
  contract: c,
  onDone,
  onConflict,
}: {
  contract: C.CompanyContract;
  onDone: (message: string) => void;
  onConflict: () => void;
}) {
  const { network } = useCommerce();
  const [task, setTask] = useState<{ kind: "approve" | "reject"; amendment: C.ContractAmendment } | null>(null);
  const manage = network("companies.manage");
  return (
    <ul className="divide-y">
      {[...c.amendments]
        .sort((a, b) => b.sequence - a.sequence)
        .map((a) => (
          <li key={a.id} className="space-y-3 p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">
                {a.sequence}º aditivo
                {a.externalNumber && Number.parseInt(a.externalNumber, 10) !== a.sequence && (
                  <span className="font-normal text-muted-foreground"> · nº {a.externalNumber}</span>
                )}
                <span className="font-normal text-muted-foreground"> · a partir de {shortDate(a.effectiveOn)}</span>
              </p>
              <Chip tone={tones[a.status]}>{C.CONTRACT_AMENDMENT_STATUS_LABELS[a.status]}</Chip>
            </div>
            <Changes amendment={a} />
            <p className="text-xs text-muted-foreground">
              Lançado por <Stamp value={a.created} unitId={c.unitId} />
              {a.approved && (
                <>
                  {" · aprovado por "}
                  <Stamp value={a.approved} unitId={c.unitId} />
                </>
              )}
              {a.rejected && (
                <>
                  {" · recusado por "}
                  <Stamp value={a.rejected} unitId={c.unitId} />: {a.rejected.reason}
                </>
              )}
            </p>
            {a.status === "pending" && manage && (
              <div className="flex flex-wrap items-center gap-2">
                {a.canApprove && (
                  <Button size="sm" className="h-9 px-3" onClick={() => setTask({ kind: "approve", amendment: a })}>
                    Aprovar aditivo
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9 px-3"
                  onClick={() => setTask({ kind: "reject", amendment: a })}
                >
                  Recusar
                </Button>
                {!a.canApprove && (
                  <span className="text-xs text-muted-foreground">
                    Quem lançou não aprova. Outra pessoa que cuida das empresas precisa aprovar.
                  </span>
                )}
              </div>
            )}
          </li>
        ))}
      {task && (
        <li className="contents">
          <Decision
            contract={c}
            amendment={task.amendment}
            kind={task.kind}
            onClose={() => setTask(null)}
            onDone={(message) => {
              setTask(null);
              onDone(message);
            }}
            onConflict={() => {
              setTask(null);
              onConflict();
            }}
          />
        </li>
      )}
    </ul>
  );
}

function Changes({ amendment: a }: { amendment: C.ContractAmendment }) {
  if (!a.terms.length && !a.prices.length) return null;
  return (
    <div className="space-y-2 rounded-lg bg-muted/60 p-3">
      <ul className="space-y-1.5">
        {a.terms.map((t) => (
          <li key={t.field} className="break-words">
            <span className="text-muted-foreground">{t.label}: </span>
            <Change before={t.before ?? "em branco"} after={t.after ?? "em branco"} />
          </li>
        ))}
        {a.prices.map((p, i) => (
          <li key={i} className="break-words">
            <span className="text-muted-foreground">
              {p.itemName}
              {p.unitName && `, ${p.unitName}`} ({C.CONTRACT_PRICE_KIND_LABELS[p.itemKind].toLowerCase()}):{" "}
            </span>
            {p.change === "added" ? (
              <strong className="font-semibold">incluído a {p.after && <Money value={p.after} />}</strong>
            ) : p.change === "removed" ? (
              <strong className="font-semibold">
                excluído
                {p.before && (
                  <>
                    {" "}
                    (era <Money value={p.before} />)
                  </>
                )}
              </strong>
            ) : (
              <Change
                before={p.before ? <Money value={p.before} /> : "—"}
                after={p.after ? <Money value={p.after} /> : "—"}
              />
            )}
          </li>
        ))}
      </ul>
      {a.keptPrices > 0 && (
        <p className="text-xs text-muted-foreground">
          {plural(a.keptPrices, "preço continua igual", "preços continuam iguais")}.
        </p>
      )}
    </div>
  );
}
export function Change({ before, after }: { before: React.ReactNode; after: React.ReactNode }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      <span className="text-muted-foreground line-through decoration-muted-foreground/60">
        <span className="sr-only">de </span>
        {before}
      </span>
      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <strong className="font-semibold">
        <span className="sr-only">para </span>
        {after}
      </strong>
    </span>
  );
}

function Decision({
  contract: c,
  amendment: a,
  kind,
  onClose,
  onDone,
  onConflict,
}: {
  contract: C.CompanyContract;
  amendment: C.ContractAmendment;
  kind: "approve" | "reject";
  onClose: () => void;
  onDone: (message: string) => void;
  onConflict: () => void;
}) {
  const { companies } = useCommerce();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const approve = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await withConflict(companies.approveAmendment(c.id, a.id, { version: c.version }), onConflict);
      onDone("Aditivo aprovado. A tabela nova já conta a partir da vigência dele.");
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={kind === "approve" ? "Aprovar aditivo" : "Recusar aditivo"}
      description={`Contrato nº ${c.number} · ${c.company.corporateName}`}
      onClose={onClose}
    >
      <Changes amendment={a} />
      {kind === "approve" ? (
        <>
          <p className="text-sm">
            As mudanças valem desde {shortDate(a.effectiveOn)}. As vendas já feitas continuam com o preço da época.
          </p>
          <SupplyError error={error} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              Voltar
            </Button>
            <Button loading={busy} onClick={() => void approve()}>
              Aprovar aditivo
            </Button>
          </div>
        </>
      ) : (
        <SupplyForm
          schema={C.ContractAmendmentRejectRequestSchema}
          defaults={{ version: c.version, reason: "" }}
          label="Recusar aditivo"
          savedMessage=""
          onSave={async (v) => {
            await withConflict(companies.rejectAmendment(c.id, a.id, v), onConflict);
            onDone("Aditivo recusado. O contrato continua como estava.");
          }}
        >
          <Field name="reason" label="Motivo" type="textarea" />
        </SupplyForm>
      )}
    </Modal>
  );
}
