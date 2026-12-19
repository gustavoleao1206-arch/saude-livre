-- ADR-0056 (Lucro Real, etapa 5): os fatos dos outros módulos viram débito e crédito.
--
-- Cada visão devolve linhas (tipo, origem, dia, CNPJ, unidade, regra, valor): positivo é débito, negativo é crédito. As
-- linhas de um mesmo (tipo, origem, CNPJ) têm um dia só e somam zero. Nada aqui grava: quem grava é a accounting_close, no
-- fechamento. Nenhum texto traz paciente nem cliente pessoa física.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- =====================================================================
-- 1. As regras: de cada chave para a conta contábil
--    `<chave>`            a conta do plano com essa chave;
--    `category:<id>`      a conta da categoria financeira (a dela, a da mãe, ou o padrão);
--    `payable:<id>`       o passivo da categoria: salários, tributos ou fornecedores;
--    `finance:<id>`       a conta do caixa, do cofre ou do banco.
-- =====================================================================
CREATE VIEW "accounting_rules" WITH (security_invoker = true) AS
  WITH category AS (
    SELECT c."tenant_id", c."id", coalesce(own."account_id", up."account_id", d."id") AS account_id,
           CASE WHEN own."account_id" IS NOT NULL THEN own."cost_center_id" ELSE up."cost_center_id" END AS cost_center_id
      FROM "finance_categories" c
      LEFT JOIN "finance_categories" p ON p."tenant_id" = c."tenant_id" AND p."id" = c."parent_id"
      LEFT JOIN "accounting_mappings" own ON own."tenant_id" = c."tenant_id" AND own."category_id" = c."id"
      LEFT JOIN "accounting_mappings" up ON up."tenant_id" = p."tenant_id" AND up."category_id" = p."id"
      JOIN "accounting_accounts" d ON d."tenant_id" = c."tenant_id" AND d."system_key" =
        CASE coalesce(c."system_key", p."system_key")
          WHEN 'sale_vaccines' THEN 'revenue_private'
          WHEN 'sale_services' THEN 'revenue_services'
          WHEN 'acquirer_adjustment' THEN 'other_income'
          WHEN 'other_income' THEN 'other_income'
          WHEN 'intercompany_income' THEN 'internal_transfers'
          WHEN 'intercompany_expense' THEN 'internal_transfers'
          WHEN 'card_fees' THEN 'card_fees'
          WHEN 'vaccine_purchases' THEN 'goods_received'
          WHEN 'customer_refunds' THEN 'sales_returns'
          WHEN 'cash_difference' THEN 'cash_difference'
          WHEN 'cash_expenses' THEN 'petty_expenses'
          WHEN 'withheld_taxes' THEN 'tax_other'
          ELSE CASE c."direction" WHEN 'income' THEN 'income_unclassified' ELSE 'expense_unclassified' END
        END
  )
  SELECT a."tenant_id", a."system_key" AS rule, a."id" AS account_id, NULL::uuid AS cost_center_id, a."section"
    FROM "accounting_accounts" a WHERE a."postable" AND a."system_key" IS NOT NULL
  UNION ALL
  SELECT c."tenant_id", 'category:' || c."id", a."id", c.cost_center_id, a."section"
    FROM category c JOIN "accounting_accounts" a ON a."tenant_id" = c."tenant_id" AND a."id" = c.account_id
  UNION ALL
  SELECT c."tenant_id", 'payable:' || c."id", l."id", NULL, l."section"
    FROM category c
    JOIN "accounting_accounts" a ON a."tenant_id" = c."tenant_id" AND a."id" = c.account_id
    LEFT JOIN "accounting_accounts" g ON g."tenant_id" = a."tenant_id" AND g."id" = a."parent_id"
    JOIN "accounting_accounts" l ON l."tenant_id" = c."tenant_id" AND l."system_key" = CASE
      WHEN g."system_key" IN ('group_payroll', 'group_payroll_nursing') THEN 'payroll_payable'
      WHEN g."system_key" IN ('group_taxes', 'group_income_tax') AND a."system_key" IS DISTINCT FROM 'sales_returns'
        THEN 'taxes_payable'
      WHEN a."system_key" = 'tax_other' THEN 'taxes_payable'
      ELSE 'suppliers' END
  UNION ALL
  SELECT f."tenant_id", 'finance:' || f."id", a."id", NULL, a."section"
    FROM "finance_accounts" f
    LEFT JOIN "accounting_mappings" m ON m."tenant_id" = f."tenant_id" AND m."finance_account_id" = f."id"
    JOIN "accounting_accounts" d ON d."tenant_id" = f."tenant_id" AND d."system_key" =
      CASE f."kind" WHEN 'bank' THEN 'bank' WHEN 'transit' THEN 'cash_in_transit' ELSE 'cash' END
    JOIN "accounting_accounts" a ON a."tenant_id" = f."tenant_id" AND a."id" = coalesce(m."account_id", d."id");

-- =====================================================================
-- 2. Vendas: o que o cliente pagou, recebeu de volta e já foi aplicado. O saldo da venda corre no tempo: positivo é
--    adiantamento de clientes; negativo, clientes a receber.
-- =====================================================================
CREATE VIEW "accounting_sale_facts" WITH (security_invoker = true) AS
  WITH event AS (
    SELECT v.*, v."received" - v."returned" - v."recognized" AS delta,
           sum(v."received" - v."returned" - v."recognized") OVER (
             PARTITION BY v."tenant_id", v."sale_id"
             ORDER BY v."occurred_on", v."received" - v."returned" - v."recognized" DESC, v."kind", v."ref_id"
             ROWS UNBOUNDED PRECEDING) AS balance
      FROM "sale_customer_events" v
  ), note AS (
    -- Só nota de verdade entra no documento do lançamento.
    SELECT d."tenant_id", d."sale_id", d."entitlement_id", max(d."number") AS number
      FROM "fiscal_documents" d
     WHERE d."status" = 'authorized' AND d."environment" = 'production'
     GROUP BY d."tenant_id", d."sale_id", d."entitlement_id"
  ), row AS (
    SELECT e."tenant_id", e."ref_id", e."kind", e."occurred_on", e."legal_entity_id", e."unit_id", e.delta, e.balance,
           e.balance - e.delta AS before, s."number", s."billing",
           CASE
             WHEN e."kind" = 'revenue' THEN CASE
               WHEN s."customer_kind" = 'company' THEN 'revenue_companies'
               WHEN r."kind" = 'service_sold' THEN 'revenue_services'
               WHEN i."item_kind" = 'package' THEN 'revenue_packages'
               ELSE 'revenue_private' END
             WHEN e."kind" IN ('refund', 'refund_undone') THEN 'refunds_payable'
             -- A baixa da fatura: o dinheiro entra pela visão das baixas, no mesmo lançamento.
             WHEN s."billing" = 'invoice' THEN NULL
             WHEN p."method" = 'cash' THEN 'finance:' || m."account_id"
             WHEN p."method" IN ('debit_card', 'credit_card') THEN 'card_receivable'
             ELSE 'counter_pending' END AS rule,
           CASE p."method" WHEN 'cash' THEN 'dinheiro' WHEN 'pix' THEN 'PIX' WHEN 'debit_card' THEN 'cartão de débito'
             WHEN 'credit_card' THEN 'cartão de crédito' ELSE 'transferência' END AS method,
           r."kind" AS revenue_kind, coalesce(dose.number, whole.number) AS document
      FROM event e
      JOIN "sales" s ON s."tenant_id" = e."tenant_id" AND s."id" = e."sale_id"
      LEFT JOIN "sale_payments" p ON p."tenant_id" = e."tenant_id" AND p."id" = e."ref_id"
       AND e."kind" IN ('payment', 'payment_undone')
      LEFT JOIN "finance_movements" m ON m."tenant_id" = p."tenant_id" AND m."payment_id" = p."id" AND m."kind" = 'sale_payment'
      LEFT JOIN "sale_revenue_entries" r ON r."tenant_id" = e."tenant_id" AND r."id" = e."ref_id" AND e."kind" = 'revenue'
      LEFT JOIN "sale_items" i ON i."tenant_id" = r."tenant_id" AND i."id" = r."sale_item_id"
      LEFT JOIN note dose ON dose."tenant_id" = r."tenant_id" AND dose."entitlement_id" = r."entitlement_id"
      LEFT JOIN note whole ON whole."tenant_id" = e."tenant_id" AND whole."sale_id" = e."sale_id"
       AND whole."entitlement_id" IS NULL
  )
  SELECT r."tenant_id",
         CASE r."kind"
           WHEN 'payment' THEN CASE r."billing" WHEN 'invoice' THEN 'settlement' ELSE 'sale_payment' END
           WHEN 'payment_undone' THEN CASE r."billing" WHEN 'invoice' THEN 'settlement_reversed' ELSE 'sale_payment_undone' END
           WHEN 'refund' THEN 'sale_refund'
           WHEN 'refund_undone' THEN 'sale_refund_undone'
           ELSE 'sale_revenue' END AS kind,
         r."ref_id" AS source_id, r."occurred_on", r."legal_entity_id", r."unit_id", l.rule, l.amount::numeric(14, 2) AS amount,
         'Venda nº ' || r."number" || ': ' || CASE r."kind"
           WHEN 'payment' THEN CASE r."billing" WHEN 'invoice' THEN 'fatura recebida' ELSE 'recebimento em ' || r.method END
           WHEN 'payment_undone' THEN CASE r."billing" WHEN 'invoice' THEN 'baixa da fatura estornada'
             ELSE 'recebimento em ' || r.method || ' desfeito' END
           WHEN 'refund' THEN 'devolução ao cliente'
           WHEN 'refund_undone' THEN 'devolução ao cliente desfeita'
           ELSE CASE r.revenue_kind WHEN 'service_sold' THEN 'serviço' WHEN 'dose_applied' THEN 'dose aplicada'
             WHEN 'dose_reversed' THEN 'aplicação estornada' ELSE 'ajuste do valor da dose aplicada' END END AS description,
         r.document
    FROM row r
   CROSS JOIN LATERAL (VALUES
     ('customer_advances', greatest(r.before, 0) - greatest(r.balance, 0)),
     ('customer_receivable', greatest(-r.balance, 0) - greatest(-r.before, 0)),
     (r.rule, r.delta)) AS l(rule, amount)
   WHERE l.rule IS NOT NULL AND l.amount <> 0;

-- =====================================================================
-- 3. Títulos: a taxa do cartão, a conta a pagar ou a receber e o abatimento. O título "a conferir" e o cancelado ficam de
--    fora; o cancelado depois do fechamento some dos fatos, e a diferença entra como estorno no primeiro mês aberto.
-- =====================================================================
CREATE VIEW "accounting_title_facts" WITH (security_invoker = true) AS
  WITH fee AS (
    SELECT c."tenant_id", 'category:' || c."id" AS rule FROM "finance_categories" c WHERE c."system_key" = 'card_fees'
  ), title AS (
    SELECT t."tenant_id", t."id", t."legal_entity_id", t."unit_id", t."direction", t."origin", t."amount" AS total, t."fee_amount",
           t."written_off_amount", t."description", t."status",
           coalesce(r."invoice_key"::text, n."access_key"::text, d."access_key", t."document_number") AS document,
           accounting_title_date(t."competence_on", t."recurring_id" IS NOT NULL, t."due_on", t."issued_on") AS posted_on,
           t."issued_on", (t."cancelled_at" AT TIME ZONE u."timezone")::date AS cancelled_on,
           (t."written_off_at" AT TIME ZONE u."timezone")::date AS written_off_on,
           CASE
             WHEN t."origin" = 'legacy' THEN 'opening_equity'
             -- A nota recebida que também entrou no estoque: o custo vem da entrada, e a conta só fecha a compra.
             WHEN t."origin" = 'stock_receipt' OR nr."id" IS NOT NULL THEN 'goods_received'
             WHEN t."category_id" IS NOT NULL THEN 'category:' || t."category_id"
             WHEN t."direction" = 'receivable' THEN 'income_unclassified'
             ELSE 'expense_unclassified' END AS result_rule,
           CASE
             WHEN t."direction" = 'receivable' THEN 'other_receivables'
             WHEN t."origin" IN ('legacy', 'stock_receipt') OR t."category_id" IS NULL THEN 'suppliers'
             ELSE 'payable:' || t."category_id" END AS balance_rule,
           CASE
             WHEN t."direction" = 'receivable' THEN 'bad_debt'
             -- O abatimento da conta com devolução ao fornecedor é o crédito da devolução.
             WHEN 'supplier_return' = ANY (t."flags") THEN 'supplier_returns'
             ELSE 'discount_obtained' END AS write_off_rule,
           t."origin" IN ('manual', 'received_note', 'stock_receipt', 'legacy')
             AND t."status" NOT IN ('to_review', 'cancelled') AS counts
      FROM "finance_titles" t
      JOIN "units" u ON u."tenant_id" = t."tenant_id" AND u."id" = t."unit_id"
      LEFT JOIN "stock_receipts" r ON r."tenant_id" = t."tenant_id" AND r."id" = t."stock_receipt_id"
      LEFT JOIN "nfe_documents" n ON n."tenant_id" = t."tenant_id" AND n."id" = t."nfe_document_id"
      LEFT JOIN "stock_receipts" nr ON nr."tenant_id" = n."tenant_id" AND nr."invoice_key" = n."access_key"
       AND nr."reversed_at" IS NULL
      LEFT JOIN "fiscal_distribution_documents" d ON d."tenant_id" = t."tenant_id" AND d."id" = t."distribution_document_id"
     WHERE t."origin" IN ('manual', 'received_note', 'stock_receipt', 'legacy') OR t."fee_amount" > 0
  ), fact AS (
    SELECT t.*, 'title' AS kind, t.posted_on AS occurred_on, '' AS prefix, l.rule, l.amount
      FROM title t
     CROSS JOIN LATERAL (VALUES
       (t.result_rule, CASE t."direction" WHEN 'payable' THEN t.total ELSE -t.total END),
       (t.balance_rule, CASE t."direction" WHEN 'payable' THEN -t.total ELSE t.total END)) AS l(rule, amount)
     WHERE t.counts
    UNION ALL
    SELECT t.*, 'title_written_off', greatest(t.written_off_on, t.posted_on), 'Abatimento: ', l.rule, l.amount
      FROM title t
     CROSS JOIN LATERAL (VALUES
       (t.write_off_rule,
        CASE t."direction" WHEN 'payable' THEN -t."written_off_amount" ELSE t."written_off_amount" END),
       (t.balance_rule, CASE t."direction" WHEN 'payable' THEN t."written_off_amount" ELSE -t."written_off_amount" END)
     ) AS l(rule, amount)
     WHERE t.counts AND t."written_off_amount" > 0
    UNION ALL
    SELECT t.*, 'card_fee', t."issued_on", 'Taxa do cartão: ', l.rule, l.amount
      FROM title t
      LEFT JOIN fee f ON f."tenant_id" = t."tenant_id"
     CROSS JOIN LATERAL (VALUES (coalesce(f.rule, 'card_fees'), t."fee_amount"), ('card_receivable', -t."fee_amount")) AS l(rule, amount)
     WHERE t."origin" = 'card' AND t."fee_amount" > 0
    UNION ALL
    SELECT t.*, 'card_fee_undone', greatest(t.cancelled_on, t."issued_on"), 'Taxa do cartão desfeita: ', l.rule, l.amount
      FROM title t
      LEFT JOIN fee f ON f."tenant_id" = t."tenant_id"
     CROSS JOIN LATERAL (VALUES (coalesce(f.rule, 'card_fees'), -t."fee_amount"), ('card_receivable', t."fee_amount")) AS l(rule, amount)
     WHERE t."origin" = 'card' AND t."fee_amount" > 0 AND t."status" = 'cancelled'
  )
  SELECT f."tenant_id", f.kind, f."id" AS source_id, f.occurred_on, f."legal_entity_id", f."unit_id", f.rule,
         f.amount::numeric(14, 2) AS amount, f.prefix || f."description" AS description, f.document
    FROM fact f;

-- =====================================================================
-- 4. Baixas e estornos de baixa, linha a linha, e o ajuste do lote do adquirente
-- =====================================================================
CREATE VIEW "accounting_settlement_facts" WITH (security_invoker = true) AS
  WITH line AS (
    SELECT s."tenant_id", s."id", b."settled_on", b."legal_entity_id", b."account_id", t."unit_id", s."principal", s."interest",
           s."fine", s."discount", s."withheld", t."direction", t."description",
           CASE WHEN b."direction" = 'receivable' THEN s."amount" ELSE -s."amount" END AS money,
           CASE WHEN s."reversed_at" IS NOT NULL
             THEN greatest((s."reversed_at" AT TIME ZONE u."timezone")::date, b."settled_on") END AS reversed_on,
           -- A fatura da empresa: o cliente sai pela visão das vendas.
           CASE t."origin"
             WHEN 'sale_invoice' THEN NULL
             WHEN 'card' THEN 'card_receivable'
             WHEN 'acquirer_debit' THEN 'card_receivable'
             WHEN 'counter_pix' THEN 'counter_pending'
             WHEN 'counter_transfer' THEN 'counter_pending'
             WHEN 'refund' THEN 'refunds_payable'
             WHEN 'sale_credit' THEN 'refunds_payable'
             WHEN 'intercompany' THEN 'internal_transfers'
             ELSE CASE
               WHEN t."direction" = 'receivable' THEN 'other_receivables'
               WHEN t."origin" IN ('legacy', 'stock_receipt') OR t."category_id" IS NULL THEN 'suppliers'
               ELSE 'payable:' || t."category_id" END
           END AS principal_rule,
           CASE
             WHEN t."direction" = 'receivable' THEN 'discount_granted'
             WHEN 'supplier_return' = ANY (t."flags") THEN 'supplier_returns'
             ELSE 'discount_obtained' END AS discount_rule,
           t."document_number" AS document
      FROM "finance_settlements" s
      JOIN "finance_settlement_batches" b ON b."tenant_id" = s."tenant_id" AND b."id" = s."batch_id"
      JOIN "finance_titles" t ON t."tenant_id" = s."tenant_id" AND t."id" = s."title_id"
      JOIN "units" u ON u."tenant_id" = t."tenant_id" AND u."id" = t."unit_id"
  ), amounts AS (
    SELECT n.*, l.rule, l.amount
      FROM line n
     CROSS JOIN LATERAL (VALUES
       ('finance:' || n."account_id", n.money),
       (n.principal_rule, CASE n."direction" WHEN 'receivable' THEN -n."principal" ELSE n."principal" END),
       (CASE n."direction" WHEN 'receivable' THEN 'interest_income' ELSE 'interest_expense' END,
        CASE n."direction" WHEN 'receivable' THEN -n."interest" ELSE n."interest" END),
       (CASE n."direction" WHEN 'receivable' THEN 'interest_income' ELSE 'fines' END,
        CASE n."direction" WHEN 'receivable' THEN -n."fine" ELSE n."fine" END),
       (n.discount_rule,
        CASE n."direction" WHEN 'receivable' THEN n."discount" ELSE -n."discount" END),
       ('withheld_recoverable', n."withheld")) AS l(rule, amount)
     WHERE l.rule IS NOT NULL AND l.amount <> 0
  )
  SELECT a."tenant_id", 'settlement' AS kind, a."id" AS source_id, a."settled_on" AS occurred_on, a."legal_entity_id", a."unit_id",
         a.rule, a.amount::numeric(14, 2) AS amount,
         CASE a."direction" WHEN 'receivable' THEN 'Recebimento: ' ELSE 'Pagamento: ' END || a."description" AS description,
         a.document
    FROM amounts a
  UNION ALL
  SELECT a."tenant_id", 'settlement_reversed', a."id", a.reversed_on, a."legal_entity_id", a."unit_id", a.rule,
         (-a.amount)::numeric(14, 2), 'Baixa estornada: ' || a."description", a.document
    FROM amounts a WHERE a.reversed_on IS NOT NULL
  UNION ALL
  SELECT b."tenant_id", 'settlement', b."id", b."settled_on", b."legal_entity_id", f."unit_id", l.rule, l.amount::numeric(14, 2),
         'Ajuste do adquirente na baixa', b."reference"
    FROM "finance_settlement_batches" b
    JOIN "finance_accounts" f ON f."tenant_id" = b."tenant_id" AND f."id" = b."account_id"
   CROSS JOIN LATERAL (VALUES
     ('finance:' || b."account_id", b."adjustment_amount"),
     ('category:' || b."adjustment_category_id", -b."adjustment_amount")) AS l(rule, amount)
   WHERE b."adjustment_amount" IS NOT NULL;

-- =====================================================================
-- 5. Caixa, cofre e banco: o que não vem de venda nem de título, e o pagamento das devoluções
-- =====================================================================
CREATE VIEW "accounting_cash_facts" WITH (security_invoker = true) AS
  WITH movement AS (
    SELECT m."tenant_id", m."id", m."account_id", m."unit_id", m."amount", m."business_date", m."kind", m."transfer_id",
           -- O estorno segue o tipo do movimento que ele desfaz.
           coalesce(o."kind", m."kind") AS base, a."legal_entity_id",
           coalesce(m."expense_id", o."expense_id") AS expense_id, coalesce(m."income_id", o."income_id") AS income_id,
           m."refund_id"
      FROM "finance_movements" m
      JOIN "finance_accounts" a ON a."tenant_id" = m."tenant_id" AND a."id" = m."account_id"
      LEFT JOIN "finance_movements" o ON o."tenant_id" = m."tenant_id" AND o."id" = m."reverses_id"
  ), single AS (
    SELECT m."tenant_id",
           CASE
             WHEN m.base IN ('cash_expense', 'cash_income') AND m."kind" = 'reversal' THEN 'cash_reversal'
             WHEN m.base = 'opening' THEN 'finance_opening'
             ELSE m.base END AS kind,
           m."id" AS source_id, m."business_date", m."legal_entity_id", m."unit_id", m."account_id", m."amount",
           CASE m.base
             WHEN 'cash_expense' THEN 'category:' || e."category_id"
             WHEN 'cash_income' THEN 'category:' || i."category_id"
             WHEN 'cash_difference' THEN 'cash_difference'
             ELSE 'opening_equity' END AS contra,
           CASE m.base
             WHEN 'cash_expense' THEN CASE WHEN m."kind" = 'reversal' THEN 'Estorno da despesa do caixa: ' ELSE 'Despesa do caixa: ' END
               || e."description"
             WHEN 'cash_income' THEN CASE WHEN m."kind" = 'reversal' THEN 'Estorno da receita do caixa: ' ELSE 'Receita do caixa: ' END
               || i."description"
             WHEN 'cash_difference' THEN 'Diferença de caixa'
             ELSE 'Saldo inicial da conta' END AS description,
           coalesce(e."document_number", i."document_number") AS document
      FROM movement m
      LEFT JOIN "cash_expenses" e ON e."tenant_id" = m."tenant_id" AND e."id" = m.expense_id AND m.base = 'cash_expense'
      LEFT JOIN "cash_incomes" i ON i."tenant_id" = m."tenant_id" AND i."id" = m.income_id AND m.base = 'cash_income'
     WHERE m.base IN ('cash_expense', 'cash_income', 'cash_difference', 'opening')
  )
  SELECT s."tenant_id", s.kind, s.source_id, s."business_date" AS occurred_on, s."legal_entity_id", s."unit_id", l.rule,
         l.amount::numeric(14, 2) AS amount, s.description, s.document
    FROM single s
   CROSS JOIN LATERAL (VALUES ('finance:' || s."account_id", s."amount"), (s.contra, -s."amount")) AS l(rule, amount)
  UNION ALL
  -- As pernas de uma transferência no mesmo dia formam um lançamento; o envio e a chegada em dias diferentes, dois.
  SELECT m."tenant_id", 'finance_transfer',
         first_value(m."id") OVER (PARTITION BY m."tenant_id", m."transfer_id", m."business_date" ORDER BY m."id"),
         m."business_date", m."legal_entity_id", NULL, 'finance:' || m."account_id", m."amount"::numeric(14, 2),
         CASE t."kind" WHEN 'cash_withdrawal' THEN 'Sangria' WHEN 'cash_supply' THEN 'Suprimento do caixa'
           WHEN 'deposit' THEN 'Depósito' ELSE 'Transferência entre contas' END, NULL
    FROM movement m
    JOIN "finance_transfers" t ON t."tenant_id" = m."tenant_id" AND t."id" = m."transfer_id"
   WHERE m.base IN ('transfer_out', 'transfer_in')
  UNION ALL
  SELECT m."tenant_id", 'refund_execution', m."refund_id", m."business_date", m."legal_entity_id", m."unit_id", l.rule,
         l.amount::numeric(14, 2), 'Venda nº ' || s."number" || ': devolução paga em dinheiro', NULL
    FROM movement m
    JOIN "sale_refunds" r ON r."tenant_id" = m."tenant_id" AND r."id" = m."refund_id"
    JOIN "sales" s ON s."tenant_id" = r."tenant_id" AND s."id" = r."sale_id"
   CROSS JOIN LATERAL (VALUES ('finance:' || m."account_id", m."amount"), ('refunds_payable', -m."amount")) AS l(rule, amount)
   WHERE m."kind" = 'sale_refund'
  UNION ALL
  SELECT r."tenant_id", 'refund_execution', r."id", (r."executed_at" AT TIME ZONE u."timezone")::date, s."legal_entity_id",
         r."unit_id", l.rule, l.amount::numeric(14, 2), 'Venda nº ' || s."number" || ': devolução por estorno no cartão', NULL
    FROM "sale_refunds" r
    JOIN "sales" s ON s."tenant_id" = r."tenant_id" AND s."id" = r."sale_id"
    JOIN "units" u ON u."tenant_id" = r."tenant_id" AND u."id" = r."unit_id"
   CROSS JOIN LATERAL (VALUES ('refunds_payable', r."amount"), ('card_receivable', -r."amount")) AS l(rule, amount)
   WHERE r."method" = 'card_reversal' AND r."status" = 'done';

-- =====================================================================
-- 6. Estoque de vacinas. O custo tem quatro casas: a entrada, o saldo e a transferência arredondam pelo documento, e a
--    saída absorve a sobra. A conta fica sempre igual ao valor da posição de custo.
-- =====================================================================
CREATE VIEW "accounting_stock_values" WITH (security_invoker = true) AS
  WITH source AS (
    SELECT m."tenant_id", u."legal_entity_id", l."product_id", m."cost_seq" AS seq, m."id", m."kind", m."unit_id", m."lot_id",
           sign(m."on_hand_delta"::numeric) * m."total_cost" AS value, m."cost_source_id" AS origin_id, m."receipt_id", m."reverses_id",
           m."recorded_at", u."timezone"
      FROM "stock_movements" m
      JOIN "units" u ON u."tenant_id" = m."tenant_id" AND u."id" = m."unit_id"
      JOIN "stock_lots" l ON l."tenant_id" = m."tenant_id" AND l."id" = m."lot_id"
     WHERE m."cost_seq" IS NOT NULL
    UNION ALL
    SELECT a."tenant_id", a."legal_entity_id", a."product_id", a."cost_seq", a."id", 'cost_' || a."kind", a."unit_id", a."lot_id",
           a."total_cost", NULL, NULL, NULL, a."recorded_at", u."timezone"
      FROM "stock_cost_adjustments" a
      JOIN "units" u ON u."tenant_id" = a."tenant_id" AND u."id" = a."unit_id"
  ), rounded AS (
    SELECT s.*, s."kind" IN ('consume', 'application_reversal', 'loss', 'adjust_in', 'adjust_out') AS absorbs,
           CASE WHEN s."kind" = 'transfer_in' AND s.origin_id IS NOT NULL
             -- A chegada em partes soma exatamente o que saiu.
             THEN round(sum(s.value) OVER part, 2) - round(sum(s.value) OVER part - s.value, 2)
             ELSE round(s.value, 2) END AS amount
      FROM source s
    WINDOW part AS (PARTITION BY s."tenant_id", s.origin_id, s."kind" ORDER BY s."recorded_at", s."id" ROWS UNBOUNDED PRECEDING)
  ), running AS (
    SELECT r.*, round(sum(r.value) OVER position, 2)
                  - sum(CASE WHEN r.absorbs THEN 0 ELSE r.amount END) OVER position AS gap
      FROM rounded r
    WINDOW position AS (PARTITION BY r."tenant_id", r."legal_entity_id", r."product_id" ORDER BY r.seq ROWS UNBOUNDED PRECEDING)
  )
  SELECT r."tenant_id", r."id", r."kind", r."legal_entity_id", r."unit_id", r."product_id", r."lot_id", r."receipt_id",
         r."reverses_id", r."recorded_at", r."timezone",
         (CASE WHEN r.absorbs
           THEN r.gap - lag(r.gap, 1, 0::numeric) OVER (
             PARTITION BY r."tenant_id", r."legal_entity_id", r."product_id", r.absorbs ORDER BY r.seq)
           ELSE r.amount END)::numeric(14, 2) AS amount
    FROM running r;

CREATE VIEW "accounting_stock_facts" WITH (security_invoker = true) AS
  WITH v AS MATERIALIZED (SELECT * FROM "accounting_stock_values"),
  movement AS (
    SELECT v.*, p."trade_name",
           (coalesce(ap."applied_at", rv."reversed_at", v."recorded_at") AT TIME ZONE v."timezone")::date AS occurred_on,
           r."invoice_key"::text AS invoice_key, t."nfe_key"::text AS nfe_key,
           'Transferência' || coalesce(' nº ' || t."number", '') AS transfer_label,
           -- O que a entrada estornada tinha lançado.
           round(coalesce(o."total_cost", round(ri."acquisition_cost" * o."on_hand_delta" / ri."doses", 4)), 2) AS entry_amount
      FROM v
      JOIN "vaccine_products" p ON p."tenant_id" = v."tenant_id" AND p."id" = v."product_id"
      LEFT JOIN "vaccine_applications" ap ON ap."tenant_id" = v."tenant_id" AND ap."stock_movement_id" = v."id"
       AND v."kind" = 'consume'
      LEFT JOIN "vaccine_applications" rv ON rv."tenant_id" = v."tenant_id" AND rv."reversal_movement_id" = v."id"
       AND v."kind" = 'application_reversal'
      LEFT JOIN "stock_receipts" r ON r."tenant_id" = v."tenant_id" AND r."id" = v."receipt_id"
      LEFT JOIN "stock_transfer_movements" tm ON tm."tenant_id" = v."tenant_id" AND tm."movement_id" = v."id"
       AND v."kind" IN ('transfer_out', 'transfer_in')
      LEFT JOIN "stock_transfer_lines" tl ON tl."tenant_id" = tm."tenant_id" AND tl."id" = tm."line_id"
      LEFT JOIN "stock_transfers" t ON t."tenant_id" = tl."tenant_id" AND t."id" = tl."transfer_id"
      LEFT JOIN "stock_movements" o ON o."tenant_id" = v."tenant_id" AND o."id" = v."reverses_id" AND v."kind" = 'reversal'
      LEFT JOIN "stock_receipt_item_lots" il ON il."tenant_id" = o."tenant_id" AND il."id" = o."receipt_item_lot_id"
      LEFT JOIN "stock_receipt_items" ri ON ri."tenant_id" = il."tenant_id" AND ri."id" = il."receipt_item_id"
  ), review AS (
    SELECT DISTINCT ON (w."tenant_id", w."disposal_id") w."tenant_id", w."disposal_id", w."decision", w."reviewed_at",
           w."report_number"
      FROM "accounting_loss_reviews" w
     ORDER BY w."tenant_id", w."disposal_id", w."reviewed_at" DESC, w."id" DESC
  )
  SELECT m."tenant_id", CASE WHEN m."kind" LIKE 'cost\_%' THEN 'stock_cost_adjustment' ELSE 'stock_movement' END AS kind,
         m."id" AS source_id, m.occurred_on, m."legal_entity_id", m."unit_id", l.rule, l.amount::numeric(14, 2) AS amount,
         CASE m."kind"
           WHEN 'entry' THEN 'Entrada de vacina: '
           WHEN 'reversal' THEN 'Recebimento estornado: '
           WHEN 'return_to_supplier' THEN 'Devolução ao fornecedor: '
           WHEN 'consume' THEN 'Custo da dose aplicada: '
           WHEN 'application_reversal' THEN 'Custo da aplicação estornada: '
           WHEN 'loss' THEN 'Perda de vacina: '
           WHEN 'adjust_in' THEN 'Sobra no inventário: '
           WHEN 'adjust_out' THEN 'Falta no inventário: '
           WHEN 'transfer_out' THEN m.transfer_label || ', saída: '
           WHEN 'transfer_in' THEN m.transfer_label || ', entrada: '
           WHEN 'cost_informed' THEN 'Custo informado do estoque: '
           ELSE 'Saldo inicial do estoque: ' END || m."trade_name" AS description,
         coalesce(m.invoice_key, m.nfe_key) AS document
    FROM movement m
   CROSS JOIN LATERAL (VALUES
     ('stock_vaccines', m."amount"),
     (CASE
        WHEN m."kind" = 'entry' THEN 'goods_received'
        WHEN m."kind" IN ('consume', 'application_reversal') THEN 'cost_vaccines'
        WHEN m."kind" IN ('adjust_in', 'adjust_out') THEN 'inventory_difference'
        WHEN m."kind" = 'loss' THEN 'loss_nondeductible'
        WHEN m."kind" IN ('transfer_out', 'transfer_in') THEN 'internal_transfers'
        WHEN m."kind" = 'return_to_supplier' THEN 'supplier_returns'
        -- O estorno do recebimento tira da conciliação o valor da nota; o que as doses já usadas levaram a mais ou a menos
        -- vira ajuste de custo (ADR-0053 §2.6).
        WHEN m."kind" = 'reversal' THEN 'cost_adjustment'
        ELSE 'opening_equity' END,
      -m."amount" - CASE WHEN m."kind" = 'reversal' THEN coalesce(m.entry_amount, 0) ELSE 0 END),
     ('goods_received', CASE WHEN m."kind" = 'reversal' THEN coalesce(m.entry_amount, 0) ELSE 0 END)) AS l(rule, amount)
   WHERE l.amount <> 0
  UNION ALL
  -- O recebimento de antes do custo gravado (ADR-0053): o estoque dele já está no ponto de partida; falta fechar a compra.
  SELECT m."tenant_id", 'stock_movement', m."id", (m."recorded_at" AT TIME ZONE u."timezone")::date, u."legal_entity_id",
         m."unit_id", l.rule, l.amount::numeric(14, 2), 'Entrada de vacina: ' || p."trade_name", r."invoice_key"::text
    FROM "stock_movements" m
    JOIN "units" u ON u."tenant_id" = m."tenant_id" AND u."id" = m."unit_id"
    JOIN "stock_receipts" r ON r."tenant_id" = m."tenant_id" AND r."id" = m."receipt_id"
    JOIN "stock_receipt_item_lots" il ON il."tenant_id" = m."tenant_id" AND il."id" = m."receipt_item_lot_id"
    JOIN "stock_receipt_items" ri ON ri."tenant_id" = il."tenant_id" AND ri."id" = il."receipt_item_id"
    JOIN "vaccine_products" p ON p."tenant_id" = ri."tenant_id" AND p."id" = ri."product_id"
   CROSS JOIN LATERAL (VALUES
     ('opening_equity', round(round(ri."acquisition_cost" * m."on_hand_delta" / ri."doses", 4), 2)),
     ('goods_received', -round(round(ri."acquisition_cost" * m."on_hand_delta" / ri."doses", 4), 2))) AS l(rule, amount)
   WHERE m."kind" = 'entry' AND m."cost_seq" IS NULL AND l.amount <> 0
  UNION ALL
  -- A falta da transferência dada como perdida: é perda de quem enviou.
  SELECT t."tenant_id", 'stock_transfer_lost', w."id", (t."resolved_at" AT TIME ZONE u."timezone")::date,
         t."from_legal_entity_id", t."from_unit_id", l.rule, l.amount::numeric(14, 2),
         'Transferência nº ' || t."number" || ': vacina perdida no caminho', t."nfe_key"::text
    FROM (SELECT tl."tenant_id", tl."id", tl."transfer_id", -sum(v."amount") AS lost
            FROM "stock_transfer_lines" tl
            JOIN "stock_transfer_movements" tm ON tm."tenant_id" = tl."tenant_id" AND tm."line_id" = tl."id"
            JOIN v ON v."tenant_id" = tm."tenant_id" AND v."id" = tm."movement_id"
           WHERE tl."resolution" = 'lost'
           GROUP BY tl."tenant_id", tl."id", tl."transfer_id") w
    JOIN "stock_transfers" t ON t."tenant_id" = w."tenant_id" AND t."id" = w."transfer_id" AND t."resolved_at" IS NOT NULL
    JOIN "units" u ON u."tenant_id" = t."tenant_id" AND u."id" = t."from_unit_id"
   CROSS JOIN LATERAL (VALUES ('loss_nondeductible', w.lost), ('internal_transfers', -w.lost)) AS l(rule, amount)
   WHERE l.amount <> 0
  UNION ALL
  -- A perda do descarte com laudo e prova da inutilização conferidos pelo Contábil.
  SELECT v."tenant_id", 'stock_loss_deductible', v."id",
         greatest((w."reviewed_at" AT TIME ZONE v."timezone")::date, (v."recorded_at" AT TIME ZONE v."timezone")::date),
         v."legal_entity_id", v."unit_id", l.rule, l.amount::numeric(14, 2),
         'Perda comprovada, laudo ' || w."report_number" || ': ' || p."trade_name", d."manifest_number"
    FROM v
    JOIN "stock_disposal_items" i ON i."tenant_id" = v."tenant_id" AND i."movement_id" = v."id" AND i."active"
    JOIN "stock_disposals" d ON d."tenant_id" = i."tenant_id" AND d."id" = i."disposal_id" AND d."cancelled_at" IS NULL
    JOIN review w ON w."tenant_id" = d."tenant_id" AND w."disposal_id" = d."id" AND w."decision" = 'deductible'
    JOIN "vaccine_products" p ON p."tenant_id" = v."tenant_id" AND p."id" = v."product_id"
   CROSS JOIN LATERAL (VALUES ('loss_deductible', -v."amount"), ('loss_nondeductible', v."amount")) AS l(rule, amount)
   WHERE v."kind" = 'loss' AND l.amount <> 0;

-- =====================================================================
-- 7. Estoque de insumos, com a mesma regra dos centavos
-- =====================================================================
CREATE VIEW "accounting_consumable_facts" WITH (security_invoker = true) AS
  WITH source AS (
    SELECT m."tenant_id", m."id", m."legal_entity_id", m."unit_id", m."consumable_id", m."cost_seq" AS seq, m."kind",
           sign(m."quantity"::numeric) * m."total_cost" AS value, m."transfer_line_id", m."recorded_at", o."kind" AS undone_kind,
           round(o."total_cost", 2) AS entry_amount, coalesce(m."receipt_item_id", o."receipt_item_id") AS receipt_item_id,
           NOT (m."kind" IN ('entry', 'opening', 'transfer_out', 'transfer_in')
                OR (m."kind" = 'reversal' AND o."kind" IN ('entry', 'opening'))) AS absorbs
      FROM "consumable_movements" m
      LEFT JOIN "consumable_movements" o ON o."tenant_id" = m."tenant_id" AND o."id" = m."reverses_id"
  ), rounded AS (
    SELECT s.*, CASE WHEN s."kind" = 'transfer_in'
             THEN round(sum(s.value) OVER part, 2) - round(sum(s.value) OVER part - s.value, 2)
             ELSE round(s.value, 2) END AS document_amount
      FROM source s
    WINDOW part AS (PARTITION BY s."tenant_id", s."transfer_line_id", s."kind" ORDER BY s."recorded_at", s."id" ROWS UNBOUNDED PRECEDING)
  ), running AS (
    SELECT r.*, round(sum(r.value) OVER position, 2)
                  - sum(CASE WHEN r.absorbs THEN 0 ELSE r.document_amount END) OVER position AS gap
      FROM rounded r
    WINDOW position AS (PARTITION BY r."tenant_id", r."legal_entity_id", r."consumable_id" ORDER BY r.seq ROWS UNBOUNDED PRECEDING)
  ), v AS MATERIALIZED (
    SELECT r.*, CASE WHEN r.absorbs
             THEN r.gap - lag(r.gap, 1, 0::numeric) OVER (
               PARTITION BY r."tenant_id", r."legal_entity_id", r."consumable_id", r.absorbs ORDER BY r.seq)
             ELSE r.document_amount END AS amount
      FROM running r
  )
  SELECT v."tenant_id", 'consumable_movement' AS kind, v."id" AS source_id,
         (v."recorded_at" AT TIME ZONE u."timezone")::date AS occurred_on, v."legal_entity_id", v."unit_id", l.rule,
         l.amount::numeric(14, 2) AS amount,
         CASE v."kind"
           WHEN 'entry' THEN 'Entrada de insumo: '
           WHEN 'opening' THEN 'Saldo inicial de insumo: '
           WHEN 'consumption' THEN 'Consumo de insumo: '
           WHEN 'loss' THEN 'Perda de insumo: '
           WHEN 'count_in' THEN 'Sobra na contagem de insumo: '
           WHEN 'count_out' THEN 'Falta na contagem de insumo: '
           WHEN 'transfer_out' THEN 'Transferência' || coalesce(' nº ' || t."number", '') || ', saída de insumo: '
           WHEN 'transfer_in' THEN 'Transferência' || coalesce(' nº ' || t."number", '') || ', entrada de insumo: '
           ELSE 'Estorno de insumo: ' END || c."name" AS description,
         coalesce(r."invoice_key"::text, t."nfe_key"::text) AS document
    FROM v
    JOIN "units" u ON u."tenant_id" = v."tenant_id" AND u."id" = v."unit_id"
    JOIN "consumables" c ON c."tenant_id" = v."tenant_id" AND c."id" = v."consumable_id"
    LEFT JOIN "consumable_receipt_items" ri ON ri."tenant_id" = v."tenant_id" AND ri."id" = v.receipt_item_id
    LEFT JOIN "stock_receipts" r ON r."tenant_id" = ri."tenant_id" AND r."id" = ri."receipt_id"
    LEFT JOIN "stock_transfer_consumables" tl ON tl."tenant_id" = v."tenant_id" AND tl."id" = v."transfer_line_id"
    LEFT JOIN "stock_transfers" t ON t."tenant_id" = tl."tenant_id" AND t."id" = tl."transfer_id"
   CROSS JOIN LATERAL (SELECT v."kind" = 'reversal' AND v.undone_kind = 'entry' AS undone_entry) x
   CROSS JOIN LATERAL (VALUES
     ('stock_consumables', v.amount),
     (CASE
        WHEN x.undone_entry THEN 'cost_adjustment'
        ELSE CASE coalesce(v.undone_kind, v."kind")
          WHEN 'entry' THEN 'goods_received'
          WHEN 'opening' THEN 'opening_equity'
          WHEN 'consumption' THEN 'cost_consumables'
          WHEN 'loss' THEN 'loss_nondeductible'
          WHEN 'transfer_out' THEN 'internal_transfers'
          WHEN 'transfer_in' THEN 'internal_transfers'
          ELSE 'inventory_difference' END END,
      -v.amount - CASE WHEN x.undone_entry THEN v.entry_amount ELSE 0 END),
     ('goods_received', CASE WHEN x.undone_entry THEN v.entry_amount ELSE 0 END)) AS l(rule, amount)
   WHERE l.amount <> 0
  UNION ALL
  SELECT t."tenant_id", 'consumable_transfer_lost', w."transfer_line_id", (t."resolved_at" AT TIME ZONE u."timezone")::date,
         t."from_legal_entity_id", t."from_unit_id", l.rule, l.amount::numeric(14, 2),
         'Transferência nº ' || t."number" || ': insumo perdido no caminho, ' || c."name", t."nfe_key"::text
    FROM (SELECT v."tenant_id", v."transfer_line_id", -sum(v.amount) AS lost
            FROM v WHERE v."transfer_line_id" IS NOT NULL GROUP BY v."tenant_id", v."transfer_line_id") w
    JOIN "stock_transfer_consumables" tl ON tl."tenant_id" = w."tenant_id" AND tl."id" = w."transfer_line_id"
     AND tl."resolution" = 'lost'
    JOIN "stock_transfers" t ON t."tenant_id" = tl."tenant_id" AND t."id" = tl."transfer_id" AND t."resolved_at" IS NOT NULL
    JOIN "units" u ON u."tenant_id" = t."tenant_id" AND u."id" = t."from_unit_id"
    JOIN "consumables" c ON c."tenant_id" = tl."tenant_id" AND c."id" = tl."consumable_id"
   CROSS JOIN LATERAL (VALUES ('loss_nondeductible', w.lost), ('internal_transfers', -w.lost)) AS l(rule, amount)
   WHERE l.amount <> 0;

-- =====================================================================
-- 8. Todos os fatos e o que ainda falta gravar
-- =====================================================================
CREATE VIEW "accounting_facts" WITH (security_invoker = true) AS
  SELECT * FROM "accounting_sale_facts"
  UNION ALL SELECT * FROM "accounting_title_facts"
  UNION ALL SELECT * FROM "accounting_settlement_facts"
  UNION ALL SELECT * FROM "accounting_cash_facts"
  UNION ALL SELECT * FROM "accounting_stock_facts"
  UNION ALL SELECT * FROM "accounting_consumable_facts";

-- O início e o primeiro dia aberto de cada rede.
CREATE VIEW "accounting_periods" WITH (security_invoker = true) AS
  SELECT s."tenant_id", s."starts_on",
         coalesce((SELECT (max(c."month") + interval '1 month')::date FROM "accounting_closings" c
                    WHERE c."tenant_id" = s."tenant_id" AND c."reopened_at" IS NULL), s."starts_on") AS open_from
    FROM "accounting_settings" s;

-- O mês aberto: o que os fatos pedem menos o que os fechamentos valendo já gravaram, por (tipo, origem, CNPJ, unidade,
-- regra). A conta é a de hoje; o ajuste do que já foi gravado segue a conta, o centro e a marca da época.
CREATE VIEW "accounting_open_lines" WITH (security_invoker = true) AS
  WITH expected AS (
    SELECT f."tenant_id", CASE WHEN x.early THEN 'opening' ELSE f.kind END AS kind,
           CASE WHEN x.early THEN f."legal_entity_id" ELSE f.source_id END AS source_id, f."legal_entity_id",
           CASE WHEN x.early THEN NULL ELSE f."unit_id" END AS unit_id,
           -- Antes do início não há resultado: a receita e a despesa viram saldo de implantação.
           CASE WHEN x.early AND r."section" NOT IN ('asset', 'liability', 'equity') THEN 'opening_equity' ELSE f.rule END AS rule,
           sum(f.amount) AS amount, max(CASE WHEN x.early THEN p."starts_on" ELSE f.occurred_on END) AS fact_on,
           max(CASE WHEN x.early THEN 'Saldos de implantação' ELSE f.description END) AS description,
           max(CASE WHEN x.early THEN NULL ELSE f.document END) AS document
      FROM "accounting_facts" f
      JOIN "accounting_periods" p ON p."tenant_id" = f."tenant_id"
      JOIN "accounting_rules" r ON r."tenant_id" = f."tenant_id" AND r.rule = f.rule
     CROSS JOIN LATERAL (SELECT f.occurred_on < p."starts_on" AS early) x
     GROUP BY 1, 2, 3, 4, 5, 6
  ), posted AS (
    SELECT l."tenant_id", e."kind", e."source_id", e."legal_entity_id", l."unit_id", l."rule", sum(l."amount") AS amount,
           max(e."description") AS description, max(e."document") AS document
      FROM "accounting_lines" l
      JOIN "accounting_entries" e ON e."tenant_id" = l."tenant_id" AND e."id" = l."entry_id"
      JOIN "accounting_closings" c ON c."tenant_id" = e."tenant_id" AND c."id" = e."closing_id" AND c."reopened_at" IS NULL
     GROUP BY 1, 2, 3, 4, 5, 6
  ), gap AS (
    SELECT u."tenant_id", u.kind, u.source_id, u."legal_entity_id", u."unit_id", u.rule, sum(u.amount) AS amount,
           max(u.fact_on) AS fact_on, bool_or(u.closed) AS closed, max(u.description) FILTER (WHERE NOT u.closed) AS description,
           max(u.description) FILTER (WHERE u.closed) AS closed_description, max(u.document) AS document
      FROM (SELECT e.*, false AS closed FROM expected e
            UNION ALL
            SELECT p."tenant_id", p."kind", p."source_id", p."legal_entity_id", p."unit_id", p."rule", -p.amount, NULL,
                   p.description, p.document, true
              FROM posted p) u
     GROUP BY 1, 2, 3, 4, 5, 6
  ), entry AS (
    SELECT g.*, max(g.fact_on) OVER w AS entry_fact_on, bool_or(g.closed) OVER w AS entry_closed,
           max(g.description) OVER w AS entry_description, max(g.closed_description) OVER w AS entry_closed_description,
           max(g.document) OVER w AS entry_document
      FROM gap g
    WINDOW w AS (PARTITION BY g."tenant_id", g.kind, g.source_id, g."legal_entity_id")
  )
  SELECT e."tenant_id", e.kind, e.source_id, e."legal_entity_id", e."unit_id", e.rule,
         coalesce(was."account_id", r."account_id") AS account_id, was."deductible",
         CASE
           WHEN was."account_id" IS NOT NULL THEN was."cost_center_id"
           WHEN r."section" NOT IN ('asset', 'liability', 'equity') THEN r."cost_center_id" END AS cost_center_id,
         e.amount::numeric(14, 2) AS amount, greatest(coalesce(e.entry_fact_on, p.open_from), p.open_from) AS posted_on,
         CASE WHEN e.entry_fact_on < p.open_from THEN e.entry_fact_on END AS fact_on,
         CASE
           -- O fato sumiu (ex.: a conferência da perda foi desfeita).
           WHEN e.entry_description IS NULL THEN 'Estorno: ' || regexp_replace(e.entry_closed_description, '^(Estorno|Ajuste): ', '')
           WHEN e.entry_closed THEN 'Ajuste: ' || e.entry_description
           ELSE e.entry_description END AS description,
         e.entry_document AS document
    FROM entry e
    JOIN "accounting_periods" p ON p."tenant_id" = e."tenant_id"
    JOIN "accounting_rules" r ON r."tenant_id" = e."tenant_id" AND r.rule = e.rule
    LEFT JOIN LATERAL (
      SELECT l."account_id", l."deductible", l."cost_center_id"
        FROM "accounting_entries" x
        JOIN "accounting_closings" c ON c."tenant_id" = x."tenant_id" AND c."id" = x."closing_id" AND c."reopened_at" IS NULL
        JOIN "accounting_lines" l ON l."tenant_id" = x."tenant_id" AND l."entry_id" = x."id"
       WHERE x."tenant_id" = e."tenant_id" AND x."source_id" = e.source_id AND x."kind" = e.kind
         AND x."legal_entity_id" = e."legal_entity_id" AND l."rule" = e.rule AND l."unit_id" IS NOT DISTINCT FROM e."unit_id"
       ORDER BY c."month" DESC
       LIMIT 1) was ON e.closed
   WHERE e.amount <> 0;

-- O diário inteiro: o que os fechamentos valendo gravaram e o que está em aberto.
CREATE VIEW "accounting_ledger" WITH (security_invoker = true) AS
  SELECT l."tenant_id", e."id" AS entry_id, e."number", e."kind", e."source_id", e."legal_entity_id", l."unit_id", l."rule",
         l."account_id", l."deductible", l."cost_center_id", l."amount", e."posted_on", e."fact_on", e."description",
         e."document", true AS closed
    FROM "accounting_lines" l
    JOIN "accounting_entries" e ON e."tenant_id" = l."tenant_id" AND e."id" = l."entry_id"
    JOIN "accounting_closings" c ON c."tenant_id" = e."tenant_id" AND c."id" = e."closing_id" AND c."reopened_at" IS NULL
  UNION ALL
  SELECT o."tenant_id", NULL, NULL, o.kind, o.source_id, o."legal_entity_id", o."unit_id", o.rule, o."account_id",
         coalesce(o."deductible", a."deductible"), o."cost_center_id", o.amount, o.posted_on, o.fact_on, o.description, o.document, false
    FROM "accounting_open_lines" o
    JOIN "accounting_accounts" a ON a."tenant_id" = o."tenant_id" AND a."id" = o."account_id";

-- =====================================================================
-- 9. Fechar e reabrir. A API confere as pendências e se o mês terminou, na mesma fotografia dos dados (REPEATABLE READ) que
--    a gravação usa; o banco garante a ordem, as contas definidas e o equilíbrio. O que for lançado durante o fechamento
--    entra no mês seguinte.
-- =====================================================================
CREATE FUNCTION "accounting_close"(p_month date, p_note text, p_warnings jsonb, p_closed_by uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  -- As visões cruzam a rede inteira de uma vez: sem isto, uma estatística velha troca a junção por hash por um laço de horas.
  SET enable_nestloop = off
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_closing uuid := uuidv7();
  v_open date;
BEGIN
  IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'accounting_close: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sl:accounting:' || v_tenant::text, 0));
  -- Na fotografia antiga, o início trocado enquanto o fechamento esperava a trava vira erro de concorrência.
  PERFORM 1 FROM public.accounting_settings s WHERE s.tenant_id = v_tenant FOR UPDATE;
  SELECT p.open_from INTO v_open FROM public.accounting_periods p WHERE p.tenant_id = v_tenant;
  IF v_open IS NULL OR v_open <> p_month THEN
    RAISE EXCEPTION 'accounting_month_order: só o primeiro mês aberto pode ser fechado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_month_order';
  END IF;

  WITH line AS MATERIALIZED (
    SELECT o.* FROM public.accounting_open_lines o
     WHERE o.tenant_id = v_tenant AND o.posted_on < (p_month + interval '1 month')::date
  ), last AS (
    SELECT e.legal_entity_id, max(e.number) AS number
      FROM public.accounting_entries e
      JOIN public.accounting_closings c ON c.tenant_id = e.tenant_id AND c.id = e.closing_id AND c.reopened_at IS NULL
     WHERE e.tenant_id = v_tenant GROUP BY e.legal_entity_id
  ), head AS MATERIALIZED (
    SELECT uuidv7() AS id, h.*, coalesce(t.number, 0)
             + row_number() OVER (PARTITION BY h.legal_entity_id ORDER BY h.posted_on, h.kind, h.source_id) AS number
      FROM (SELECT l.legal_entity_id, l.kind, l.source_id, min(l.posted_on) AS posted_on, min(l.fact_on) AS fact_on,
                   min(l.description) AS description, min(l.document) AS document
              FROM line l GROUP BY l.legal_entity_id, l.kind, l.source_id) h
      LEFT JOIN last t ON t.legal_entity_id = h.legal_entity_id
  ), closing AS (
    INSERT INTO public.accounting_closings (tenant_id, id, month, closed_by, note, warnings, entries)
    SELECT v_tenant, v_closing, p_month, p_closed_by, p_note, p_warnings, (SELECT count(*) FROM head)
  ), entry AS (
    INSERT INTO public.accounting_entries (tenant_id, id, closing_id, legal_entity_id, number, kind, source_id, posted_on,
      fact_on, description, document)
    SELECT v_tenant, h.id, v_closing, h.legal_entity_id, h.number, h.kind, h.source_id, h.posted_on, h.fact_on, h.description,
           h.document
      FROM head h
  )
  INSERT INTO public.accounting_lines (tenant_id, entry_id, position, account_id, deductible, cost_center_id, unit_id, rule,
    amount)
  SELECT v_tenant, h.id, row_number() OVER (PARTITION BY h.id ORDER BY (l.amount > 0) DESC, l.rule, l.unit_id),
         l.account_id, coalesce(l.deductible, a.deductible), l.cost_center_id, l.unit_id, l.rule, l.amount
    FROM line l
    JOIN public.accounting_accounts a ON a.tenant_id = v_tenant AND a.id = l.account_id
    JOIN head h ON h.legal_entity_id = l.legal_entity_id AND h.kind = l.kind AND h.source_id = l.source_id;

  IF EXISTS (SELECT 1 FROM public.accounting_lines l
               JOIN public.accounting_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
              WHERE l.tenant_id = v_tenant AND e.closing_id = v_closing
              GROUP BY l.entry_id HAVING sum(l.amount) <> 0) THEN
    RAISE EXCEPTION 'accounting_unbalanced: um lançamento não fecha em débito e crédito'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_unbalanced';
  END IF;
  IF EXISTS (SELECT 1 FROM public.accounting_lines l
               JOIN public.accounting_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
               JOIN public.accounting_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
              WHERE l.tenant_id = v_tenant AND e.closing_id = v_closing
                AND a.system_key IN ('expense_unclassified', 'income_unclassified')
              GROUP BY l.account_id, e.legal_entity_id HAVING sum(l.amount) <> 0) THEN
    RAISE EXCEPTION 'accounting_unclassified: há lançamento sem conta definida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_unclassified';
  END IF;
  RETURN v_closing;
END
$$;
ALTER FUNCTION "accounting_close"(date, text, jsonb, uuid) OWNER TO sl_owner;

CREATE FUNCTION "accounting_reopen"(p_closing uuid, p_reason text, p_reopened_by uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_last uuid;
BEGIN
  IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'accounting_reopen: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sl:accounting:' || v_tenant::text, 0));
  SELECT c.id INTO v_last FROM public.accounting_closings c
   WHERE c.tenant_id = v_tenant AND c.reopened_at IS NULL ORDER BY c.month DESC LIMIT 1;
  IF v_last IS DISTINCT FROM p_closing OR p_closing IS NULL THEN
    RAISE EXCEPTION 'accounting_not_last: só o último mês fechado se reabre'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'accounting_not_last';
  END IF;
  UPDATE public.accounting_closings SET reopened_at = now(), reopened_by = p_reopened_by, reopen_reason = p_reason
   WHERE tenant_id = v_tenant AND id = p_closing;
END
$$;
ALTER FUNCTION "accounting_reopen"(uuid, text, uuid) OWNER TO sl_owner;

-- =====================================================================
-- 10. Permissões
-- =====================================================================
REVOKE ALL ON "accounting_rules" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_rules" TO sl_app;
REVOKE ALL ON "accounting_sale_facts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_sale_facts" TO sl_app;
REVOKE ALL ON "accounting_title_facts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_title_facts" TO sl_app;
REVOKE ALL ON "accounting_settlement_facts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_settlement_facts" TO sl_app;
REVOKE ALL ON "accounting_cash_facts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_cash_facts" TO sl_app;
REVOKE ALL ON "accounting_stock_values" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_stock_values" TO sl_app;
REVOKE ALL ON "accounting_stock_facts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_stock_facts" TO sl_app;
REVOKE ALL ON "accounting_consumable_facts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_consumable_facts" TO sl_app;
REVOKE ALL ON "accounting_facts" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_facts" TO sl_app;
REVOKE ALL ON "accounting_periods" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_periods" TO sl_app;
REVOKE ALL ON "accounting_open_lines" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_open_lines" TO sl_app;
REVOKE ALL ON "accounting_ledger" FROM PUBLIC, sl_app, sl_readonly;
GRANT SELECT ON "accounting_ledger" TO sl_app;
REVOKE ALL ON FUNCTION "accounting_close"(date, text, jsonb, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "accounting_close"(date, text, jsonb, uuid) TO sl_app;
REVOKE ALL ON FUNCTION "accounting_reopen"(uuid, text, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "accounting_reopen"(uuid, text, uuid) TO sl_app;

COMMIT;
