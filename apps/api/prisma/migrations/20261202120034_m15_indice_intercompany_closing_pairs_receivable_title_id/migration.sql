-- ADR-0034: índice para a conferência da chave estrangeira na eliminação da rede: uma chave estrangeira que aponta para uma tabela que cresce com o uso.
-- Sem ele, apagar cada linha de cima leria a tabela de baixo inteira.
-- Sozinho no arquivo e CONCURRENTLY: o Prisma roda o arquivo de um comando só fora de transação, e o índice é
-- construído sem travar as gravações. Sem IF NOT EXISTS: se a construção falhar, a falha aparece nesta migração, e o
-- índice inválido que ela deixa é apagado (DROP INDEX CONCURRENTLY) antes do migrate resolve --rolled-back dela
-- (infra/production/README.md).
CREATE INDEX CONCURRENTLY "intercompany_closing_pairs_receivable_title_id_purge_idx" ON "intercompany_closing_pairs" ("tenant_id", "receivable_title_id")
  WHERE "receivable_title_id" IS NOT NULL;
