"use client";

import { useId, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { useSession } from "@/lib/session/session-provider";
import { dateTime, useAdmin } from "./shared";
import { addressLine } from "./organization-address";

const date = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`))
    : "Não informada";

export function ReceitaCard({
  entity,
  onUpdated,
}: {
  entity: C.LegalEntity;
  onUpdated: (entity: C.LegalEntity) => void;
}) {
  const api = useAdmin();
  const session = useSession();
  const headingId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; retry: boolean }>();
  const [success, setSuccess] = useState(false);
  const allowed = session.networkPermissions.includes("admin.units.manage");
  const card = entity.receita;

  async function refresh() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setSuccess(false);
    try {
      onUpdated(await api.refreshLegalEntityFromReceita(entity.id));
      setSuccess(true);
    } catch (cause) {
      setError({
        message: cause instanceof ProblemError ? C.problemCodeInfo(cause.code).message : problemMessage(cause),
        retry: cause instanceof ProblemError && cause.code === "legal_entity.receita_unavailable",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={headingId} className="space-y-4 rounded-lg border p-4 text-sm">
      <h3 id={headingId} className="font-semibold">
        Cartão CNPJ (Receita Federal)
      </h3>
      {card ? (
        <>
          {card.source === "simulated" && (
            <p className="rounded-md border border-warning bg-muted p-3 font-medium">
              Consulta simulada: sem valor oficial.
            </p>
          )}
          <dl className="space-y-3 break-words">
            <div>
              <dt className="font-medium">Endereço na Receita</dt>
              <dd>{addressLine(card.address)}</dd>
            </div>
            <div>
              <dt className="font-medium">Atividade principal</dt>
              <dd>
                {card.mainCnae ? `${C.formatCnae(card.mainCnae.code)} · ${card.mainCnae.description}` : "Não informada"}
              </dd>
            </div>
            <div>
              <dt className="font-medium">Atividades secundárias</dt>
              <dd>
                {card.secondaryCnaes.length ? (
                  <ul className="list-disc space-y-1 pl-5">
                    {card.secondaryCnaes.map((cnae, index) => (
                      <li key={`${cnae.code}-${index}`}>
                        {C.formatCnae(cnae.code)} · {cnae.description}
                      </li>
                    ))}
                  </ul>
                ) : (
                  "Não informadas"
                )}
              </dd>
            </div>
            <div>
              <dt className="font-medium">Situação na Receita</dt>
              <dd>
                {card.status ?? "Não informada"} · {date(card.statusDate)}
              </dd>
            </div>
            <div>
              <dt className="font-medium">Data de abertura</dt>
              <dd>{date(card.openedOn)}</dd>
            </div>
            <div>
              <dt className="font-medium">Natureza jurídica</dt>
              <dd>{card.legalNature ?? "Não informada"}</dd>
            </div>
            <div>
              <dt className="font-medium">Porte</dt>
              <dd>{card.size ?? "Não informado"}</dd>
            </div>
          </dl>
          <p>
            Consultado em {dateTime(card.checkedAt)} · {C.CNPJ_LOOKUP_SOURCE_LABELS[card.source]}
          </p>
        </>
      ) : (
        <p>Ainda não consultado na Receita.</p>
      )}
      {error && (
        <div role="alert" className="space-y-2 rounded-md border p-3">
          <p>{error.message}</p>
          <p>O cadastro não mudou.</p>
          {error.retry && allowed && (
            <Button type="button" variant="outline" disabled={busy} onClick={refresh}>
              Tentar de novo
            </Button>
          )}
        </div>
      )}
      {allowed && (
        <Button type="button" variant="outline" disabled={busy} onClick={refresh}>
          Atualizar pela Receita
        </Button>
      )}
      <p role="status" aria-live="polite">
        {busy ? "Consultando a Receita…" : success ? "Cartão atualizado pela Receita." : ""}
      </p>
    </section>
  );
}
