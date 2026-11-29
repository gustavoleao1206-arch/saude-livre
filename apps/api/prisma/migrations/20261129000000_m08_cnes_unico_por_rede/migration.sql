-- Envio ao DataSUS (RNDS), F1 (contratos 0.22.1; .ai/architecture/M08-datasus.md): o CNES identifica o
-- estabelecimento no Registro de Imunobiológico Administrado. Duas unidades ATIVAS da mesma rede não podem ter o mesmo
-- CNES (um erro de digitação mandaria as vacinas de uma unidade em nome da outra). A unidade desativada libera o
-- número; reativar com o CNES já em uso numa unidade ativa é recusado.
CREATE UNIQUE INDEX "units_tenant_id_cnes_active_key" ON "units" ("tenant_id", "cnes")
  WHERE "cnes" IS NOT NULL AND "status" = 'active';
