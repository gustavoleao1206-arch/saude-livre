# C-14 (Etapa 4b) — plano de execução

_Início em 14/11/2026, autorizado pelo proprietário ("Pode começar"). A proposta é `.ai/architecture/M05-M06-vendas-financeiro.md` (seções 2.1 itens 13–19 e 21, 2.3, 2.4.9–2.4.14, 3.1, 4.1, 4.4 a 4.6). Este arquivo guarda as decisões de implementação e o andamento, para não se perderem entre as sessões._

## Partes

| Parte | Conteúdo | Situação |
|---|---|---|
| 1 | Contratos 0.6.0 (empresas e contratos), permissões `companies.read` e `companies.manage` com o seed, migração das empresas e contratos, API `/client-companies` e `/company-contracts`, isolamento e testes | feita (migração `20261114210000_m05_empresas_contratos`; `test/commerce/companies.e2e.test.ts`) |
| 2 | Venda à empresa pelo contrato: preço do contrato, beneficiário opcional (decisão 9), sem pagamento no balcão, fatura na confirmação (títulos `sale_invoice` pelas parcelas e pelo prazo), cancelamento reduz os títulos da última parcela; o já baixado vira crédito a pagar à empresa | pendente |
| 3 | Títulos: lista, detalhe, lançamento manual (a receber e a pagar), conferência (`to_review` → `open`), aprovação (outra pessoa, decisão 12), cancelamento (`finance.approve`), chave PIX da devolução (`payment-key`, auditada) | pendente |
| 4 | Baixas: lote simples e agrupado (empresa ou adquirente, com débitos do adquirente e linha de ajuste), estorno por outra pessoa; transferências entre contas do mesmo CNPJ e depósito pelo trânsito; extrato da conta | pendente |
| 5 | Contas a pagar das notas do M04 (duplicatas do XML, marcas, aprovação dispensada pela decisão 12, estorno do recebimento cancela os não pagos); fluxo de caixa; alertas da 4b; conferência do razão completa; pendências da 4a (N2 PIX que não chegou, N8 devolução com o Financeiro, S5 titular da chave, S12 NSU do estorno) | pendente |

Depois: T-0014 (telas da 4b, Codex), C-15b (fachadas, API fictícia, E2E de ponta a ponta, roteiro), revisão da 4b e homologação.

## Decisões de implementação (parte 1)

- **Empresas** (`client_companies`): CNPJ único na rede (numérico ou alfanumérico, `CnpjSchema`); razão social; nome fantasia, inscrições estadual e municipal, e-mail de cobrança, endereço e contato opcionais. Lista mínima (CNPJ, razão social, nome fantasia, situação) para `companies.read`; o contato só no detalhe, para `companies.manage`, com a leitura auditada (`client_company.contact_viewed`).
- **Busca:** `GET /client-companies?q=` (CNPJ ou nome). A proposta previa `POST /search` para não pôr dado na URL, mas CNPJ e razão social de empresa não são dado pessoal; o filtro por texto fica na URL como nos fornecedores.
- **Contratos** (`company_contracts` + `company_contract_prices`): número por tenant (trava consultiva + maior + 1); unidade responsável; vigência (início e fim opcional); prazo em dias (0–180); parcelas (1–12); multa (%) e juros de mora (% ao mês) só sugeridos na baixa; modalidade `prepaid` (o pós-pago vem com as aplicações, decisão 8); preço por item, único por item.
  - Situações: `draft` → `active` → `ended`; `draft`/`active` → `cancelled` só sem venda (`contract.has_sales`). Edição só no rascunho (preços incluídos). Ativar exige ao menos um preço e a empresa ativa.
  - Quem vê: `companies.read` na unidade do contrato (ou de rede). Quem gere: `companies.manage` (rede).
- **Número do contrato:** sequência por rede (o da venda é por unidade).
- **Banco (`company_contracts_guard`):** transições; termos e carimbo da ativação só mudam no rascunho; a ativação exige preço e trava a empresa para leitura (a desativação simultânea espera); o cancelamento conta as vendas `awaiting_approval`, `confirmed` e `cancelled` (o rascunho não prende o contrato: a confirmação dele é que confere o contrato, na parte 2). Preços: só com o contrato em rascunho (`company_contract_prices_guard`), sem UPDATE (a lista é substituída).
- **FKs da 4a:** `sales.company_id`, `dose_entitlements.company_id`, `finance_titles.company_id` e `finance_titles.contract_id` ganham as FKs; a venda leva a empresa do próprio contrato (FK composta `(tenant_id, contract_id, company_id)`).
- **Encerramento pela data:** não há rotina que encerre o contrato vencido. O contrato ativo fora da vigência aparece com `inForce` falso e recusa venda (`contract.inactive`, parte 2); "encerrado" é sempre um ato de alguém, com motivo.
- **Fica para a parte 2:** o teste de `contract.has_sales` com venda de verdade (a venda à empresa nasce lá).

