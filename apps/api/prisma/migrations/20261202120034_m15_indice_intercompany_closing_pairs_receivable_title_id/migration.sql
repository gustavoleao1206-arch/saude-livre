-- ADR-0034: índice para a conferência da chave estrangeira na eliminação da rede: uma chave estrangeira que aponta para uma tabela que cresce com o uso.
-- Sem ele, apagar cada linha de cima leria a tabela de baixo inteira.
-- Sozinho no arquivo e CONCURRENTLY: o Prisma roda o arquivo de um comando só fora de transação, e o índice é
-- construído sem travar as gravações. Se a construção falhar, o índice fica inválido: apague-o (DROP INDEX
-- CONCURRENTLY) antes de marcar a migração como desfeita (infra/production/README.md).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "intercompany_closing_pairs_receivable_title_id_purge_idx" ON "intercompany_closing_pairs" ("tenant_id", "receivable_title_id")
  WHERE "receivable_title_id" IS NOT NULL;
