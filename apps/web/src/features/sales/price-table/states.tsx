"use client";
import { RotateCw } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";

/** A falha da consulta, com o motivo da API e o botão de tentar de novo. Os dados já na tela continuam. */
export function LoadProblem({ error, reload, what }: { error?: unknown; reload: () => void; what: string }) {
  if (!error) return null;
  const code = error instanceof ProblemError ? error.code : "internal_error";
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger"
    >
      <p className="min-w-0 flex-1">
        Não foi possível carregar {what}. {C.problemCodeInfo(code).message}
        {error instanceof ProblemError && error.problem.detail ? ` ${error.problem.detail}` : ""}
      </p>
      <Button variant="outline" size="sm" onClick={reload}>
        <RotateCw aria-hidden />
        Tentar novamente
      </Button>
    </div>
  );
}
