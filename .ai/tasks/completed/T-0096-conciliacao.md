---
id: T-0096
titulo: Conciliação bancária e de cartões
branch: feature/claude-conciliacao
worktree: ../saude-livre-worktrees/conciliacao
base: develop@a15b91c8
contrato: 0.78.0 (`bank-reconciliation`)
depende_de: [T-0095]
criada_em: 2026-12-20
---

# T-0096 — Conciliação bancária e de cartões (Lucro Real, etapa 7)

## Objetivo
Comparar o extrato do banco (OFX) e os recebimentos de cartão com o que está no CRM, mostrar o que não bate e resolver cada diferença ali
mesmo. Decisões no ADR-0059.

## Arquivos reservados (trava)
`apps/api/src/modules/finance`, `apps/api/src/modules/accounting/accounting-closing.service.ts`, `apps/api/src/bootstrap.ts`,
`apps/web/src/features/finance`, `apps/web/src/mocks/commerce`, `packages/contracts/src/{bank-reconciliation,finance-settlements,accounting}.ts`.

## Tela, estados e permissões
| Tela | Permissão |
|---|---|
| `/financeiro/conciliacao` (nova), com as abas Banco, Cartões e Documentos | ver, `finance.read`; enviar, conciliar e desfazer, `finance.write` |

Conta bancária sem unidade: só a rede. Lançamento do banco: a conciliar, conciliado ou ignorado.

## Critérios de aceite
- O extrato OFX entra pela tela; o mesmo arquivo, ou outro com dias repetidos, não duplica lançamento.
- Arquivo de outra conta é recusado.
- A soma dos dois lados é igual ao centavo, conferida no banco de dados.
- As sugestões aparecem para confirmar; nada é conciliado sozinho.
- PIX do balcão, conta aprovada, repasse de cartão, depósito, transferência e tarifa se resolvem na própria tela, com a data do banco.
- Lançamento conciliado não é estornado sem desfazer a conciliação.
- A diferença entre o saldo do banco e o do CRM aparece explicada.
- O fechamento do mês avisa o que falta conciliar e a conta sem extrato.
- CPF, e-mail e telefone do histórico do banco ficam mascarados.

## Testes
Contratos: `bank-reconciliation.test.ts` (leitor de OFX, repetição e sugestões). API: `test/commerce/bank-reconciliation.e2e.test.ts`, isolamento,
RLS, eliminação da rede e desempenho. Web: `tests/finance/reconciliation.test.tsx` e `e2e/reconciliation.spec.ts`.

## Histórico
- 2026-12-20 — criada e iniciada (autorização do proprietário: "Pode começar")
- 2026-12-20 — duas revisões independentes com 32 achados, todos tratados (`.ai/reports/etapa7-revisao.md`)
- 2026-12-20 — concluída e integrada na `develop`, sem publicar
