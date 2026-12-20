---
id: T-0095
titulo: Imobilizado e depreciação
branch: feature/claude-imobilizado
worktree: ../saude-livre-worktrees/imobilizado
base: feature/claude-apuracao@b5d4e2ed
contrato: 0.77.0 (`fixed-assets`)
depende_de: [T-0094]
criada_em: 2026-12-19
---

# T-0095 — Imobilizado e depreciação (Lucro Real, etapa 6)

## Objetivo
Cadastrar câmaras frias, geradores e equipamentos da empresa e lançar sozinha a depreciação de cada mês no Contábil, com a mudança de
unidade, a baixa e o mapa para o contador. Decisões no ADR-0058.

## Arquivos reservados (trava)
`apps/api/src/modules/accounting`, `apps/api/src/modules/finance/finance-category-rules.ts`, `apps/web/src/features/accounting`,
`apps/api/src/modules/dashboard`, `apps/web/src/mocks/accounting`, `packages/contracts/src/{fixed-assets,accounting,finance}.ts`.

## Tela, estados e permissões
| Tela | Permissão |
|---|---|
| `/contabil/imobilizado` (nova) | ver, `accounting.read`; cadastrar, corrigir, mudar de unidade e dar baixa, `accounting.manage`; o arquivo, `fiscal.export` |

Tudo de rede: o Gerente de unidade não vê. Situações do bem: ainda não entrou em uso, em uso, baixado e cadastro cancelado.

## Critérios de aceite
- A compra lançada no Contas a pagar aparece para cadastrar e pode virar vários bens, sem passar do valor dela.
- A depreciação começa no mês em que o bem entra em uso, é linear por mês inteiro e, na soma, fecha no custo ao centavo.
- Uso na vacinação é custo; uso administrativo é despesa.
- A mudança Matriz → Filial não afeta o resultado da empresa, e a quota do mês fica no destino.
- A baixa leva o valor contábil para o resultado e pode ser desfeita com motivo.
- Mês fechado não muda: a diferença entra no primeiro mês aberto.
- O resultado do painel gerencial é o da DRE: sem a compra, com a depreciação e a baixa.
- Vida útil menor que a da Receita gera aviso, sem impedir.

## Testes
API: `test/accounting/fixed-assets.e2e.test.ts`, isolamento, RLS e eliminação da rede. Contratos: `fixed-assets.test.ts`.
Web: `tests/accounting/assets.test.tsx`, `tests/api/accounting-data-layer.test.ts` e `e2e/accounting.spec.ts`.

## Histórico
- 2026-12-19 — criada e iniciada (autorização do proprietário: "Etapa 8 e depois a 6")
- 2026-12-19 — revisão independente com 17 achados, todos tratados (`.ai/reports/etapa6-revisao.md`)
- 2026-12-19 — concluída e integrada na `develop`, sem publicar
