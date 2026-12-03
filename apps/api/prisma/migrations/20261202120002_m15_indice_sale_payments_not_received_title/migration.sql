-- ADR-0034: índice para a conferência da chave estrangeira na eliminação da rede: um dos dois ciclos de chaves estrangeiras, que a eliminação apaga num só comando.
-- Sem ele, apagar cada linha de cima leria a tabela de baixo inteira.
-- Sozinho no arquivo e CONCURRENTLY: o Prisma roda o arquivo de um comando só fora de transação, e o índice é
-- construído sem travar as gravações. Se a construção falhar, o índice fica inválido: apague-o (DROP INDEX
-- CONCURRENTLY) antes de marcar a migração como desfeita (infra/production/README.md).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sale_payments_not_received_title_purge_idx" ON "sale_payments" ("tenant_id", "not_received_title_id")
  WHERE "not_received_title_id" IS NOT NULL;
