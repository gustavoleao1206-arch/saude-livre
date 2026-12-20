---
id: T-0094
titulo: Apuração de CBS e IBS e retenções na fonte
branch: feature/claude-apuracao
worktree: ../saude-livre-worktrees/catalogo-fiscal
base: develop@bb6c2005
contrato: 0.76.0 (`withholdings`, `fiscal-withholdings`, `fiscal-assessments`)
depende_de: []
criada_em: 2026-12-19
---

# T-0094 — Apuração de CBS e IBS e retenções na fonte (Lucro Real, etapa 8)

## Objetivo
Juntar os débitos e os créditos de CBS e IBS do mês numa apuração por empresa, gerar a conta a pagar de cada imposto e separar as retenções
na fonte por tributo, do contrato e da conta até a base da EFD-Reinf. Decisões no ADR-0057.

## Arquivos reservados (trava)
`apps/api/src/modules/fiscal/{assessments,withholdings,credits,advance-taxes}`, `apps/api/src/modules/{finance,companies,accounting}`,
`apps/web/src/features/{fiscal,finance,companies,accounting}`, `apps/web/src/mocks/{commerce,fiscal}`, `packages/contracts`.

## Telas, estados e permissões
| Tela | Permissão |
|---|---|
| `/fiscal/apuracao` (nova) | `fiscal.assessment.read` na rede; fechar, reabrir, ajustar e informar, `fiscal.assessment.manage` |
| `/fiscal/retencoes` (nova) | `fiscal.read`, por unidade; o arquivo, `fiscal.export` na rede |
| Contrato da empresa: retenção na fonte | ver, `companies.read`; mudar, `companies.manage` na rede |
| Título e baixa: retenção por tributo | as permissões que já valem no Financeiro |
| Créditos de CBS e IBS: mês da apuração | as permissões que já valem em Créditos |

Estados da apuração: ano de teste, mês em andamento, espera o mês anterior, com pendência, pronta para fechar e fechada.

## Critérios de aceite
- 2026 só se consulta. Desde 2027, o mês fecha em ordem, com os avisos aceitos, e o servidor recusa quando o saldo mudou.
- O fechamento gera uma conta por imposto, que outra pessoa aprova. Reabrir cancela a conta não paga.
- Nenhuma alíquota é inventada: valor sem regra cadastrada no dia impede o fechamento.
- O contrato nasce sem retenção; ligar pede o motivo e fica na auditoria.
- A baixa a pagar não retém mais do que o previsto e aprovado em cada tributo.
- O Gerente não vê a apuração; vê as retenções da unidade dele.

## Testes
API: `test/fiscal/fiscal-assessments.e2e.test.ts`, `test/commerce/withholdings.e2e.test.ts` e `test/fiscal/note-payables.e2e.test.ts`.
Web: `tests/fiscal/assessments.test.tsx`, `tests/fiscal/withholdings.test.tsx`, `tests/fiscal/credits.test.tsx`,
`tests/api/assessments-data-layer.test.ts` e `e2e/apuracao.spec.ts`.

## Histórico
- 2026-12-19 — criada e iniciada (autorização do proprietário: "Etapa 8 e depois a 6")
- 2026-12-19 — revisada (12 achados corrigidos, `.ai/reports/etapa8-revisao.md`) e integrada na `develop`; publicar espera o proprietário
