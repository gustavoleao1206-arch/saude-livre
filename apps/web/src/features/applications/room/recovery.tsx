"use client";
// (ADR-0074) A gravação que ficou sem resposta. Antes de repetir, o sistema é perguntado sobre a dose; a dúvida sobrevive ao
// recarregar da página. No navegador ficam só identificadores e a hora do envio: nunca nome, vacina ou lote.
import { useMemo, useState, useSyncExternalStore } from "react";
import * as C from "@sl/contracts";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { useSession } from "@/lib/session/session-provider";
import { type DoseVisit, NOT_YOURS } from "../center/dose-panel";
import { dayAndHour, useCenter } from "../center/shared";
import { useCenterUrl, zoneOf } from "../center/url";

interface Pending {
  entitlementId: string;
  unitId: string;
  /** O último envio. */
  at: string;
  /** O primeiro envio: a dose foi administrada antes dele, e é essa a hora que o registro repetido propõe. */
  first?: string;
}
const changed = "vaccination-room-pending-changed";
const listen = (onChange: () => void) => {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
};
function parse(text: string): Pending[] {
  try {
    const list: unknown = JSON.parse(text || "[]");
    return Array.isArray(list) ? (list as Pending[]).filter((p) => p?.entitlementId && p.unitId && p.at) : [];
  } catch {
    return [];
  }
}
/** As gravações enviadas e ainda sem resposta, desta pessoa nesta aba. */
export function usePendingWrites() {
  const s = useSession();
  const key = `vaccination-room-pending.${s.tenant.id}.${s.user.id}`;
  const text = useSyncExternalStore(
    listen,
    () => {
      try {
        return sessionStorage.getItem(key) ?? "";
      } catch {
        return "";
      }
    },
    () => "",
  );
  return useMemo(() => {
    const save = (change: (list: Pending[]) => Pending[]) => {
      try {
        const next = change(parse(sessionStorage.getItem(key) ?? ""));
        if (next.length) sessionStorage.setItem(key, JSON.stringify(next));
        else sessionStorage.removeItem(key);
        window.dispatchEvent(new Event(changed));
      } catch {
        // Sem o armazenamento, a conferência continua valendo enquanto o painel está aberto.
      }
    };
    return {
      items: parse(text),
      add: (entitlementId: string, unitId: string) =>
        save((list) => {
          const before = list.find((p) => p.entitlementId === entitlementId);
          const at = new Date().toISOString();
          return [
            ...list.filter((p) => p.entitlementId !== entitlementId),
            { entitlementId, unitId, at, first: before ? (before.first ?? before.at) : at },
          ];
        }),
      remove: (entitlementId: string) => save((list) => list.filter((p) => p.entitlementId !== entitlementId)),
    };
  }, [key, text]);
}
/** A parte da conferência que registra o envio e pergunta o resultado. */
export function useRecovery(): DoseVisit["recovery"] {
  const { api, session } = useCenter();
  const { items, add, remove } = usePendingWrites();
  const unitId = session.activeUnitId!;
  return {
    sending: (id) => add(id, unitId),
    answered: remove,
    check: (id) => api.outcome(id, unitId),
    since: (id) => {
      const p = items.find((i) => i.entitlementId === id);
      return p ? (p.first ?? p.at) : null;
    },
  };
}

/** Cada envio tem a sua resposta: a de um envio anterior não vale para o que foi repetido depois. */
const sent = (p: Pending) => `${p.entitlementId}:${p.at}`;

/** A faixa que não deixa uma gravação sem resposta ser esquecida. `skip`: a dose que está aberta no painel cuida de si. */
export function PendingWrites({ skip }: { skip: string | null }) {
  const { items, remove } = usePendingWrites();
  const { api, session } = useCenter();
  const { params, update, go } = useCenterUrl();
  const [answers, setAnswers] = useState<Record<string, C.VaccinationDoseOutcome | "busy" | { error: unknown }>>({});
  const shown = items.filter((p) => p.entitlementId !== skip && session.units.some((u) => u.id === p.unitId));
  if (!shown.length) return null;
  const ask = async (p: Pending) => {
    setAnswers((a) => ({ ...a, [sent(p)]: "busy" }));
    const answer = await api.outcome(p.entitlementId, p.unitId).catch((error: unknown) => ({ error }));
    setAnswers((a) => ({ ...a, [sent(p)]: answer }));
  };
  return (
    <ul aria-label="Gravações sem resposta" className="space-y-2">
      {shown.map((p) => {
        const answer = answers[sent(p)];
        const zone = zoneOf(session, p.unitId);
        const known = typeof answer === "object" && "state" in answer ? answer : null;
        const failed = typeof answer === "object" && "error" in answer ? answer.error : undefined;
        const a = known?.application;
        return (
          <li
            key={p.entitlementId}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/50 bg-warning-soft p-3 text-sm text-warning"
          >
            <span className="flex min-w-0 flex-1 basis-72 gap-3">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span role="status">
                {!known && (
                  <>
                    <strong className="block font-semibold">
                      A gravação de {dayAndHour(p.at, zone)} ficou sem resposta.
                    </strong>
                    {failed !== undefined
                      ? `Ainda não dá para saber se ela entrou. ${problemMessage(failed)}`
                      : "Confira se ela entrou no sistema antes de registrar de novo. Não aplique outra dose."}
                  </>
                )}
                {known?.state === "applied" && (
                  <>
                    <strong className="block font-semibold">
                      {a && !a.mine ? "Outra pessoa registrou esta dose." : "A aplicação foi registrada."}
                    </strong>
                    {a
                      ? `Aplicada em ${dayAndHour(a.appliedAt, zone)}, lote ${a.lotNumber}, por ${a.vaccinatorName}.`
                      : "O registro é de uma unidade que você não acompanha."}
                    {a && !a.mine && ` ${NOT_YOURS}`}
                  </>
                )}
                {known?.state === "open" && (
                  <>
                    <strong className="block font-semibold">Essa gravação não entrou no sistema.</strong>
                    Se a dose já foi administrada, registre agora, com a hora em que ela foi aplicada. Não aplique outra
                    dose.
                  </>
                )}
                {known?.state === "closed" && (
                  <>
                    <strong className="block font-semibold">A dose não está mais em aberto.</strong>
                    Nenhuma aplicação válida foi encontrada para ela. Confira a pessoa no Histórico.
                  </>
                )}
              </span>
            </span>
            <span className="flex flex-wrap gap-2">
              {!known && (
                <Button size="sm" className="h-9" loading={answer === "busy"} onClick={() => void ask(p)}>
                  Conferir a gravação
                </Button>
              )}
              {known?.state === "open" && p.unitId === session.activeUnitId && (
                <Button
                  size="sm"
                  className="h-9"
                  onClick={() => {
                    // O aviso continua até a dose ter um registro: fechar a conferência sem gravar não o apaga.
                    const open = { entitlementId: p.entitlementId, atendimento: null };
                    if (params.get("aba") === "sala") update(open);
                    else go("sala", open);
                  }}
                >
                  Abrir a conferência
                </Button>
              )}
              {a && (
                <Button
                  size="sm"
                  className="h-9"
                  onClick={() => {
                    remove(p.entitlementId);
                    go("historico", { registro: a.id });
                  }}
                >
                  Ver registro
                </Button>
              )}
              {known && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9 bg-card text-foreground"
                  onClick={() => remove(p.entitlementId)}
                >
                  Entendi
                </Button>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
