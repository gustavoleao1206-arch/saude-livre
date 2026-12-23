"use client";
// O único ponto em que a Central usa os campos da RNDS (ADR-0068). A tela e as regras deles são da área de Envios: quando
// `ria-context.tsx` mudar, só este arquivo acompanha.
import { useState } from "react";
import * as C from "@sl/contracts";
import { RiaContextFields } from "../ria-context";

export function useRia() {
  const [group, setGroup] = useState("");
  const [maternal, setMaternal] = useState("");
  const parsed = C.RiaClinicalContextSchema.safeParse({ group, maternal });
  return {
    /** Ausente: a aplicação é gravada, e o contexto da RNDS fica pendente nos Envios. */
    value: parsed.success ? parsed.data : undefined,
    fields: <RiaContextFields group={group} maternal={maternal} setGroup={setGroup} setMaternal={setMaternal} />,
  };
}
