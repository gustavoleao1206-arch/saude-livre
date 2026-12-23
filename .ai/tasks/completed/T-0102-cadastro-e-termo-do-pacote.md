---
id: T-0102
titulo: Cadastro de pacientes, responsáveis e o Termo do Pacote preenchido pela contratação
branch: feature/claude-cadastro-e-termo
worktree: ../saude-livre-worktrees/cadastro-e-termo
base: develop@584e5940
contrato: 0.87.0
depende_de: []
criada_em: 2026-12-22
---

# T-0102 — Cadastro de pacientes, responsáveis e o Termo do Pacote preenchido pela contratação

## Objetivo
A recepção cadastra cada pessoa uma vez e reaproveita os dados no orçamento, na venda e no Termo de Adesão ao Pacote de Vacinação, por seleção e
conferência. Pedido do proprietário de 22/12/2026. Decisões no ADR-0065.

## Arquivos reservados (trava)
`packages/contracts/src/package-{parties,contract,term-fields,term-model,term-build}.ts`, `apps/api/src/modules/package-terms/**`,
`apps/api/src/modules/sales/sale-parties.service.ts`, `apps/api/src/core/crypto/package-term.ts`, a migração
`20261222190000_m09_contratacao_e_termo`, `apps/web/src/features/patients/redesign/**`, `apps/web/src/features/packages/contract/**`,
`apps/web/src/features/packages/term-data.ts`, `apps/web/src/app/(app)/pacientes/[id]/pacotes/page.tsx`, `apps/web/e2e/cadastro-termo*.spec.ts`.
Acréscimos pequenos: `sales`, `packages`, `patients` (API, contratos e telas), mocks e API fictícia, `playwright.config.ts`, CI, `supervise.sh`,
`.env.example` e `infra/production/README.md`. O Financeiro (`/financeiro/**`) é de outra sessão e não foi tocado.

## Telas, estados e permissões
| Tela | Permissão |
|---|---|
| `/pacientes/novo`, `/pacientes/:id/editar` (ficha nova) | `patients.write` |
| Painel "Vincular responsável" | `patients.write`; a busca usa `patients.read` |
| `/pacientes/:id/pacotes` "Ver pacotes e termos" | `sales.read`, só as unidades em que a pessoa lê vendas |
| Contratação na venda e no orçamento | `sales.write` |
| `/vendas/:id/pacote/:item` contratação e termo | ler: `sales.read`; escolher, imprimir e enviar: `sales.write` |
| `/pacotes/termo` modelo oficial, representante e contato da unidade | `packages.manage`, na rede |

Estados do termo: orçamento (só prévia), com pendência, pronto, mudou desde a conferência, enviado, mudou depois do envio, assinado, cancelado e
sem provedor de assinatura. Cada tela tem carregando, falha, vazio e sem permissão.

## Critérios de aceite
- "Vincular responsável" e "Salvar" na primeira tela a 1366 × 768, no cadastro e na edição; no celular, sem o teclado cobrir as ações.
- Uma ficha completa chega à prévia do termo sem redigitar nada.
- Exatamente um devedor. Pagar nunca vira dívida, e o vínculo financeiro antigo também não.
- Corrigir um responsável a partir do termo volta ao mesmo termo, com a mesma venda.
- O documento enviado ou assinado reimprime idêntico.
- Com `PATIENTS_REDESIGN_UNITS` vazia, as telas anteriores funcionam como antes, e nenhuma escolha gravada se perde.
- Os oito testes da especificação, com o resultado individual no parecer.

## Testes
Resultados em `.ai/reports/T-0102-review.md`.

## Histórico
- 2026-12-22 — criada e iniciada (pedido do proprietário, pela sessão principal)
- 2026-12-22 — construída e revisada; aguarda o OK do proprietário para integrar, publicar (com backup) e ligar
- 2026-12-22 — integrada na `develop`, com o OK do proprietário ("Pode juntar") e a tela nova desligada; ainda não publicada (tem migração: exige o backup dele)
- 2026-12-22 — publicada às 21h38 (publicação 149, producao `4b0c6edf`), com o OK e o backup do proprietário; tela nova desligada nas duas unidades
- 2026-12-22 — ligada só na Serraria às 21h51 (reinício 150), com o OK do proprietário; falta conferir com login
