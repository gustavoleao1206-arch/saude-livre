"use client";
import Link from "next/link";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { Badge } from "@/components/ui/badge";
import { formatDateTimeIn } from "@/lib/format";
import { CrmPage, PageState, useCrm, useCrmPages } from "./shared";
const contactKey = (contact: C.CrmContact) => contact.id;
export function CrmHistoryPage({ personId }: { personId?: string | string[] }) {
  const parsed = C.UuidSchema.safeParse(personId);
  return (
    <CrmPage title="Histórico de contatos">
      {personId !== undefined && !parsed.success ? (
        <p role="alert">
          O identificador da pessoa é inválido.{" "}
          <Link href="/crm/historico" className="underline">
            Ver todos os contatos
          </Link>
        </p>
      ) : (
        <History key={parsed.data ?? "all"} personId={parsed.data} />
      )}
    </CrmPage>
  );
}
function History({ personId }: { personId?: string }) {
  const { api, unitId, timezone } = useCrm();
  const state = useCrmPages<C.CrmContact, C.CrmContactPage>(
    useCallback((cursor?: string) => api.history({ unitId, personId, cursor }), [api, unitId, personId]),
    contactKey,
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <p>
          Do mais novo para o mais antigo.
          {personId ? " Filtrado pela pessoa selecionada." : " Todos os contatos da unidade."}
        </p>
        {personId && (
          <Link href="/crm/historico" className="underline focus-visible:outline-2 focus-visible:outline-ring">
            Ver todos os contatos
          </Link>
        )}
      </div>
      <ol aria-label="Contatos registrados" className="grid min-w-0 gap-4 xl:grid-cols-2">
        {state.page?.items.map((contact) => (
          <li key={contact.id} className="min-w-0 space-y-3 rounded-xl border bg-card p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <time dateTime={contact.created.at} className="text-sm text-muted-foreground">
                {formatDateTimeIn(contact.created.at, timezone)}
              </time>
              {contact.consentRevoked && (
                <Badge variant="secondary" className="h-auto whitespace-normal">
                  Autorização retirada
                </Badge>
              )}
            </div>
            <h2 className="font-semibold">{contact.person.name}</h2>
            <p className="text-sm">
              Quem foi contatado: {contact.contacted.name} · {C.CRM_CONTACT_RELATION_LABELS[contact.contacted.relation]}
            </p>
            <dl className="space-y-2 text-sm">
              <div>
                <dt className="text-muted-foreground">Lista</dt>
                <dd>{C.CRM_LIST_LABELS[contact.list]}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Canal</dt>
                <dd>{C.CONSENT_CHANNEL_LABELS[contact.channel]}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Resultado</dt>
                <dd>{C.CRM_CONTACT_OUTCOME_LABELS[contact.outcome]}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Vacinas de que se falou</dt>
                <dd>{contact.groups.map((group) => C.VACCINE_CARD_GROUP_LABELS[group]).join(" · ")}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ol>
      <PageState state={state} empty="Nenhum contato registrado para esta consulta." />
    </>
  );
}
