-- ADR-0034: índice para a conferência da chave estrangeira na eliminação da rede: um dos dois ciclos de chaves estrangeiras, que a eliminação apaga num só comando.
-- Sem ele, apagar cada linha de cima leria a tabela de baixo inteira.
-- Sozinho no arquivo e CONCURRENTLY: o Prisma roda o arquivo de um comando só fora de transação, e o índice é
-- construído sem travar as gravações. Sem IF NOT EXISTS: se a construção falhar, a falha aparece nesta migração, e o
-- índice inválido que ela deixa é apagado (DROP INDEX CONCURRENTLY) antes do migrate resolve --rolled-back dela
-- (infra/production/README.md).
CREATE INDEX CONCURRENTLY "sale_refunds_payable_title_purge_idx" ON "sale_refunds" ("tenant_id", "payable_title_id")
  WHERE "payable_title_id" IS NOT NULL;
