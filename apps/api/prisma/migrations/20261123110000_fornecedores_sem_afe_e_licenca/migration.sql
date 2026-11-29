-- Fornecedores sem AFE e sem licença sanitária (contratos 0.13.1).
--
-- Pedido do proprietário em 23/11/2026: "No cadastro de fornecedores pode excluir: Número da AFE,
-- Número da licença sanitária e a validade da licença". Com isso, a decisão 5 do M03/M04 fica revogada:
-- a licença não recusa mais o pedido nem põe o recebimento em quarentena.
--
-- Os recebimentos antigos continuam com `stock_receipts.quarantine`, e os bloqueios com a origem
-- `quarantine` (histórico; os livros-razão só recebem inclusão). Os grants de `suppliers` são por
-- tabela: nada a refazer. O histórico de auditoria guarda os valores antigos, mascarados como antes.

ALTER TABLE "suppliers"
  DROP COLUMN "afe_number",
  DROP COLUMN "license_number",
  DROP COLUMN "license_valid_until";
