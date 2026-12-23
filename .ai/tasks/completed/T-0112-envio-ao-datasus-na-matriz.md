---
id: T-0112
titulo: Envio ao DATASUS — a tela da matriz
branch: feature/claude-datasus-matriz
worktree: ../saude-livre-worktrees/datasus-matriz
base: develop@1f016fdc
contrato: 0.95.0 (sem mudança)
depende_de: [T-0103, T-0105, T-0109]
criada_em: 2026-12-23
---

# T-0112 — Envio ao DATASUS: a tela da matriz

## Objetivo
Tela nova para `/aplicacoes/envios` e `/aplicacoes/envios/configuracao`, só na unidade matriz, com a filial intacta. Trabalho de interface: sem migração, sem mudança
de contrato, de API, de fila ou de transmissão. Decisões no ADR-0075.

## Arquivos reservados (trava)
`apps/web/src/features/official-records/**`, `apps/web/src/mocks/official-records/**`, `apps/web/tests/official-records/**`, `apps/web/e2e/envio-matriz.spec.ts`,
`docs/envio-datasus/MATRIZ.md`. Acréscimos pequenos em `e2e/support/{env,fake-api}.ts`, `app/(app)/layout.tsx`, `playwright.config.ts`, na CI, no `supervise.sh`, no
README da produção e no `.env.example`.
**De outras sessões, não se editam aqui:** `features/applications/center/**` (T-0111) e o módulo Pacientes (T-0110).

## Telas, estados e permissões
| Tela | O que mostra | Permissão |
|---|---|---|
| `/aplicacoes/envios`, na matriz | Situação do envio, quatro totais, filtros, fila e painel | `applications.read` |
| "Ver pendências da matriz" e o botão da configuração | Diagnóstico em três grupos | `admin.units.manage` na rede |
| `/aplicacoes/envios/configuracao`, na matriz | Diagnóstico, credencial e envio, só da matriz | `admin.units.manage` na rede |
| As mesmas rotas, na filial | A tela da T-0103, sem mudança | As de hoje |

Estados: carregando sem zeros, falha com os dados anteriores marcados, três vazios diferentes, sem permissão, homologação e demonstração.

## Critérios de aceite
- Os oito cenários da especificação, um a um, com evidência.
- Filial idêntica à de antes e nenhuma gravação nova.
- Nada de paciente, documento ou busca no endereço, no título ou no armazenamento.
- Claro e escuro em 1440, 1070, 768 e 390 px, sem rolagem lateral.
- Chave vazia por padrão. Nenhuma variável do envio muda.

## Testes
Resultados em `.ai/reports/T-0112-review.md`.

## Histórico
- 2026-12-23 — criada e construída. Não integrada: espera o OK do proprietário.
