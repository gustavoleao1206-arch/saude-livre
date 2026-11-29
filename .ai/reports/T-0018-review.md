# Revisão da T-0018 (Claude): aviso do teto somado no título e desconto a pagar

**Parecer: aprovada (21/11/2026).** Mesclada no `develop`.

A T-0018 leva às telas e ao mock as regras F6 e F7 da revisão final da 4b (contratos 0.6.5), já na API e no banco desde 20/11.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 6 arquivos, todos no escopo da T-0018 |
| `pnpm check --e2e` na worktree (Prettier, lint, tipos, OpenAPI, segredos, auditoria) | ✅ |
| Vitest | ✅ contratos 156, web 1.729, API 958 |
| E2E com mocks e axe (fora do sandbox, porta 3216) | ✅ 215 de 215 |

O E2E de ponta a ponta (`finance-real.spec.ts`) roda na CI. Ele depende do aviso "Este valor passa do limite livre ou autorizado…", que ficou com o mesmo texto.

## Itens do prompt

| # | Item | Como ficou |
|---|---|---|
| 1 | Aviso do teto (`ChargesLimit`) | Usa o detalhe que `SelectedSettlement` já carrega: as linhas não estornadas e a autorização, mais a linha em edição, em `settlementTitleChargesCents`. Nenhuma chamada nova à API (o teste confere uma só) |
| 1 | Resumo | A pagar: juros e multa precisam de autorização, e o desconto é livre até 5 % do principal somado. A receber: desconto + retenções livres até esse valor. Mostra o já usado nas baixas anteriores e a autorização |
| 1 | Avisos que não mudam | Os dois textos ficaram iguais |
| 2 | Mock | Soma as linhas não estornadas do título com a nova. O campo do erro e as mensagens são os da API: a pagar, `interest` quando há juros ou multa, senão `discount` |
| 3 | "Você alterou o valor" | Só em "em aberto", esperando a aprovação. O teste cobre "a conferir", "em aberto" e "aprovado" |

**Testes novos:** 10 casos. O teste antigo de desconto a receber passou a autorizar R$ 3,50 em vez de R$ 1,00, porque o teto agora soma as baixas do título. A regra que ele confere ("o teto autorizado é o total, não o excedente") continua a mesma.

## Observações sem bloqueio

- No resumo do teto, "autorizado" e "sem autorização" começam com minúscula depois de um ponto. O texto também ficou longo. Fica para a próxima tarefa de telas do financeiro.
- O Codex viu falhar às vezes, na suíte paralela, o teste "preserva fornecedor atual missing…" (`tests/supplies/round2-screens.test.tsx:106`). Ele procura o selo da licença antes de ela carregar. Na verificação do Claude, passou. Fica para uma tarefa de compras.
