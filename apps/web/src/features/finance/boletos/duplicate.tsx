"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFormState } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";

/**
 * (ADR-0071) A API procura a mesma compra antes de lançar outra. Quando acha, a pessoa abre a conta que já existe ou diz
 * que é outra compra; lançar de novo nunca é o caminho pronto. A confirmação vale para um envio só.
 */
export function useDuplicateCheck() {
  const accepted = useRef(false);
  const [found, setFound] = useState<{ readonly id: string | null } | null>(null);
  const guard = useCallback(async <T,>(send: (acknowledgeDuplicate: boolean) => Promise<T>): Promise<T> => {
    const acknowledged = accepted.current;
    accepted.current = false;
    setFound(null);
    try {
      return await send(acknowledged);
    } catch (e) {
      if (e instanceof ProblemError && e.code === "finance.possible_duplicate")
        setFound({ id: e.problem.existingId ?? null });
      throw e;
    }
  }, []);
  const accept = useCallback((yes: boolean) => {
    accepted.current = yes;
  }, []);
  return { found, guard, accept };
}

/** Fica dentro do formulário do lançamento: "É outra compra" envia os campos como estão agora. */
export function DuplicateNotice({
  check,
  onUse,
}: {
  check: ReturnType<typeof useDuplicateCheck>;
  /** Levar os boletos para a conta que já existe. */
  onUse?: (titleId: string) => void;
}) {
  const id = check.found?.id;
  const { accept } = check;
  // O envio terminou sem lançar (faltou um campo): a confirmação não fica guardada para o próximo.
  const { isSubmitting } = useFormState();
  useEffect(() => {
    if (!isSubmitting) accept(false);
  }, [isSubmitting, accept]);
  if (!check.found) return null;
  return (
    <section aria-label="Conta parecida" className="space-y-3 rounded-lg border border-warning/50 p-4 text-sm">
      <p>
        <strong className="font-semibold">Confira antes de lançar.</strong> Se for a mesma compra, use a conta que já
        existe: lançar outra soma a despesa duas vezes.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {id && onUse && (
          <Button type="button" className="h-auto min-h-10 whitespace-normal" onClick={() => onUse(id)}>
            Vincular à conta que já existe
          </Button>
        )}
        {id && (
          <Link
            className="inline-flex min-h-10 items-center text-link underline"
            href={`/financeiro/titulos/${id}`}
            target="_blank"
          >
            Ver a conta que já existe
          </Link>
        )}
        {/* Nunca é o botão de enviar do formulário: Enter num campo não pode lançar a compra outra vez. */}
        <Button
          type="button"
          variant="outline"
          className="h-auto min-h-10 whitespace-normal"
          onClick={(e) => {
            accept(true);
            e.currentTarget.form?.requestSubmit();
          }}
        >
          É outra compra: lançar mesmo assim
        </Button>
      </div>
    </section>
  );
}
