import { applyDecorators, HttpStatus, SerializeOptions } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { PROBLEM_CODES, type ProblemCode, ProblemSchema } from '@sl/contracts';
import type { z } from 'zod';

/**
 * Declara o esquema de resposta da rota (contrato de @sl/contracts):
 * - `@SerializeOptions({ schema })` — o `ResponseSerializerInterceptor` global valida a saída e
 *   descarta campos desconhecidos (um `return linhaDoBanco` não vaza hash, segredo ou token);
 * - `@ApiResponse({ standardSchema })` — documentação no OpenAPI.
 */
export function ResponseSchema(
  schema: z.ZodType,
  options: { status?: number; description: string },
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SerializeOptions({ schema }),
    ApiResponse({ status: options.status ?? HttpStatus.OK, description: options.description, standardSchema: schema }),
  );
}

const BY_CODE = new Map<string, (typeof PROBLEM_CODES)[number]>(PROBLEM_CODES.map((p) => [p.code, p]));

/**
 * Documenta as respostas de erro (`Problem`) de uma rota, agrupadas por status, listando os
 * códigos do catálogo que a rota pode devolver. O `Content-Type` real é
 * `application/problem+json` (o documento OpenAPI publica os dois tipos; ver bootstrap.ts).
 */
export function ApiProblems(...codes: ProblemCode[]): MethodDecorator & ClassDecorator {
  const byStatus = new Map<number, string[]>();
  for (const code of [...new Set(codes)]) {
    const entry = BY_CODE.get(code);
    if (!entry) continue;
    byStatus.set(entry.status, [...(byStatus.get(entry.status) ?? []), code]);
  }
  return applyDecorators(
    ...[...byStatus.entries()]
      .sort(([a], [b]) => a - b)
      .map(([status, list]) =>
        ApiResponse({
          status,
          description: `Problem (application/problem+json): ${list.map((c) => `\`${c}\``).join(', ')}`,
          standardSchema: ProblemSchema,
        }),
      ),
  );
}
