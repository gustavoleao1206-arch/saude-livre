# T-0010 — Revisão final da Etapa 3

## Resumo

Ajustadas as telas de aprovação, apresentação de erros e cadeia de frio; mock alinhado às regras novas de estoque; acrescentados testes de domínio, componente e recarga no E2E. Alterações deixadas na worktree, sem commits, dependências novas ou acesso à rede externa. Contratos, API, fachadas, `src/lib/**` e `e2e/support/**` somente consultados/importados.

Lidos os contratos solicitados, CHANGELOG 0.4.3, serviços de referência, AGENTS.md da raiz e de `apps/web`, escopos global/T-0010 e guia local do Next.js 16 sobre Client Components.

**Pendências da integração:** o contrato não informa fornecedor em devoluções sem recebimento vinculado; a API de referência perde o vínculo do recebimento ao transferir doses entre recolhimentos. Detalhes e solicitações abaixo. E2E bloqueado pelo sandbox antes dos cenários.

## Arquivos

- `apps/web/src/features/purchases/shared.tsx`
- `apps/web/src/features/stock/operations.tsx`
- `apps/web/src/features/stock/cold-chain.tsx`
- `apps/web/src/mocks/supplies/stock.ts`
- `apps/web/src/mocks/supplies/stock-receipts.ts`
- `apps/web/src/mocks/supplies/cold-chain.ts`
- `apps/web/tests/stock/final-review.test.ts` (novo)
- `apps/web/tests/stock/final-review-screens.test.tsx` (novo)
- `apps/web/tests/stock/cold-chain.test.ts`
- `apps/web/tests/stock/domain.test.ts`
- `apps/web/tests/supplies/error-detail.test.tsx` (novo)
- `apps/web/e2e/stock.spec.ts`
- `.ai/handoffs/T-0010-codex.md`

## Entrega por item — telas

1. **Aprovações:** validade atual → nova e aviso de abrangência da rede, sem doses; chave da devolução agrupada de quatro em quatro caracteres e fornecedor obtido pelo recebimento vinculado; motivo de perda pelo catálogo; NF do estorno com link ao detalhe; apresentação, fabricante, doses por frasco, lote, validade e quantidade em cada linha do saldo inicial. Apresentações de lotes novos são consultadas pela fachada do catálogo, que exige `stock.read`. Cargas adicionais têm estado de erro e recarga. Teste confere os cinco tipos e ausência de doses na correção. Devolução sem vínculo informa que o fornecedor não veio no pedido, sem inferir pelo emitente da NF de devolução.
2. **Problem.detail:** `SupplyError` mantém a mensagem do catálogo e renderiza o detalhe abaixo, como texto React. Teste dedicado em suprimentos.
3. **Excursão pelo histórico:** cada leitura fora da faixa e não corrigida oferece “Bloquear lotes por excursão” a quem possui `stock.quality.release`. Reutiliza o diálogo existente. Teste desmonta a tela do Aplicador, monta a do Gerente e efetua o bloqueio; E2E alterado para `page.reload()` antes da ação no histórico.
4. **Liberação durante recolhimento:** mantida a lógica existente de ocultar “Liberar” e conservar descarte conforme a permissão da origem. Teste inicia recolhimento depois de abrir o diálogo de liberação, verifica mensagem `stock.lot_recalled`, remonta a tela, confirma ausência do botão e executa descarte com redução do saldo e bloqueio.

## Entrega por item — mock

1. **Encerrar recolhimento:** encerra o bloqueio anterior e registra transferência para outro recolhimento ativo; sem outro, restitui retenção de qualidade por temperatura de chegada ou quarentena. Vencidos continuam bloqueados. Duplicidade agora considera vacina/fabricante, permitindo coexistência. O mock preserva `receiptId` também nas transferências sucessivas; ver divergência da referência abaixo. Testes percorrem dois recolhimentos até o fim, com temperatura, quarentena ou sem qualidade, além de vencimento/descarte.
2. **Validade:** aprovação recusa recolhimento ativo; exige `stock.adjust` em toda unidade com saldo positivo, inclusive unidade ausente da sessão do aprovador. Falha usa `access.forbidden` e o detalhe exato solicitado. Testes verificam estado intacto nas recusas e aprovação por operador com alcance de rede.
3. **Falta em inventário:** baixa doses livres primeiro, depois bloqueios ativos por criação/id em ordem crescente, registrando cada movimento com seu bloqueio. Testes cobrem saldo totalmente bloqueado, mistura com disponível e rollback quando a falta alcançaria reservas.
4. **Total com recusas:** recusa soma acima do total + R$ 0,05; sem recusas mantém a comparação nos dois sentidos. Erro traz o detalhe da soma como a API. Testes cobrem aceitação nos limites, recusa acima da tolerância, recebimento parcial e atomicidade.
5. **Correção de leitura:** após 24h aceita o instante original e recusa outro instante antigo. Horário do formulário é somente leitura; envio conserva o ISO original, inclusive segundos e milissegundos. Correções também são permitidas em equipamento desativado, como a referência. A janela de novas leituras acompanha a tolerância de cinco minutos futuros existente na API; a regressão anterior foi ajustada para testar além dessa tolerância. Original e ligação à correção são preservados.
6. **Rede:** inclui unidade zerada com mínimo positivo e `belowMinimum: true`; omite combinações sem saldo e sem mínimo positivo como a API. Teste verifica unidade sem movimentos da vacina e total consolidado.
7. **Alertas:** recebimentos sem pedido, bonificações/doações e preço acima exigem `stock.adjust` na unidade. Bonificação usa “NF N recebida com bonificação ou doação”; sem pedido usa a mensagem específica da NF. Teste cria bonificação e entrada acima do pedido, verifica Gerente, Aplicador, Auditor e sessão sem ajuste na unidade ativa.
8. **Conversão:** aponta `items.N.lots.0.doses`; teste cobre itens 0 e 1 e rollback. O componente existente já associa essa rota ao campo: teste de tela verifica erro, foco e ausência de entrada parcial.

Os 21 novos testes de domínio reconciliam, após cada caso, saldo retornado, somas das três colunas do razão, doses de cada bloqueio, disponível e restrições de saldo. Mais seis testes de tela e um de erro: 28 casos novos.

## Verificações

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | Saída 0; sem erros ou avisos do ESLint. |
| `pnpm --filter @sl/web typecheck` | Saída 0; `next typegen && tsc --noEmit`. |
| `pnpm --filter @sl/web test` | Saída 0; **62 arquivos, 1.109 testes aprovados**, 17,67 s. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | Saída 0; todos os arquivos no padrão Prettier. |
| `WEB_PORT=3210 pnpm --filter @sl/web test:e2e` | Saída 1; servidor não iniciou: `listen EPERM: operation not permitted 0.0.0.0:3210`. Nenhum cenário executado. |
| `pnpm exec playwright test e2e/stock.spec.ts --list` (em `apps/web`) | Saída 0; 36 cenários descobertos. Apenas descoberta, sem execução. |
| `node scripts/scope-guard.mjs --base HEAD` | Saída 0; 13 arquivos, todos no escopo T-0010. |
| `git diff --check` | Saída 0. |

Logs: `/tmp/T-0010-{lint,typecheck,test,prettier,e2e,e2e-list,scope}.log`. Preservado o aviso preexistente do Vitest sobre `vite-tsconfig-paths`, sem mudar configuração/dependências.

Durante a implementação, as execuções dirigidas detectaram uma fixture sem preço acima do pedido e um seletor de botão com nome incorreto. A primeira checagem de tipos com os testes novos apontou a opção `exact`, que não pertence a `ByRoleOptions` da Testing Library. Corrigidos os testes e repetidos todos os quatro comandos finais de lint/tipos/testes/formatação; os resultados acima são os posteriores às correções.

## Desvios e solicitações ao Claude

1. **Fornecedor da devolução sem vínculo — requisito parcialmente atendido por limitação do contrato.** `StockRequestSchema` em `packages/contracts/src/stock.ts` não possui `supplierId` nem resumo de fornecedor. A API persiste `supplierId` ao criar a devolução, mas não o devolve em `stock-ops.service.ts` (`requestView`). Com `receiptId: null`, não há fonte autorizada para apresentar o nome. Solicitação: incluir um resumo de fornecedor no contrato/resposta do pedido e nas fachadas correspondentes. A tela atual mostra o fornecedor quando existe recebimento vinculado e explica sua ausência nos demais casos. Nenhum contrato foi alterado.
2. **Retenção de qualidade após recolhimentos sucessivos — divergência identificada na referência.** Em `stock-ops.service.ts`, `endRecall` chama `holdForRecall` quando encontra outro recolhimento; `stock-ledger.ts` não recebe nem grava `receiptId`. No encerramento seguinte, perde-se a possibilidade de identificar a temperatura/quarentena do recebimento original. O mock conserva o vínculo para cumprir a regra solicitada de só disponibilizar doses sem outra retenção, com regressão para esse caso composto. Solicitação: preservar `receiptId` nessa transferência na API e acrescentar teste de dois recolhimentos sobre entrada em qualidade.
3. **Executar E2E/axe fora do sandbox**, incluindo as seis combinações de tema/largura de `stock.spec.ts`. Não se declara E2E aprovado nesta entrega.
4. Revisar as alterações e realizar o commit pelo fluxo do Claude. Nenhuma autorização adicional ou dependência foi necessária para o trabalho dentro do escopo.
