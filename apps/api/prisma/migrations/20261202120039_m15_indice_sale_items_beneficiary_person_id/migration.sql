-- ADR-0034: índice para a conferência da chave estrangeira na eliminação da rede: uma chave estrangeira que aponta para uma tabela que cresce com o uso.
-- Sem ele, apagar cada linha de cima leria a tabela de baixo inteira.
-- Sozinho no arquivo e CONCURRENTLY: o Prisma roda o arquivo de um comando só fora de transação, e o índice é
-- construído sem travar as gravações. Se a construção falhar, o índice fica inválido: apague-o (DROP INDEX
-- CONCURRENTLY) antes de marcar a migração como desfeita (infra/production/README.md).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sale_items_beneficiary_person_id_purge_idx" ON "sale_items" ("tenant_id", "beneficiary_person_id")
  WHERE "beneficiary_person_id" IS NOT NULL;
