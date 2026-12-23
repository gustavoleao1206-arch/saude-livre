"use client";
// O único ponto em que a Central usa os campos da RNDS (ADR-0068). A tela e as regras deles são da área de Envios
// (ADR-0066): quando `ria-context.tsx` mudar, só este arquivo acompanha.
import type { ApplicationOptions } from "@sl/contracts";
import { RiaContextFields, useRiaContext } from "../ria-context";

/** `options`: o que a API já sabe da dose. O contato com hanseníase só na BCG, e a condição maternal que não se aplica. */
export function useRia(options: ApplicationOptions | null) {
  const context = useRiaContext(options?.ria?.leprosyContact, options?.ria?.maternalNotApplicable);
  return {
    /** Ausente: a aplicação é gravada, e o contexto da RNDS fica pendente nos Envios. */
    value: context.value,
    fields: <RiaContextFields {...context.fields} />,
  };
}
