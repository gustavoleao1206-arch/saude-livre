"use client";
import Link from "next/link";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { useCallback, useEffect, useState } from "react";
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
  const { api, unitId, timezone, session } = useCrm();
  const [remove, setRemove] = useState<C.CrmContact | null>(null);
  const [evaluatedAt, setEvaluatedAt] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setEvaluatedAt(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const canAt = (id: string, permission: C.PermissionCode) =>
    session.networkPermissions.includes(permission) ||
    (id === session.activeUnitId && session.permissions.includes(permission));
  function disabledReason(contact: C.CrmContact) {
    if (contact.voided) return "Registro já anulado.";
    if (!canAt(contact.unitId, "crm.contact")) return "Sem permissão para registrar contatos.";
    if (
      !canAt(contact.unitId, "crm.void") &&
      !(
        contact.created.userId === session.user.id &&
        evaluatedAt - Date.parse(contact.created.at) <= C.CRM_CONTACT_VOID_WINDOW_HOURS * 3600000
      )
    )
      return "Passadas 24 horas, ou num registro de outra pessoa, só o Gerente anula.";
    return null;
  }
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
            {contact.voided && (
              <div className="space-y-2">
                <Badge variant="secondary">Anulado</Badge>
                <p>{C.CRM_CONTACT_VOID_REASON_LABELS[contact.voided.reason]}</p>
                <p>
                  Anulado por {contact.voided.name} em {formatDateTimeIn(contact.voided.at, timezone)}
                </p>
              </div>
            )}
            <RecordActions
              label={`${contact.person.name} · ${formatDateTimeIn(contact.created.at, timezone)}`}
              items={[
                {
                  key: "delete",
                  label: "Excluir",
                  tone: "danger",
                  disabledReason: disabledReason(contact),
                  onSelect: () => setRemove(contact),
                },
              ]}
            />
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
      {remove && (
        <DeleteDialog
          effect="cancel"
          recordName="este registro de contato"
          title="Excluir este registro de contato?"
          description={`O registro fica no histórico, marcado como anulado, e a pessoa volta à lista se ainda tiver doses a oferecer.${remove.outcome === "opted_out" ? " A autorização retirada não volta: só o titular autoriza de novo." : ""}`}
          reason={{
            kind: "options",
            options: C.CRM_CONTACT_VOID_REASONS.map((value) => ({
              value,
              label: C.CRM_CONTACT_VOID_REASON_LABELS[value],
            })),
          }}
          onClose={() => setRemove(null)}
          onConfirm={async (reason) => {
            try {
              await api.voidContact(remove.id, { reason: C.CrmContactVoidReasonSchema.parse(reason) });
            } finally {
              state.reload();
            }
          }}
        />
      )}
      <PageState state={state} empty="Nenhum contato registrado para esta consulta." />
    </>
  );
}
