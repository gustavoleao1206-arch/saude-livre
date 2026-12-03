-- ADR-0034: índice para a conferência da chave estrangeira na eliminação da rede: um dos dois ciclos de chaves estrangeiras, que a eliminação apaga num só comando.
-- Sem ele, apagar cada linha de cima leria a tabela de baixo inteira.
-- Sozinho no arquivo e CONCURRENTLY: o Prisma roda o arquivo de um comando só fora de transação, e o índice é
-- construído sem travar as gravações. Se a construção falhar, o índice fica inválido: apague-o (DROP INDEX
-- CONCURRENTLY) antes de marcar a migração como desfeita (infra/production/README.md).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sale_payments_correction_request_purge_idx" ON "sale_payments" ("tenant_id", "correction_request_id")
  WHERE "correction_request_id" IS NOT NULL;
