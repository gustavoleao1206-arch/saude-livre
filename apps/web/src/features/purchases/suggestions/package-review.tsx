"use client";

import Link from "next/link";
import { useCallback, useMemo } from "react";
import * as C from "@sl/contracts";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { dateLabel, useLoad } from "@/features/purchases/shared";
import { createPackagesData } from "@/features/packages/data";
import { canReadPackageDemand } from "@/features/packages/area-memory";

type Input = { vaccineId: string; unitId: string; from: string; to: string };

/** A URL só transporta filtros. O servidor recalcula a falta da unidade ativa e confere as permissões. */
export function PackageReview(input: Input) {
  const session = useSession();
  if (
    session.activeUnitId !== input.unitId ||
    !session.permissions.includes("purchases.write") ||
    !canReadPackageDemand(session.permissions)
  )
    return null;
  const parsed = C.PackageDemandQuerySchema.safeParse(input);
  if (
    !parsed.success ||
    input.to < input.from ||
    (Date.parse(input.to) - Date.parse(input.from)) / 86400000 >= C.PACKAGE_REPORT_MAX_DAYS
  )
    return <p role="alert">Período ou vacina inválidos. Reabra a demanda em Pacotes.</p>;
  return <Review {...input} />;
}

function Review({ unitId, vaccineId, from, to }: Input) {
  const session = useSession();
  const api = useMemo(() => createPackagesData(session), [session]);
  const state = useLoad(
    useCallback(() => api.demand({ unitId, vaccineId, from, to }), [api, unitId, from, to, vaccineId]),
  );
  if (state.error)
    return (
      <p role="alert">
        Não foi possível revalidar a demanda da agenda.{" "}
        <Button variant="link" onClick={state.reload}>
          Tentar novamente
        </Button>
      </p>
    );
  if (!state.data || state.loading) return <p role="status">Revalidando a demanda de Pacotes…</p>;
  const row = state.data.items.find((v) => v.vaccineId === vaccineId);
  const current = row?.coverage?.units.find((unit) => unit.unitId === unitId);
  return (
    <section aria-label="Demanda de pacotes" className="space-y-2 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <CalendarClock className="size-4" aria-hidden="true" />
          Demanda de pacotes e avulsas
        </h2>
        <Link
          href="/pacotes/demanda"
          prefetch={false}
          className="inline-flex min-h-10 items-center text-link underline"
        >
          Voltar à demanda
        </Link>
      </div>
      <p>
        {row?.vaccineName} · {dateLabel(from)} a {dateLabel(to)}
      </p>
      {current?.missing ? (
        <div className="space-y-1">
          <p>
            <strong>
              Falta para a agenda de {current.missing} {current.missing === 1 ? "dose" : "doses"}
            </strong>
            {current.firstShortage && ` a partir de ${dateLabel(current.firstShortage)}`}. Com os pedidos enviados em
            dia, a projeção é de {current.projectedMissing} {current.projectedMissing === 1 ? "dose" : "doses"} sem
            cobertura.
          </p>
          <p>
            O cálculo de Compras também considera consumo, mínimos, pedidos e excedentes da rede. Confira a chegada
            antes da primeira falta. Não some a demanda da agenda à sugestão.
          </p>
        </div>
      ) : row && current ? (
        <p role="status">A agenda já está coberta na consulta atual. Revise a necessidade antes de prosseguir.</p>
      ) : (
        <p role="status">
          A vacina ou a memória de cálculo não está disponível no período. Confira a demanda antes de preparar um
          pedido.
        </p>
      )}
      <Button size="sm" variant="outline" onClick={state.reload}>
        Atualizar demanda
      </Button>
    </section>
  );
}
