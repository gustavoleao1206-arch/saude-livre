---
id: T-0099
titulo: Preços e serviços — tela nova de consulta e alteração de preços
branch: feature/claude-precos-servicos
worktree: ../saude-livre-worktrees/precos-servicos
base: develop@7f14a3ae
contrato: 0.83.0 (`sale-price-table`: `GET /sale-prices/table`)
depende_de: []
criada_em: 2026-12-21
---

# T-0099 — Preços e serviços: tela nova de consulta e alteração de preços

## Objetivo
Quem atende lê o preço de cada vacina de relance, acha o item pela busca e confere o histórico sem sair da lista; quem gere muda o preço vendo
a diferença antes de confirmar. Pedido do proprietário de 21/12/2026 (`Prompt_Claude_Precos_e_Servicos_CCA_Saude.txt`). Decisões no ADR-0062.

## Arquivos reservados (trava)
`packages/contracts/src/sale-price-table*`, `apps/api/src/modules/sales/{sales-config.service,sales-config.controller,price-table.test}.ts`,
`apps/api/test/commerce/price-table.e2e.test.ts`, `apps/web/src/features/sales/{prices,price-parts,desk-shell,shared}.tsx`,
`apps/web/src/features/sales/price-table/**`, `apps/web/e2e/precos*.spec.ts`, `apps/web/tests/commerce/prices-workspace.test.tsx`.
Acréscimos pequenos na fachada e no mock de vendas, na API fictícia, na rota de isolamento, no `playwright.config.ts`, na CI e no `.env.example`.

## Telas, estados e permissões
| Tela | Permissão |
|---|---|
| `/vendas/precos`, aba Preços: lista, busca, filtros, ordem e histórico | `sales.read` na unidade |
| "Novo preço", "Novo preço com este valor" e excluir o agendado | `sales.prices.manage` de rede |
| Aba Serviços: cadastrar, alterar, desativar e reativar | `sales.read`; gravar, `sales.prices.manage` de rede |
| Aba Alçadas | `admin.settings.manage` de rede |

Estados: carregando, falha com "Tentar novamente", nenhum preço na unidade, nenhum resultado com "Limpar filtros", sem preço vigente (só
agendado) e troca agendada.

## Critérios de aceite
- 1300 × 950 com o menu aberto, zoom 100%: ao menos 8 itens inteiros na primeira tela; nada de R$, valor, data ou palavra curta quebrados.
- 1366 × 768, 1024 × 768 e 390 × 844: sem rolagem lateral e sem texto ou botão sobrepostos.
- As duas Hepatite A distintas, o valor inteiro do HPV e o nome comprido da tríplice viral sem empurrar as ações das outras linhas.
- Busca sem acento, filtros, ordem numérica, troca de unidade e volta do histórico funcionam; o preço da linha é o da venda nova.
- Cancelar não grava; o imediato atualiza a lista; o futuro não troca o preço antes da hora; quem não gere continua sem as ações de gestão.
- As abas Serviços e Alçadas, os atalhos do comercial e as aprovações continuam funcionando.
- Com a variável desligada, nada muda na tela de hoje.

## Testes
Resultados em `.ai/reports/T-0099-review.md`.

## Histórico
- 2026-12-21 — criada e iniciada (pedido do proprietário, pela sessão principal)
- 2026-12-21 — contrato, API, tela e testes concluídos; parecer escrito; enviada para a branch, esperando a integração pela sessão principal
