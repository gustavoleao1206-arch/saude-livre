---
id: T-0066
titulo: Recebimento de estoque pela foto ou PDF da DANFE — o botão "Enviar a nota (XML, PDF ou foto)"
responsavel: codex
branch: feature/codex-T-0066-recebimento-pela-danfe
worktree: ../codex-T-0066
base: feature/claude-leitura-danfe (contratos 0.41.0)
prompt: .ai/prompts/codex/T-0066-recebimento-pela-danfe.md
contrato: 0.41.0 (nfe.ts: NfeDraftSchema; document-reading.ts: StockReceiptDocumentDraft e os avisos nfe_*)
depende_de: [ADR-0037]
criada_em: 2026-12-04
---

# T-0066 — Recebimento de estoque pela foto ou PDF da DANFE

## Objetivo

Decisão 7 da ADR-0037, aprovada pelo proprietário em 03/12/2026: receber o estoque pela foto ou pelo PDF da DANFE
quando não há o XML da nota.

A API, os contratos, a fachada (`stock.readReceiptDocument`) e a API fictícia estão prontos. Esta tarefa faz a tela:
- o botão "Ler a nota (foto ou PDF)" ao lado do XML, no formulário do recebimento;
- o formulário preenchido com o mesmo `draftFields` do XML, mais a sugestão do produto de cada item;
- os avisos da leitura.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0066.json`.

## Critérios de aceite (resumo)

- O botão aceita PDF e foto (no celular, abre a câmera ou a galeria). O XML continua no botão dele.
- A leitura preenche a nota, os itens e os lotes como o XML. O produto vem pelo GTIN ou pela sugestão da API, e as
  doses dos lotes usam o fator do produto escolhido.
- Os avisos aparecem (os gerais e os de cada campo). Sem a IA, a tela diz que os itens ficam para digitar.
- Erro do arquivo aparece junto do botão, com o foco nele. Nada é recebido sem "Confirmar recebimento".
- Acessível, a 375 px sem cortar.

## Histórico

- 2026-12-04: criada e em andamento (in-progress). Executada da worktree feature/claude-leitura-danfe, por isso o
  caminho é relativo a ela.
- 2026-12-04: rodada 1 entregue (commit 7d276e5 na branch do Codex): a leitura da foto ou do PDF, a sugestão do
  produto em `draftFields` e os avisos, ainda com os campos de arquivo nativos. O Claude corrigiu o ciclo do mock
  global do estoque nos testes (`features/stock/receipt-files.ts`).
- 2026-12-04: pedido do proprietário, "crie um botao de envio da nota": a r2 (`T-0066-r2.md`) troca os dois campos
  por um botão só, "Enviar a nota (XML, PDF ou foto)".
- 2026-12-04: aprovada na rodada 2 (`.ai/reports/T-0066-review.md`): commit 1b16d86 na branch do Codex e junção na
  feature/claude-leitura-danfe (3266c40). O Claude pôs os E2E da DANFE no `stock.spec.ts` (API fictícia) e no
  `supplies-real.spec.ts` (de ponta a ponta).
