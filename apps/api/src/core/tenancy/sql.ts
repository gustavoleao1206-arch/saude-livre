import { Prisma } from '../../generated/prisma/client.js';

/**
 * Fragmentos SQL parametrizados (o `Prisma.sql`) para as consultas montadas em partes, como as dos relatórios do M12
 * (ADR-0021). Só monta o texto com os parâmetros; quem executa continua sendo a transação do `TenantDb` (ADR-0004),
 * com o `app.tenant_id` e a RLS. O `Prisma.raw` (texto sem escape) fica de fora de propósito.
 */
export type Sql = Prisma.Sql;
export const sql: (strings: readonly string[], ...values: unknown[]) => Sql = Prisma.sql;
