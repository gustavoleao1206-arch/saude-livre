-- ADR-0034: índice para a conferência da chave estrangeira na eliminação da rede: um dos dois ciclos de chaves estrangeiras, que a eliminação apaga num só comando.
-- Sem ele, apagar cada linha de cima leria a tabela de baixo inteira.
-- Sozinho no arquivo e CONCURRENTLY: o Prisma roda o arquivo de um comando só fora de transação, e o índice é
-- construído sem travar as gravações. Sem IF NOT EXISTS: se a construção falhar, a falha aparece nesta migração, e o
-- índice inválido que ela deixa é apagado (DROP INDEX CONCURRENTLY) antes do migrate resolve --rolled-back dela
-- (infra/production/README.md).
CREATE INDEX CONCURRENTLY "stock_receipts_reversal_request_purge_idx" ON "stock_receipts" ("tenant_id", "reversal_request_id")
  WHERE "reversal_request_id" IS NOT NULL;
