# T-0049 — Revisão do Claude ("Alterar" e "Excluir", parte 2: o financeiro)

**Parecer: aprovada na rodada 1** (29/11/2026). Na `feature/claude-financeiro-gerencial` entraram:
- as telas em `bf115f3`, squash de `e120cb1` da `feature/codex-T-0049-alterar-excluir-financeiro`;
- os E2E do Claude em `06d8ff0`.

## O que foi entregue

O componente único da T-0034 (`RecordActions` e `DeleteDialog`) nas telas do financeiro do mapa 5.2:

| Tela | "Alterar" | "Excluir" |
|---|---|---|
| A pagar e A receber (listas e detalhe) | o título do Financeiro | cancelar com motivo; com baixa, desabilitado com o caminho para a baixa |
| Despesas fixas | o modelo | apagar o rascunho; encerrar o modelo ativo |
| Baixas | — | estornar a linha, com motivo e por outra pessoa |
| Contas | — | inativar |
| Categorias | — | inativar; a do sistema fica desabilitada, com o motivo |
| Adquirentes | — | inativar |
| Configurações | os dados | — |
| Saldo inicial | — | rejeitar o pedido pendente |

As outras ações (aprovar, conferir, baixar, abater, reativar, revelar a chave) e os rótulos delas ficaram como estavam.

**Pendência da T-0034 resolvida:** o fluxo realizado do mock (`mocks/commerce/reports.ts`) agora segue a API. Deixa de fora as transferências entre contas e os estornos delas, e conta a diferença de chegada e o estorno dela. Tem os testes da transferência, do depósito com diferença e da sangria estornada.

## Revisão

- **Escopo:** verde, 19 arquivos.
- **Contratos e API:** sem mudança.
- **Regra de cada ação:** é a mesma que as telas já tinham. Ela agora vira o motivo do item desabilitado, e o item não some mais.
- **LGPD:** nada novo em URL, `localStorage` ou `console`.
- **E2E (`e2e/**` é do Claude):**
  - o "Estornar linha" das baixas virou "Ações → Excluir", com "Motivo" e "Confirmar exclusão";
  - os dois E2E que o usavam (`commerce-4b.spec.ts` e `finance-real.spec.ts`) foram ajustados em `06d8ff0`;
  - quem registrou a baixa agora vê o item desabilitado, em vez de o botão sumir.

## Testes executados pelo Claude

- **Web:** lint, tipos e 2.501 testes, todos passando. Inclui os 49 casos novos do Codex nas telas e os 4 do fluxo realizado no mock.
- **E2E com mocks no build de produção:**
  - comércio e financeiro (`record-actions`, `commerce-4b`, `finance-front-one` e `commerce`): 43 de 43, sendo 2 só na repetição, os instáveis conhecidos (o axe de `commerce.spec.ts:62` sob carga e a troca de perfil de `commerce.spec.ts:283`);
  - suíte inteira: 278 de 278, sendo 1 só na repetição (o axe de `packages-complete` sob carga).
- **E2E de ponta a ponta** (API real em produção, banco próprio `sl_fin_e2e_test`): 68 de 68, com o estorno da baixa pelo menu em `finance-real.spec.ts`. Um passou só na repetição: a preparação de `multiunit-real.spec.ts:225`, fora desta tarefa.
- **Não executado:** HawkScan (sem `HAWK_API_KEY`).

## Pendências

- **Partes seguintes da frente 2:** o caixa, as vendas, os cadastros, o estoque, as compras, a agenda, os pacientes e as aplicações. O número T-0050 está reservado para a parte 3.
