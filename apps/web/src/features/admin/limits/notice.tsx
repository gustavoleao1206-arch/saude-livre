"use client";
import type { LimitUsage, TenantLimits } from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import { useSaas, number } from "../brand/shared";
import { LoadState, useLoad } from "../components/shared";
export function LimitNotice({ usage, kind }: { usage: LimitUsage; kind: keyof TenantLimits }) {
  if (usage.max === null || (!usage.near && usage.remaining !== 0)) return null;
  return (
    <div role="status" className="rounded-lg border bg-muted/40 p-4 text-sm leading-relaxed">
      <p>
        A rede usa {number(usage.active)} de {number(usage.max)}{" "}
        {kind === "activeUsers" ? "usuários ativos" : "unidades ativas"}.
      </p>
      {usage.remaining === 0 && (
        <p>Criar ou reativar está bloqueado até liberar uma vaga ou falar com a equipe da plataforma.</p>
      )}
    </div>
  );
}
export function TenantLimitNotice({ kind }: { kind: keyof TenantLimits }) {
  const api = useSaas();
  const result = useLoad(api.limits);
  return (
    <>
      {result.error && <LoadState loading={false} error={result.error} retry={result.refresh} />}
      {!result.loading && !result.error && result.data && <LimitNotice usage={result.data[kind]} kind={kind} />}
    </>
  );
}
/** Preserva título e detalhe nos formulários existentes, que exibem problemMessage. */
export async function withLimitMessage<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    if (
      error instanceof ProblemError &&
      (error.code === "tenant.user_limit_reached" || error.code === "tenant.unit_limit_reached") &&
      error.problem.detail
    ) {
      throw new ProblemError({ ...error.problem, detail: `${error.problem.title} ${error.problem.detail}` });
    }
    throw error;
  }
}
