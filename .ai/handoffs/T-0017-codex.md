# T-0017 — Ajustes da revisão da T-0014-r3

## O que mudou

- **Fila de aprovações:** removidas a listagem e as leituras de vendas para montar os cartões e o diálogo de decisão. `RequestDetails` usa `customerKind`, `invoice` e `total` do pedido para mostrar a fatura atual e a redução. O aviso de fatura indisponível aparece somente no cancelamento de empresa com fatura vazia.
- **Decisão sobre pagamentos:** a aprovação não é renderizada para quem recebeu qualquer pagamento do plano de devolução ou o pagamento a corrigir. A explicação aparece também quando o pedido não é elegível. A recusa `sale.self_approval` continua exibindo o `detail` pelo tratamento de erros existente.
- **Troca da devolução:** nenhuma leitura de venda por linha. Ao abrir a ação, somente a venda escolhida é carregada, com carregamento, erro/repetição e verificação da participação antes de mostrar o formulário.
- **Depósito:** formulário local em `transfers.tsx`, usando React Hook Form e os componentes existentes. O botão de envio não é renderizado quando o depositante informa diferença. O envio verifica novamente o valor submetido, inclusive por Enter ou evento de submit. A pessoa pode corrigir o valor e confirmar normalmente. Mantidos confirmação explícita, validação do contrato, erros de campo, `detail` e proteção contra envio duplicado. Nenhum formulário compartilhado fora do escopo foi alterado.
- **Títulos:** quem alterou o valor não vê “Aprovar pagamento” e recebe explicação; quem conferiu pode cancelar título manual/legado sem baixa, desde que não seja quem lançou. As demais condições de situação e permissão permanecem.
- **Baixa:** seleção memoizada na lista; formulário identificado pelos ids selecionados e linhas memoizadas. Uma renderização do pai preserva a edição em curso. Trocar a data continua recalculando as sugestões de multa/juros; trocar os ids inicia outro formulário.
- **Mocks:** `requestBase` inclui a fatura da empresa e a reconciliação mantém a fatura dos pedidos atualizada após baixas. A alteração de valor guarda id e nome no metadado do título, preservando o nome para outros leitores e em edições posteriores. Alertas de devolução, depósito e sangria reproduzem os textos e valores da API. Revelação da chave não restringe situação/origem: recusa a ausência da chave com `finance.invalid_transition` e `Esta devolução não tem chave PIX.`, mantendo autorização e auditoria.
- **Teste de CNPJ/unidade:** as duas verificações de visibilidade agora refazem a consulta dentro de `waitFor`, sem alterar a tela.

## Cobertura de regressão

| Item | Testes |
| --- | --- |
| Fila sem leituras de venda, fatura atual/reduzida, aviso apenas para empresa | `review-061-screens.test.tsx` e `review-054-screens.test.tsx`: spies de `list/get`, cartão e diálogo, fatura vazia e pessoa |
| Recebedor não aprova e `sale.self_approval.detail` | `review-054-screens.test.tsx`: correção, cancelamento com devolução e recusa da API |
| Troca sob demanda | `review-054-screens.test.tsx`: zero leituras antes de abrir, uma leitura da venda escolhida e impedimento do aprovador |
| Depósito com diferença | `review-063-screens.test.tsx`: botão ausente do DOM, Enter e submit não chamam fachada, valor corrigido permite confirmar |
| Alteração do valor e cancelamento | `review-063-screens.test.tsx`: alterador impedido, outra pessoa pode aprovar, conferente pode cancelar e criador não pode |
| Baixa estável | `review-061-screens.test.tsx`: edita multa/juros, renderiza o pai com novos arrays/objetos e preserva os valores; testes anteriores mantêm recálculo por data |
| Mock alinhado | `review-064.test.ts`: fatura atual após baixa, nome do alterador, alertas com valor, chave nos estados aberto/baixado/cancelado, ausência da chave e auditoria |
| CNPJ/unidade | `tests/admin/screens.test.tsx`: criação reflete nas tabelas com nova consulta a cada tentativa |

## Validação

Comandos executados sem rede e sem instalar dependências. Saídas finais abaixo. As execuções intermediárias identificaram ajustes necessários nas novas fixtures e na declaração do manipulador de envio; foram corrigidos antes da validação final. O teste de baixa usa a mesma sessão e altera as props do formulário para representar uma renderização do pai, sem simular troca de sessão.

### lint — código de saída 0

```bash
pnpm --filter @sl/web lint
```

```text
$ eslint .
```

### typecheck — código de saída 0

```bash
pnpm --filter @sl/web typecheck
```

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### test — código de saída 0

```bash
pnpm --filter @sl/web test
```

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0017/apps/web


 Test Files  84 passed (84)
      Tests  1719 passed (1719)
   Start at  00:04:08
   Duration  17.60s (tests 50%, environment 22%, import 17%, setup 7%, transform 3%)

    Isolate  84 workers spawned · ~507ms startup each (spawn + environment, per file)
             at least ~2.77s faster with isolate: false — reuses workers across files instead of one per file
```

### prettier — código de saída 0

```bash
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
```

```text
Checking formatting...
All matched files use Prettier code style!
```

### scope — código de saída 0

```bash
node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0017
```

```text
scope-guard: usando escopo específico de T-0017 (.ai/scope/T-0017.json).
scope-guard: 16 arquivo(s) verificados na branch feature/codex-T-0017 — todos no escopo de T-0017.
```

`git diff --check`: executado, código 0, sem saída.

O aviso de `vite-tsconfig-paths` é informativo da configuração existente. Nenhuma configuração ou dependência foi alterada.

## Solicitações ao Claude

Executar os E2E fora do sandbox, conforme definido na T-0017. Não foram executados aqui. Sem solicitações de dependências ou alterações de contrato.

## Escopo e entrega

16 arquivos, todos no escopo específico da T-0017. API, contratos, fachadas, configurações e arquivos de suporte do Claude foram somente consultados/importados. Sem rede, commits, push ou alterações de branches. Alterações disponíveis na worktree para revisão e commit pelo Claude.
