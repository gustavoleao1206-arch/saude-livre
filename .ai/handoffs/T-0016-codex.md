# T-0016 — Decisões 20 a 27 da Etapa 4a

Entrega em 14/11/2026, na worktree `codex-T-0016`, branch `feature/codex-T-0016-decisoes-4a`. Alterações locais para revisão do Claude; nenhum commit, acesso à rede ou mudança de dependências.

## O que mudou, arquivo por arquivo

| Arquivo | Alteração |
| --- | --- |
| `apps/web/src/features/cash/review.tsx` | Consulta a sessão antes do relatório. Em `open`/`recount`, não solicita nem renderiza relatório, esperado ou diferença, inclusive de abertura. Permite contagem cega com justificativa; mostra esperado, contado e diferença da resposta após fechar. O botão de hoje permite que a API verifique as 2 horas e exibe `cash.session_active`. A fila reúne sangrias e suprimentos, com Entregar pelo valor integral e Recusar por `0.00` com nota obrigatória. Identifica autor, tipo e valor; oculta confirmação própria. O relatório liberado mostra o aviso textual de comprovante repetido. |
| `apps/web/src/features/cash/session.tsx` | Suprimento passa a ser pedido; texto explica que outra pessoa entrega. Lista aguardando entrega, entregue ou recusado e a nota. Exibe teto por lançamento e por sessão. Os formulários existentes mostram as mensagens de fechamento bloqueado e o `detail` da despesa. |
| `apps/web/src/features/sales/approvals.tsx` | Usa `SalePayment.received.userId` (nome efetivo no contrato 0.5.4) para ocultar Aprovar de quem recebeu o pagamento. Na correção usa o pagamento do pedido; no cancelamento busca a venda e filtra os pagamentos do plano. Mantém Rejeitar e explica o bloqueio. `decided.userId` também impede oferecer a troca da forma da devolução. |
| `apps/web/src/mocks/commerce/cash.ts` | Esperado/diferença nulos em uso; relatório recusado. Fechamento forçado verifica outro dia no fuso ou 2 horas desde abertura/último pagamento, pedido de transferência, despesa ou devolução. Pedido de suprimento não move saldo; entrega integral por outra pessoa lança cofre → caixa, recusa não lança. Verifica sessão/dia/saldo e bloqueia fechamento com pendência. Teto de despesas 3×, detalhes iguais aos da API e cálculo de `duplicateDocument` nas leituras, considerando a unidade inteira. |
| `apps/web/src/mocks/commerce/finance.ts` | Oculta saldo de todo caixa aberto/em recontagem para qualquer consultante. Aplica tetos de tolerância/despesa com erro no campo, exceto com `admin.settings.manage` de rede. |
| `apps/web/src/mocks/commerce/sales.ts` | Recusa aprovação pelo recebedor e troca da devolução pelo decisor, com `detail`. Recibos de pagamento e devolução respeitam vínculo ativo do cadastro de pacientes: pagador/dependente recebem nomes; terceiros recebem `Vacina` e beneficiário nulo. Inclui alerta `cash_supply_to_confirm` para quem pode confirmar. |
| `apps/web/src/mocks/commerce/sale-rules.ts` | Acrescenta 24/12 e 31/12 aos dias sem expediente bancário na previsão do cartão. |
| `apps/web/src/mocks/commerce/README.md` | Documenta o comportamento 0.5.4 e o controle de relógio utilizado no teste. |
| `apps/web/tests/commerce/review-054.test.ts` | 19 testes de regras: sigilo em aberta/recontagem para diferentes perfis, fronteira exata das 2 horas, virada de dia no fuso, pendência, concorrência, entrega parcial, confirmação própria, rollback por saldo insuficiente, recusa, sessão fechada/outro dia, controle duplo, teto/comprovante em outra sessão, tetos da configuração, recibos de pagamento/devolução com vínculo próprio/ativo/encerrado/terceiro e calendário. Invariantes do razão conferidas após cada teste. |
| `apps/web/tests/commerce/review-054-screens.test.tsx` | 22 testes de componentes, cobrindo as oito decisões: ausência de valores no DOM e de chamada de relatório, erro de caixa ativo e resultado posterior, fluxo/estados/erros do suprimento, alerta, Aprovar oculto, `detail` nas recusas, troca bloqueada, teto e comprovante repetido, erro acessível no campo de configuração, recibo de tela/impressão sem separadores vazios e recebível gerado pelo formulário de cartão nas duas vésperas. |
| `apps/web/tests/commerce/cash-finance.test.ts` | Atualiza suprimento para pedido + entrega por outra pessoa; submete contagem antes de consultar o relatório. |
| `apps/web/tests/commerce/contract-052-screens.test.tsx` | Confere os dados históricos da abertura após submeter a sessão; não exige mais relatório durante o uso. |
| `apps/web/tests/commerce/review-053.test.ts` | A troca de forma após aprovação passa a ser feita pelo Administrador, diferente do Gerente que decidiu. |
| `apps/web/tests/commerce/review-regressions.test.ts` | Recusa autor, solicitante e decisor na troca; testa sucesso com terceira pessoa. Financeiro recebe `cash.session_active` enquanto aberta e acessa relatório depois da contagem. |
| `apps/web/tests/commerce/review-screens.test.tsx` | Fecha à força somente após avançar o relógio ao dia seguinte, verifica resultado pós-fechamento, usa terceira pessoa para troca e verifica sigilo para Financeiro. |
| `apps/web/e2e/commerce.spec.ts` | Fluxo de suprimento troca Caixa → Gerente para entrega → Caixa para sangria/fechamento. Novo cenário recusa fechamento do caixa de hoje em uso e fecha no dia seguinte, avançando `commerceMockControls.now`, sem `waitForTimeout`. Importa o adaptador HTTP existente, interceptado apenas neste cenário, pois o servidor compartilhado não expõe controle de relógio. |
| `.ai/handoffs/T-0016-codex.md` | Este relatório. |

## Revisões solicitadas e caminhos preservados

- O ajuste mínimo de `closingExpected` nulo foi ampliado: sessões em uso não carregam nem mostram o relatório inteiro. O texto de fallback continua apenas para valores nulos em relatórios permitidos.
- `duplicateDocument: false` é apenas o valor inicial armazenado; o retorno é recalculado na leitura de `mine` e `report`, inclusive para o lançamento anterior quando surge uma duplicata posterior.
- `features/finance/settings.tsx` foi somente lido e testado: já mostra o erro no campo. Não foi necessário editar nem solicitar mudança.
- `features/sales/receipt.tsx` já filtra partes vazias antes de unir com ` · `; foi preservado e testado tanto no diálogo quanto na cópia de impressão.
- A lista de alertas já renderiza `message` de todos os tipos; foi preservada e testada com `cash_supply_to_confirm`.
- Fachadas `data.ts`, `src/lib/**`, `src/test/**`, `e2e/support/**`, specs reais, contratos e backend não foram alterados.
- Referências lidas: escopos geral/T-0016, AGENTS.md, decisões aprovadas, changelog 0.5.4, serviços e testes da API indicados. Guia local de Next.js consultado: `apps/web/node_modules/next/dist/docs/01-app/03-api-reference/01-directives/use-client.md`.

## Verificação executada

Todos os comandos abaixo foram executados localmente. Saídas finais:

### `pnpm --filter @sl/web lint` — exit 0

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck` — exit 0

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test` — exit 0

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

RUN v5.0.5 /Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0016/apps/web

Test Files  76 passed (76)
     Tests  1486 passed (1486)
  Start at  19:14:55
  Duration  17.63s (tests 51%, environment 21%, import 18%, setup 6%, transform 4%)

Isolate  76 workers spawned · ~503ms startup each (spawn + environment, per file)
         at least ~2.44s faster with isolate: false — reuses workers across files instead of one per file
```

Avisos informativos do runner preservados; configurações não alteradas.

### `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}" "apps/web/e2e/**/*.ts"` — exit 0

```text
Checking formatting...
All matched files use Prettier code style!
```

Foi executado `pnpm exec prettier --write` somente nos arquivos `.ts`/`.tsx` alterados desta entrega antes da verificação global.

### `pnpm --filter @sl/web exec playwright test e2e/commerce.spec.ts --list` — exit 0

```text
Listing tests:
  [chromium] › commerce.spec.ts:52:5 › comércio: axe claro/escuro e responsividade light 375
  [chromium] › commerce.spec.ts:52:5 › comércio: axe claro/escuro e responsividade light 768
  [chromium] › commerce.spec.ts:52:5 › comércio: axe claro/escuro e responsividade light 1440
  [chromium] › commerce.spec.ts:52:5 › comércio: axe claro/escuro e responsividade dark 375
  [chromium] › commerce.spec.ts:52:5 › comércio: axe claro/escuro e responsividade dark 768
  [chromium] › commerce.spec.ts:52:5 › comércio: axe claro/escuro e responsividade dark 1440
  [chromium] › commerce.spec.ts:85:1 › abre caixa, vende dentro da alçada, recebe dinheiro/cartão e imprime recibo
  [chromium] › commerce.spec.ts:148:1 › desconto acima da alçada é aprovado por outro perfil
  [chromium] › commerce.spec.ts:167:1 › pede cancelamento em dinheiro, outra pessoa aprova e operador devolve
  [chromium] › commerce.spec.ts:211:1 › fecha às cegas com diferença e outro perfil confere
  [chromium] › commerce.spec.ts:234:1 › configura conta, pede saldo inicial e outro perfil aprova
  [chromium] › commerce.spec.ts:276:1 › Gerente consulta cancelamentos e diferenças depois do cancelamento e fechamento
  [chromium] › commerce.spec.ts:344:1 › fechamento forçado cego: recusa caixa de hoje em uso e fecha no dia seguinte pelo relógio do mock
Total: 13 tests in 1 file
```

### Verificações durante o desenvolvimento

- Primeira suíte completa: 69 arquivos aprovados / 5 falharam; 1.436 testes aprovados / 9 falharam. Eram expectativas anteriores: suprimento imediato, relatório de sessão aberta, fechamento sem inatividade e troca pelo aprovador. Foram atualizadas para as decisões aprovadas.
- As verificações intermediárias dos testes novos apontaram nomes de método/componente, tipos de seletores e repetição da confirmação no helper de testes; corrigidos antes da suíte final.
- `pnpm --filter @sl/web exec vitest run tests/commerce/review-054-screens.test.tsx tests/commerce/review-054.test.ts`: exit 0, `Test Files 2 passed (2)`, `Tests 41 passed (41)`, duração 1,58 s.
- `git diff --check`: exit 0, sem saída.

## Solicitações ao Claude e limites da validação

Executar os E2E no navegador fora do sandbox, conforme o prompt. Apenas a listagem Playwright foi executada aqui; não se declara aprovação da execução E2E, axe ou inspeção visual no navegador nesta entrega. Os cenários de responsividade/axe existentes foram mantidos e o novo fechamento também chama a verificação axe.

Nenhuma dependência nova ou mudança fora do escopo é necessária. A configuração financeira já atende aos erros de campo. Revisão e commit ficam com o Claude.

## Scope guard

`node scripts/scope-guard.mjs --base HEAD` — exit 0:

```text
scope-guard: usando escopo específico de T-0016 (.ai/scope/T-0016.json).
scope-guard: 17 arquivo(s) verificados na branch feature/codex-T-0016-decisoes-4a — todos no escopo de T-0016.
```
