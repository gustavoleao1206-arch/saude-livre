// ARQUIVO SENSÍVEL (integração): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// - `parseInput`: corpo da requisição pelo esquema do contrato (padrões e normalização iguais aos da
//   API); dado inválido vira `validation_failed` com os erros por campo, sem chamar a rede.
// - `parseData`: corpo de sucesso validado pelo esquema de resposta. A API já serializa pelo mesmo
//   esquema; conferir aqui também protege as telas de uma resposta inesperada (vira `internal_error`).
import type { z } from "zod";
import { ProblemError, problemFromCode } from "./problem";

export function parseInput<T extends z.ZodType>(schema: T, input: z.input<T>): z.output<T> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new ProblemError(
    problemFromCode("validation_failed", {
      errors: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    }),
  );
}

export function parseData<T extends z.ZodType>(schema: T, result: { data?: unknown }): z.output<T> {
  const parsed = schema.safeParse(result.data);
  if (!parsed.success) throw new ProblemError(problemFromCode("internal_error"));
  return parsed.data;
}
