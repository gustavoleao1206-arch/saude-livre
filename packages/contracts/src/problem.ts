import { z } from 'zod';
import { UuidSchema } from './common.js';
import { PatientDuplicateCandidateSchema } from './patients.js';
import { ProblemCodeSchema } from './problems.js';

/**
 * Erro padronizado (RFC 9457 — application/problem+json).
 *
 * - `code`: código estável do catálogo `PROBLEM_CODES` (problems.ts). Erros não mapeados saem
 *   como `internal_error` (500) e rota/registro inexistente como `resource.not_found` (404).
 * - `title`: a `message` do catálogo (pt-BR). `detail`: complemento específico (ex.: quando libera).
 * - `errors[].path`: caminho do campo com pontos, igual a `issue.path.join('.')` do Zod
 *   (ex.: `memberships.0.unitId`), para o formulário usar `setError` no campo certo.
 * - `retryAfterSeconds`: em `auth.rate_limited`, `auth.account_locked` e
 *   `patient.usage_limit_reached` (também no cabeçalho Retry-After).
 * - `existingId` (0.3.0): o cadastro que já tem o identificador, em `patient.cpf_duplicate`,
 *   `patient.cns_duplicate` e `patient.foreign_document_duplicate`.
 * - `duplicates` (0.3.0): os candidatos de `patient.possible_duplicate`.
 */
export const ProblemSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int().min(400).max(599),
    code: ProblemCodeSchema,
    detail: z.string().optional(),
    instance: z.string().optional(),
    retryAfterSeconds: z.number().int().min(0).optional(),
    errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    existingId: UuidSchema.optional(),
    duplicates: z.array(PatientDuplicateCandidateSchema).optional(),
  })
  .meta({ id: 'Problem' });
export type Problem = z.infer<typeof ProblemSchema>;
