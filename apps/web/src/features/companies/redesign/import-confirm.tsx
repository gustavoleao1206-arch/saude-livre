"use client";
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { plural } from "@/features/finance/workspace/ui";
import { Modal, SupplyError } from "@/features/sales/shared";
import { Change } from "./amendments";
import type { ReviewTools } from "./import-field";

/** A última etapa: o que vai ser criado, vinculado e mudado, e o que ainda falta decidir. */
export function ConfirmImport({
  data: d,
  names,
  onClose,
  onGo,
  onConfirm,
}: {
  data: C.ContractImport;
  names: ReviewTools["names"];
  onClose: () => void;
  /** Leva à pendência. */
  onGo: (target: string) => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const { plan, blockers } = d;
  const value = (key: C.ImportFieldKey) => d.fields.find((f) => f.key === key)?.value ?? null;
  const company = d.company?.corporateName ?? value("corporateName") ?? "Empresa sem nome";
  const ready = blockers.length === 0;
  const p = plan.prices;
  const prices = [
    p.added > 0 && plural(p.added, "preço incluído", "preços incluídos"),
    p.changed > 0 && plural(p.changed, "alterado", "alterados"),
    p.removed > 0 && plural(p.removed, "excluído", "excluídos"),
    p.same > 0 && plural(p.same, "continua igual", "continuam iguais"),
  ].filter(Boolean);
  const confirm = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onConfirm();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={ready ? "Confirmar cadastro" : "Falta resolver antes de confirmar"}
      description={d.title}
      onClose={onClose}
    >
      {ready ? (
        <dl className="divide-y rounded-lg border text-sm">
          <Item label="Empresa">
            {plan.company === "create" && <p>Cadastrar {company} como empresa nova.</p>}
            {plan.company === "link" && <p>Vincular a {company}, sem mudar o cadastro.</p>}
            {plan.company === "update" && <p>Vincular a {company} e atualizar o cadastro:</p>}
            {plan.company === "none" && <p>{d.contract?.companyName ?? company}, sem mudar o cadastro.</p>}
            <Changes items={plan.company === "update" ? plan.companyChanges : []} names={names} />
          </Item>
          <Item label="Contrato">
            {plan.contract === "create" ? (
              <p>
                Criar o contrato como rascunho. Os preços só valem depois que outra pessoa que cuida das empresas
                ativar.
              </p>
            ) : (
              <p>
                Lançar o aditivo no contrato nº {d.contract?.number}. Ele só vale depois que outra pessoa que cuida das
                empresas aprovar.
              </p>
            )}
            <Changes items={plan.termChanges} names={names} />
          </Item>
          <Item label="Preços">
            <p>{prices.length ? `${prices.join(", ")}.` : "Nenhum preço. Inclua ao menos um antes de ativar."}</p>
          </Item>
          <Item label="Documentos">
            <p>{plural(d.documents.length, "PDF guardado", "PDFs guardados")} na ficha, com esta conferência.</p>
          </Item>
        </dl>
      ) : (
        <ul className="divide-y rounded-lg border text-sm">
          {blockers.map((b, i) => (
            <li key={i}>
              <button
                type="button"
                onClick={() => onGo(b.target)}
                className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 break-words">{b.message}</span>
                <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {ready && d.summary.toReview > 0 && (
        <p className="text-sm text-warning">
          {plural(d.summary.toReview, "ponto marcado", "pontos marcados")} para revisar. Não impede de confirmar, mas
          vale conferir antes.
        </p>
      )}
      {ready && (
        <p className="text-xs text-muted-foreground">
          Nada é lançado no caixa, no estoque, nas contas a receber nem nas notas.
        </p>
      )}
      <SupplyError error={error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Voltar
        </Button>
        {ready && (
          <Button loading={busy} onClick={() => void confirm()}>
            Confirmar cadastro
          </Button>
        )}
      </div>
    </Modal>
  );
}
function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-1 p-3 sm:grid-cols-[7rem_minmax(0,1fr)]">
      <dt className="font-medium text-muted-foreground">{label}</dt>
      <dd className="min-w-0 space-y-1.5 break-words">{children}</dd>
    </div>
  );
}
function Changes({ items, names }: { items: C.ContractImport["plan"]["termChanges"]; names: ReviewTools["names"] }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-1">
      {items.map((c) => (
        <li key={c.key} className="break-words">
          <span className="text-muted-foreground">{C.importFieldInfo(c.key).label}: </span>
          <Change
            before={C.importFieldText(c.key, c.before, names) ?? "em branco"}
            after={C.importFieldText(c.key, c.after, names) ?? "em branco"}
          />
        </li>
      ))}
    </ul>
  );
}
