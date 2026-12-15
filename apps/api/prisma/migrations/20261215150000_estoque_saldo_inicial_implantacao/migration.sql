-- ADR-0045, adendo de 15/12/2026: o saldo inicial na implantação.
-- Decisão do proprietário: "ESTAMOS EM IMPLANTACAO NAO PRECISA DE APROVACAO NESTE MOMENTO".
--
-- Quem pediu continua sem decidir o próprio pedido, salvo no saldo inicial (`opening`) e no completar do cadastro
-- pendente dele (`pending_completion`). A API só deixa quando quem pediu é o administrador da rede e ninguém mais pode
-- aprovar o estoque da unidade (`stock-onboarding.ts`); o banco só abre a regra para esses dois tipos.
-- Nenhum dado muda: as linhas que já existem continuam valendo (a regra nova é mais larga que a antiga).
ALTER TABLE "stock_requests" DROP CONSTRAINT "stock_requests_decision_check";
ALTER TABLE "stock_requests" ADD CONSTRAINT "stock_requests_decision_check" CHECK (
  ("status" = 'pending') = ("decided_at" IS NULL)
  AND ("decided_at" IS NULL) = ("decided_by" IS NULL)
  AND ("status" <> 'rejected' OR "decision_reason" IS NOT NULL)
  AND ("decided_by" IS NULL OR "decided_by" <> "requested_by" OR "kind" IN ('opening', 'pending_completion')));
