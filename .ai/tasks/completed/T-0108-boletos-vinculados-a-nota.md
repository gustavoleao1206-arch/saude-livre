---
id: T-0108
titulo: Boletos vinculados à nota em Contas a pagar
branch: feature/claude-boletos-notas
worktree: ../saude-livre-worktrees/boletos-notas
base: develop@d6c0ded0
contrato: 0.94.0 (`boleto-linking.ts`, `finance-titles.ts`, `finance-title-documents.ts`)
depende_de: []
criada_em: 2026-12-23
---

# T-0108 — Boletos vinculados à nota em Contas a pagar

## Objetivo
Ligar os boletos à conta que a nota já criou, dividindo o saldo em parcelas, sem criar outra despesa. ADR-0071.

## Arquivos reservados (trava)
- `packages/contracts/src/{boleto-linking,finance-titles,finance-title-documents,problems,audit}.ts`
- `apps/api/prisma/migrations/20261226*`, `apps/api/src/modules/finance/**` (menos caixa e conciliação),
  `apps/api/src/core/documents/boleto-fields.ts`
- `apps/web/src/features/finance/{boletos,documents,workspace}/**`, `titles.tsx`, `apps/web/src/mocks/commerce/*title*`
- Fora: recebimento de vacinas e estoque (T-0107).

## Telas, estados e permissões
- "Ler documento" e "Vincular boletos" / "Parcelar saldo" na conta. Chave `BOLETO_LINKING_UNITS`.
- `finance.write` na unidade da conta para vincular; `finance.read` para ver; `finance.approve` também para desfazer ou
  trocar o boleto de uma conta aprovada. Conta paga ou conciliada não muda.

## Critérios de aceite
Os 12 testes da seção 9 do pedido do proprietário (resultado em `.ai/reports/T-0108-review.md`).

## Testes
Contratos, API com banco (inclusive concorrência e isolamento), componentes, E2E com a API fictícia e E2E real.

## Histórico
- 2026-12-23 — criada (in-progress), depois do diagnóstico com dados sintéticos.
