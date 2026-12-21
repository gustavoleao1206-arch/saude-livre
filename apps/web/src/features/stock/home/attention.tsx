"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronDown, ChevronRight, ClipboardList, PackageOpen, TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { count, focusClass } from "../center/common";
import { priorityURL, unitName } from "../workspace/model";
import type { Issue } from "../workspace/priorities";
import { useStock } from "../shared";
import { tones } from "./flags";
import type { Tone } from "./model";

/** O link da conferência em andamento. O id não é dado pessoal, e a API confere o acesso ao abrir. */
export const draftHref = (id: string) => `/estoque/recebimentos/novo?conferencia=${id}&passo=itens`;
const SHOWN = 2;

export interface DraftsState {
  items: C.StockReceiptDraftSummary[];
  loading: boolean;
  error?: unknown;
  reload: () => void;
}

/**
 * O que pede uma ação agora: a nota em conferência (que ainda não é saldo), o cadastro pendente do saldo inicial (que é
 * outra coisa) e, recolhidos, os demais avisos.
 */
export function Attention({
  w,
  drafts,
  issues,
  unit,
}: {
  w: C.StockWorkspace;
  drafts: DraftsState;
  issues: Issue[];
  unit?: string;
}) {
  const { can, unitId } = useStock();
  const pending = issues.filter((i) => i.kind === "registration_pending");
  const others = issues.filter((i) => i.kind !== "registration_pending");
  const critical = others.filter((i) => i.priority === "critical").length;
  if (!drafts.items.length && !drafts.error && !issues.length) return null;
  return (
    <section aria-label="Precisa de atenção" className="space-y-2">
      {drafts.error ? (
        <Row
          Icon={PackageOpen}
          tone="warning"
          title="Não foi possível consultar as notas em conferência"
          detail={problemMessage(drafts.error)}
          action={
            <Button variant="outline" size="sm" onClick={drafts.reload}>
              Tentar de novo
            </Button>
          }
        />
      ) : null}
      {drafts.items.slice(0, SHOWN).map((d) => (
        <Row
          key={d.id}
          Icon={PackageOpen}
          tone="info"
          title={`${d.invoiceNumber === null ? "Nota sem número" : `NF ${String(d.invoiceNumber)}`} em conferência${d.supplierName ? ` · ${d.supplierName}` : ""}`}
          detail={
            <>
              {d.pendingCount > 0
                ? `${count(d.pendingCount, "item com pendência", "itens com pendência")} de ${String(d.itemCount)}`
                : `${count(d.itemCount, "item conferido", "itens conferidos")}, falta confirmar`}
              {(!unit || d.unitId !== unitId) && ` · ${unitName(w, d.unitId)}`}
              {" · ainda não entrou no saldo"}
            </>
          }
          action={
            !d.canResume ? (
              <span className="text-sm text-muted-foreground">Com {d.started.name ?? "outra pessoa"}</span>
            ) : d.unitId === unitId ? (
              <Button asChild size="sm">
                <Link href={draftHref(d.id)}>Continuar conferência</Link>
              </Button>
            ) : (
              <span className="text-sm text-muted-foreground">Selecione a unidade para continuar</span>
            )
          }
        />
      ))}
      {drafts.items.length > SHOWN && (
        <p className="px-1 text-sm">
          {can("stock.receive") ? (
            <Link className="font-medium text-link hover:underline" href="/estoque/recebimentos/novo">
              Ver as {drafts.items.length} notas em conferência
            </Link>
          ) : (
            `Mais ${count(drafts.items.length - SHOWN, "nota em conferência", "notas em conferência")}`
          )}
        </p>
      )}
      {pending.map((g) => {
        const doses = g.items.reduce((n, i) => n + (i.doses ?? 0), 0);
        const vaccines = new Set(g.items.map((i) => i.vaccine)).size;
        const edit = g.unit === unitId && can("stock.receive");
        return (
          <Row
            key={g.key}
            Icon={ClipboardList}
            tone={g.priority === "critical" ? "danger" : "warning"}
            title="Cadastro pendente do saldo inicial"
            detail={`${count(vaccines, "vacina", "vacinas")} · ${count(doses, "dose fora do disponível", "doses fora do disponível")}${unit || !g.unit ? "" : ` · ${unitName(w, g.unit)}`}`}
            action={
              <Button asChild variant="outline" size="sm">
                <Link href={edit ? priorityURL(g.unit!) : `/estoque/cadastro-pendente?unidade=${g.unit ?? "0"}`}>
                  {edit ? "Regularizar" : "Ver"}
                </Link>
              </Button>
            }
          />
        );
      })}
      {others.length > 0 && (
        <details className="group rounded-xl border bg-card">
          <summary
            className={`flex cursor-pointer list-none items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold sm:px-4 ${focusClass}`}
          >
            <span
              className={`grid size-8 shrink-0 place-items-center rounded-lg ${tones[critical ? "danger" : "warning"]}`}
            >
              <TriangleAlert className="size-4" aria-hidden="true" />
            </span>
            <span className="flex-1">
              {count(others.length, "aviso", "avisos")}
              {critical > 0 && ` · ${count(critical, "crítico", "críticos")}`}
            </span>
            <ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
          </summary>
          <ul className="divide-y border-t">
            {others.map((g) => (
              <li key={g.key}>
                <Link
                  href={g.items[0]!.href}
                  className={`flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-muted ${focusClass}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{issueTitle(g)}</span>
                    <span className="text-muted-foreground">
                      {" · "}
                      {count(g.items.length, "registro", "registros")}
                      {!unit && g.unit && ` · ${unitName(w, g.unit)}`}
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground">{C.STOCK_ALERT_PRIORITY_LABELS[g.priority]}</span>
                  <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
const issueTitle = (g: Issue) => (g.kind === "cost" ? "Custo não informado" : C.STOCK_ALERT_KIND_LABELS[g.kind]);

function Row({
  Icon,
  tone,
  title,
  detail,
  action,
}: {
  Icon: typeof PackageOpen;
  tone: Tone;
  title: string;
  detail: ReactNode;
  action: ReactNode;
}) {
  return (
    <article className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card px-3 py-2 sm:px-4">
      <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${tones[tone]}`}>
        <Icon className="size-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      {action}
    </article>
  );
}
