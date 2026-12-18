// ARQUIVO SENSÍVEL (integração): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Parâmetros das fachadas de dados (C-11):
// - `queryOf`: filtros pelo esquema do contrato (mesma normalização da API), sem os vazios. Filtro
//   inválido vira `validation_failed` sem chamar a rede;
// - `pathId`: só um UUID entra no caminho. Fora do formato, não é registro de ninguém
//   (`resource.not_found`, sem chamar a API);
// - `unitHeaders`/`creationHeaders`: `X-Unit-Id` da unidade ativa da sessão e, nas criações, uma
//   `Idempotency-Key` nova a cada envio.
import * as C from "@sl/contracts";
import type { z } from "zod";
import { idempotencyKey } from "./idempotency";
import { ProblemError, problemFromCode } from "./problem";
import { parseInput } from "./response";

const present = (value: unknown) => value !== undefined && value !== null && value !== "";

export function queryOf<T extends z.ZodType>(schema: T, input: z.input<T>): z.output<T> {
  const raw = Object.fromEntries(Object.entries(input ?? {}).filter(([, value]) => present(value)));
  const parsed = parseInput(schema, raw as z.input<T>) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(parsed).filter(([, value]) => present(value))) as z.output<T>;
}

export function pathId(id: string): string {
  if (!C.UuidSchema.safeParse(id).success) throw new ProblemError(problemFromCode("resource.not_found"));
  return id;
}

export function unitHeaders(session: C.SessionContext): { "x-unit-id": string } {
  return { "x-unit-id": session.activeUnitId };
}

export function creationHeaders(session: C.SessionContext): { "x-unit-id": string; "Idempotency-Key": string } {
  return { ...unitHeaders(session), "Idempotency-Key": idempotencyKey() };
}
