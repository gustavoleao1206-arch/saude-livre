---
id: T-0063
titulo: Ler o documento para digitar o mínimo (contas a pagar, despesas fixas e fornecedor pelo CNPJ)
responsavel: codex
branch: feature/codex-T-0063-leitura-de-documentos
worktree: ../codex-T-0063
base: feature/claude-leitura-documentos (o backend, a fachada e os mocks do ADR-0037)
prompt: .ai/prompts/codex/T-0063-leitura-de-documentos.md
contrato: 0.39.0 (document-reading.ts, payment-codes.ts, finance-titles.ts: paymentCode, suppliers.ts: SupplierCnpjLookup, settings.ts: documentAiReadsPerMonth)
depende_de: [ADR-0037]
criada_em: 2026-12-03
---

# T-0063 — Ler o documento para digitar o mínimo

## Objetivo
Pedido do proprietário (03/12/2026): "INCLUA NOS MODULOS BOTOES ONDE O OPERADOR DIGITE O MINIMO POSSIVEL". Esta
tarefa faz as telas da primeira etapa do ADR-0037: o botão "Ler documento" em Contas a pagar (PDF, foto ou XML), o
código de pagamento no título, a conta do mês da despesa fixa, o fornecedor pelo CNPJ e o limite mensal da IA nas
Configurações de segurança. O backend, as fachadas e os mocks são do Claude.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0063.json`.

## Critérios de aceite (resumo)
- "Ler documento" abre o lançamento manual preenchido, com as marcas "lido do documento" e os avisos; nada é salvo
  sem a pessoa conferir.
- O código de pagamento é conferido na tela, preenche valor e vencimento, aparece no detalhe com "Copiar código".
- A despesa fixa oferece atualizar a conta do mês.
- O fornecedor novo é preenchido pela Receita a partir do CNPJ; o já cadastrado é apontado.
- O limite mensal da IA nas Configurações de segurança, com o uso do mês.

## Histórico
- 2026-12-03 — criada (pending)
- 2026-12-03 — em andamento (in-progress); executada da worktree feature/claude-leitura-documentos, por isso o caminho relativo a ela
- 2026-12-03 — rodada 1 revisada: o link de cadastro do fornecedor perdia o rascunho e levava o CNPJ na URL; rodada 2 (`T-0063-r2`) com o cadastro no mesmo lançamento
- 2026-12-03 — aprovada (completed); parecer em `.ai/reports/T-0063-review.md`
