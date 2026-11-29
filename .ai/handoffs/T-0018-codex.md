# T-0018 — Teto somado no título e desconto a pagar

## O que mudou

- `apps/web/src/features/finance/settlements.tsx`: `ChargesLimit` usa as linhas não estornadas do detalhe já carregado por `SelectedSettlement`, mais a linha em edição, em `settlementTitleChargesCents`. Sem chamadas adicionais à API. Preservadas as exclusões de `acquirer_debit`, `refund` e `sale_credit` e a condição de autorização suficiente por outra pessoa.
- O resumo informa o livre de 5% por linha, somado; a pagar explica que juros/multa exigem autorização e que o desconto inteiro entra no teto quando excede o livre. Mostra autorização e uso nas baixas anteriores não estornadas. O livre do desconto é calculado separadamente porque o contrato retorna `free = 0` a pagar.
- Preservados literalmente os dois avisos exigidos: “Este valor passa do limite livre ou autorizado. Solicite autorização no detalhe do título antes de confirmar a baixa.” e “Quem autorizou não registra esta baixa acima do livre.”
- `apps/web/src/mocks/commerce/settlements.ts`: soma as linhas anteriores não estornadas do banco do mock à nova; erro a pagar em `lines.N.interest` se houver juros/multa, senão em `lines.N.discount`. Mensagens iguais às da API.
- `apps/web/src/features/finance/titles.tsx`: aviso “Você alterou o valor” exige também `status === "open"`, além de `approvalRequired` e das condições existentes.
- `apps/web/tests/commerce/review-063.test.ts` e `review-063-screens.test.tsx`: acrescentados 10 casos de regressão; atualizado o texto do resumo e a autorização do teste anterior para cobrir o total acumulado de R$ 3,50.

## Cobertura

- Receber e pagar: R$ 100,00 / desconto R$ 5,00 aceitos; R$ 50,00 / R$ 2,51 recusados no desconto; R$ 100,00 / R$ 99,99 recusados. Autorização total R$ 7,50 insuficiente; R$ 10,00 de outra pessoa aceita os R$ 2,51. Quem autorizou continua impedido de registrar acima do livre, com mensagem exata.
- Pagar: autorização R$ 5,00, primeira baixa com R$ 2,00 e segunda com R$ 3,01 recusada em juros; cobertos juros e multa. Estorno libera esse uso do teto.
- Estorno também retira o principal da base livre; recusas não alteram o banco do mock.
- Tela: segunda baixa com juros ou descontos usa o detalhe; valor exatamente no teto não avisa, um centavo acima avisa; juros estornados não contam; resumo informa desconto a pagar. Teste verifica uma única chamada ao detalhe.
- Aviso de alteração do valor ausente em “a conferir”, presente em “em aberto” aguardando aprovação, ausente depois da aprovação por outra pessoa.

## Validação

Comandos executados na raiz da worktree, sem rede e sem dependências novas. Guia local do Next.js lido: `apps/web/node_modules/next/dist/docs/01-app/01-getting-started/05-server-and-client-components.md`. Contratos, serviço, migração e teste de referência da API consultados somente para leitura.

### Lint — saída 0

```text
$ pnpm --filter @sl/web lint
$ eslint .
```

### Tipos — saída 0

```text
$ pnpm --filter @sl/web typecheck
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### Prettier — saída 0

```text
$ pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
Checking formatting...
All matched files use Prettier code style!
```

### Testes da revisão — saída 0

```text
$ pnpm --filter @sl/web test tests/commerce/review-063.test.ts tests/commerce/review-063-screens.test.tsx
Test Files  2 passed (2)
     Tests  55 passed (55)
  Duration  1.48s
```

### Suíte completa — execução padrão com falha intermitente fora do escopo

```text
$ pnpm --filter @sl/web test
Test Files  1 failed | 83 passed (84)
     Tests  1 failed | 1728 passed (1729)
  Duration  17.55s
```

Saída 1: `tests/supplies/round2-screens.test.tsx:106`, “preserva fornecedor atual missing e permite mudar só observações”, consulta imediata por texto de licença. Uma execução anterior falhou na variante `expired` da mesma asserção. A opção do fornecedor pode aparecer antes do badge de licença carregado assincronamente. Arquivos de compras/fornecedores e seus testes não foram alterados, pois estão fora da T-0018.

Diagnóstico isolado, saída 0:

```text
$ pnpm --filter @sl/web test tests/supplies/round2-screens.test.tsx
Test Files  1 passed (1)
     Tests  33 passed (33)
  Duration  2.14s
```

Na primeira execução, as novas fixtures também revelaram ausência de `counterparty.id` e principal acima do saldo líquido do cartão. Corrigidos para `id: null` e R$ 60,00; tipos e os 55 testes da revisão passaram nas execuções subsequentes. Primeira suíte: 6 falhas / 1.723 aprovados, incluindo a falha de fornecedores.

O Vitest emite aviso existente de `vite-tsconfig-paths` (resolução agora nativa no Vite); nenhuma configuração ou dependência alterada.

### Suíte completa com um worker — saída 0

```text
$ pnpm --filter @sl/web test --maxWorkers=1
Test Files  84 passed (84)
     Tests  1729 passed (1729)
  Duration  96.81s
```

Todos os testes passaram nessa execução, sem exclusões nem alteração da configuração. A execução padrão paralela continua com a ressalva de instabilidade descrita acima; não é declarada aprovada.

## E2E e escopo

E2E não executados: o prompt da T-0018 determina execução pelo Claude fora do sandbox. Sem commits, alterações de branch ou arquivos do Claude editados.

## Solicitações ao Claude

- Verificar a espera assíncrona pelo badge no teste de fornecedores citado, fora do escopo desta tarefa, caso a instabilidade persista no ambiente de revisão.
- Executar os E2E conforme combinado no prompt.

## Verificação de escopo — saída 0

```text
$ node scripts/scope-guard.mjs --branch feature/codex-T-0018 --files apps/web/src/features/finance/settlements.tsx,apps/web/src/features/finance/titles.tsx,apps/web/src/mocks/commerce/settlements.ts,apps/web/tests/commerce/review-063.test.ts,apps/web/tests/commerce/review-063-screens.test.tsx,.ai/handoffs/T-0018-codex.md
scope-guard: usando escopo específico de T-0018 (.ai/scope/T-0018.json).
scope-guard: 6 arquivo(s) verificados na branch feature/codex-T-0018 — todos no escopo de T-0018.

$ git diff --check
(sem saída; código 0)
```
