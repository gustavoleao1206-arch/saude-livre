-- ADR-0045 (etapa 1 do estoque inteligente, contratos 0.50.0): estoque ideal e máximo por unidade × vacina.
--
-- Só acrescenta duas colunas anuláveis e as regras de coerência. Os mínimos já gravados continuam iguais (ideal e
-- máximo ficam nulos = não definidos); nenhum saldo, lote ou movimento é tocado.
ALTER TABLE "stock_minimums"
  ADD COLUMN "ideal_doses" INTEGER,
  ADD COLUMN "max_doses" INTEGER;

ALTER TABLE "stock_minimums"
  ADD CONSTRAINT "stock_minimums_ideal_check" CHECK ("ideal_doses" IS NULL OR "ideal_doses" >= "min_doses"),
  ADD CONSTRAINT "stock_minimums_max_check" CHECK (
    "max_doses" IS NULL OR ("max_doses" >= "min_doses" AND ("ideal_doses" IS NULL OR "max_doses" >= "ideal_doses"))
  );
