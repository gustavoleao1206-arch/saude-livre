# T-0014 — Empresas, vendas faturadas e financeiro

## 1. Resumo

Implementadas as rotas e os fluxos da Etapa 4b dentro da worktree, com as fachadas existentes, mock compartilhado, razão único e dados sintéticos. Sem commits, acesso à internet ou dependências novas. Não foram editados API, contratos, fachadas, segurança, componentes UI/DS, suporte E2E ou mocks de suprimentos.

**Entrega para revisão, com pendências de aceite:** falta cadastrar `empresas` no `SESSION_ROUTE_SEGMENTS` do Claude; isso mantém um teste de segurança vermelho. O contrato 0.6.0 não fornece três conjuntos de dados pedidos: histórico de baixas por título, regra copiada do cartão e taxas contratuais para sugestão de mora. O Financeiro também não pode consultar a lista de serviços usada na composição de contratos. Os detalhes e as solicitações estão na seção 5. E2E/axe foi escrito, mas não executou cenários porque o sandbox bloqueou a porta.

Consultadas as instruções raiz/web, escopo T-0014, arquitetura M05/M06, C-14, ADR-0011, changelog/contratos 0.6.0, fachadas e implementações/testes de referência de empresas, vendas e financeiro. Consultado o guia local Next 16 de páginas. Todas as páginas novas são Server Components com `requireSession()`, `SessionSync` e `metadata.title`; o layout raiz e o nonce permanecem intactos.

## 2. Arquivos

A lista exata dos arquivos alterados/novos está ao final deste relatório. Grupos principais:

- Rotas de empresas/lista/detalhe/contratos; financeiro/fluxo, receber, pagar, contas/extratos, títulos, baixas, transferências e configurações.
- Telas em `features/companies` e `features/finance`; ajustes em vendas, navegação e recebimento XML.
- Mock em `mocks/commerce`, com módulos de empresas, títulos, faturas, baixas e relatórios, sementes 4b e documentação.
- Testes de comércio e duplicatas, `e2e/commerce-4b.spec.ts` e ajuste da navegação financeira nos E2E 4a.

## 3. Entrega por item da seção 2

### 2.1 Empresas e contratos

- Lista mínima com CNPJ numérico/alfanumérico formatado, razão social, fantasia, situação, busca, filtro e cursor.
- Cadastro/edição com inscrições, cobrança, endereço opcional substituído por inteiro e contato. CNPJ imutável; duplicidade associada ao campo. Desativação/reativação com versão e confirmação.
- Contato fora da lista e do detalhe sem `companies.manage` de rede, com explicação. Leitura autorizada é auditada no servidor fictício sem copiar dados pessoais para o evento.
- Contratos por empresa/unidade/situação; número, vigência, situação, `inForce` pelo dia da unidade e contagem de vendas. Detalhe com preços e carimbos.
- Rascunho permite termos e substituição integral dos preços; ativação exige preços e empresa ativa. Encerramento/cancelamento exigem motivo; encerramento explica a preservação das doses. Cancelamento considera vendas aguardando aprovação, confirmadas e canceladas.
- Edição sem mudanças é recusada como na API. Limitação para novos serviços no perfil Financeiro: seção 5.

### 2.2 Venda à empresa

- Cliente Pessoa/Empresa; Empresa só é oferecida com `companies.read`. Contrato ativo/vigente da unidade; itens e preços fixos do contrato; beneficiário opcional. Tipo/contrato não mudam após salvar.
- Desconto e aprovação reutilizam a 4a. Confirmação revalida contrato/empresa e gera a fatura; cortesia não gera título. Centavos restantes na primeira parcela e vencimentos mensais limitados ao último dia do mês.
- Detalhe apresenta empresa, contrato e fatura; sem receber no balcão nem trocar itens. Explica cancelamento e nova venda.
- Cancelamento total sem baixa usa `cancel`; parcial/com baixa gera pedido sem plano de devolução. Cartão e diálogo de aprovação exibem fatura atual, valores após redução e crédito adicional à empresa.
- Redução da última parcela sem baixa para a primeira; título alterado é cancelado/substituído. Excesso pago gera crédito antes de reduzir a venda. Pago/devolvido/pendente da venda derivam das baixas da fatura/créditos.
- Lista com filtro por id no estado e razão social. O resumo da API pode trazer fantasia; a tela resolve a razão social pelo detalhe autorizado da venda (custo de leitura adicional descrito nos riscos). Alerta de 24 horas apenas para pessoas.

### 2.3 A receber e a pagar

- Filtros por situação, aberto, vencido, origem, unidade, vencimento e contraparte por id, todos no estado. Ordem por vencimento, sem data por último, cursor e seleção para baixa.
- Valores, baixado, saldo, marcas e descrições financeiras; nenhum item/vacina de venda é consultado por essas telas. PIX mostra E2E, valor/data e contraparte genérica.
- Manual com categoria pela direção, empresa/fornecedor/texto, documento, conta prevista, vencimento e 1–60 parcelas. Prévia de centavos/datas. Edição restrita às origens e estados permitidos; valor só a conferir.
- Conferência pode escolher a categoria ausente; erro fica no campo. Aprovação dispensada leva a aprovado. Aprovação/cancelamento por outra pessoa; autores/conferentes não veem decisão. Cartão mostra contraparte, documento, valor, vencimento, categoria, unidade, carimbos e marcas.
- Decisão 28: motivo/aviso de consequências; cancelamento do título com `not_received`, pagamento anulado e devolução pendente cancelada/chave apagada na mesma transação. Trata também `finance.self_approval` retornado pelo servidor.
- Chave PIX: diálogo avisa auditoria; “Mostrar chave” chama `revealPaymentKey`, exibe titular/chave; esconder/fechar remove do DOM. Não vai para contexto global, storage, URL ou log. O `paymentKeys` do mock é armazenamento do **servidor fictício**, separado das respostas públicas, apenas com valores sintéticos.
- Histórico de baixas dentro do detalhe e regra copiada do cartão dependem da seção 5. Lotes e estornos podem ser vistos pelo resultado da baixa e pelo extrato.

### 2.4 Baixas

- Simples e agrupada por mesma direção/empresa/fornecedor/adquirente, com explicação das recusas. Banco/cofre compatível; caixa não é oferecido.
- Principal pelo saldo (cartão pelo líquido), juros, multa, desconto, retenção a receber, data/referência e total por `settlementLineCents`.
- Adquirente inclui débitos em aberto negativos; valor depositado calcula ajuste, categoria pelo sinal e justificativa acima de R$ 1,00. Valores assinados incluem texto, não dependem da cor.
- Lote gera um movimento na conta e mantém as linhas. Estorno por linha/outro usuário adiciona movimento oposto e recalcula situação; devolução paga não se estorna. Baixa integral de devolução conclui a devolução/apaga chave.
- Resultado com linhas e acesso ao extrato. Categorias, principal excedente, aprovação ausente, conta inativa, CNPJ e saldo insuficiente são tratados pelo formulário.
- **Não implementada a sugestão automática de juros/multa N24:** os campos ficam editáveis, inicialmente zero, pois título/fachada não expõem os parâmetros necessários; solicitação na seção 5.

### 2.5 Contas, extratos, transferências e depósitos

- Contas existentes ganham acesso ao extrato. Movimentos com data, tipo, descrição, unidade, sinal/texto, período e cursor; lotes/transferências têm atalhos.
- Saldo nulo vira “—” e explica S11. O saldo do extrato vem do endpoint de extrato. Detalhe 4a de banco pode responder `resource.not_found` para a unidade; nesse caso a tela usa o extrato autorizado sem exibir erro indevido. O mock preserva a visibilidade do endpoint 4a; a diferença entre descoberta/lista e extrato está registrada na seção 5.
- Transferências/depósitos entre contas permitidas e do mesmo CNPJ, com confirmação, lista e filtros. Depósito sai imediatamente do cofre para trânsito. Recebimento diferente exige nota; centavos/diferença passam pelo razão. Sem caixa nas opções.

### 2.6 Fluxo e alertas

- Unidade/consolidado (opção consolidada só na rede), período até 400 dias e dia/semana/mês.
- `ChartCard`/`ChartContainer`/Recharts sem animação e com tabela equivalente como fonte acessível. Gráfico usa conversão numérica só para coordenadas; agregação/valores exatos permanecem em centavos inteiros.
- Realizado exclui transferências/trânsito; previsto usa saldo, cartão pelo líquido. Totais, vencidos anteriores, trânsito e vendas a pessoas somente agregadas. Link para vendas só com `sales.read`.
- Nove tipos de alertas com rótulos e referências. Divergência só na rede; conferência do mock compara razão/saldos, lotes, baixas e pago da fatura sem reparar os dados durante a leitura.

### 2.7 Duplicatas do M04

- `draft.installments ?? []` segue no pedido de recebimento; nenhum campo financeiro novo na tela e nenhum título/valor financeiro novo na resposta.
- Dois testes de componente fazem upload de XML e verificam o pedido real da fachada: duas duplicatas com vencimentos/centavos e lista vazia sem `cobr/dup`.

### 2.8 Navegação

- Comercial: Empresas e contratos com `Building2`/`companies.read`, subnavegação Empresas e Contratos.
- Financeiro: Fluxo de caixa, A receber, A pagar, Contas e extratos, Transferências e Configurações. Configurações reúne as cinco telas 4a. Removidos os avisos de construção da 4b.

### Mock e testes

- Operações vazias de empresas/financeiro substituídas. Mesma loja, `authorize`, `unit`, `version`, `page`, `atomic` e `post`. Rollback inclui títulos, linhas, chaves e razão.
- Sementes solicitadas, perfis e controles de latência/reset/relógio. Sementes 4a mantidas; banco/cofre refletem os novos movimentos 4b.
- Invariantes ampliadas: saldo = razão; título = linhas não estornadas; empresa = fatura/crédito; lote = linhas + ajuste = movimento; estorno oposto. Testes de limites, agrupamento, centavos, fuso, estados, controle duplo, versões, ocultação de contato/chave, permissões e formulários reais.
- E2E: seis combinações de tema/viewport, com 15 rotas e formulário manual; helper axe com `toPass`/espera de animações. Sete cenários funcionais pedidos, totalizando 13 testes listáveis. Navegação da 4a atualizada para Configurações.

## 4. Validação executada

Abaixo estão os resultados da rodada final dos comandos solicitados. A falha de segurança não foi removida, ignorada ou enfraquecida. O bloqueio do E2E ocorreu antes de abrir o navegador; portanto **não há aprovação de axe, responsividade visual ou cenários E2E**.

### `pnpm --filter @sl/web lint`

Código de saída: **0**.

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

Código de saída: **0**.

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

Código de saída: **1**.

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0014/apps/web

 ❯ src/lib/security/session-gate.test.ts (37 tests | 1 failed) 12ms
   ❯ rotas que exigem sessão (13)
     × cobre todas as pastas do grupo (app) 3ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/lib/security/session-gate.test.ts > rotas que exigem sessão > cobre todas as pastas do grupo (app)
AssertionError: expected [ 'agendamentos', 'aplicacoes', …(14) ] to deeply equal [ 'agendamentos', 'aplicacoes', …(15) ]

- Expected
+ Received

@@ -4,11 +4,10 @@
    "auditoria",
    "catalogo",
    "compras",
    "configuracoes",
    "dashboard",
-   "empresas",
    "estoque",
    "financeiro",
    "fornecedores",
    "meu-perfil",
    "pacientes",

 ❯ src/lib/security/session-gate.test.ts:20:94
     19|   });
     20|
     21|   it.each(["/", "/dashboard", "/usuarios/123", "/meu-perfil", "/%64ash…
       |                                                                                             ^
     22|     expect(requiresSession(path)).toBe(true),
     23|   );

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 78 passed (79)
      Tests  1 failed | 1607 passed (1608)
   Start at  09:12:12
   Duration  16.82s (tests 52%, environment 22%, import 17%, setup 7%, transform 3%)

    Isolate  79 workers spawned · ~440ms startup each (spawn + environment, per file)
             at least ~2.23s faster with isolate: false — reuses workers across files instead of one per file

[ELIFECYCLE] Test failed. See above for more details.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in /Users/luisamorim/Desktop/PROJETOS LEAO
  │ AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0014/apps/web
```

### `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"`

Código de saída: **0**.

```text
Checking formatting...
All matched files use Prettier code style!
```

### `WEB_PORT=3214 pnpm --filter @sl/web test:e2e`

Código de saída: **1**.

```text
$ playwright test
[WebServer] (node:1545) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:1566) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] ⨯ Failed to start server
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3214
[WebServer]     at new Promise (<anonymous>) {
[WebServer]   code: 'EPERM',
[WebServer]   errno: -1,
[WebServer]   syscall: 'listen',
[WebServer]   address: '0.0.0.0',
[WebServer]   port: 3214
[WebServer] }
Error: Process from config.webServer was not able to start. Exit code: 1

[ELIFECYCLE] Command failed with exit code 1.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in /Users/luisamorim/Desktop/PROJETOS LEAO
  │ AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0014/apps/web
```

### `pnpm --filter @sl/web exec playwright test e2e/commerce-4b.spec.ts --list`

Código de saída: **0**.

```text
Listing tests:
  [chromium] › commerce-4b.spec.ts:27:5 › 4b: axe light 375
  [chromium] › commerce-4b.spec.ts:27:5 › 4b: axe light 768
  [chromium] › commerce-4b.spec.ts:27:5 › 4b: axe light 1440
  [chromium] › commerce-4b.spec.ts:27:5 › 4b: axe dark 375
  [chromium] › commerce-4b.spec.ts:27:5 › 4b: axe dark 768
  [chromium] › commerce-4b.spec.ts:27:5 › 4b: axe dark 1440
  [chromium] › commerce-4b.spec.ts:60:1 › cadastra empresa, contrato, ativa e vende com fatura
  [chromium] › commerce-4b.spec.ts:100:1 › baixa agrupada de fatura no banco e estorno por outra pessoa
  [chromium] › commerce-4b.spec.ts:129:1 › lança conta manual, outro perfil aprova e baixa no banco
  [chromium] › commerce-4b.spec.ts:159:1 › baixa adquirente agrupado, débito e ajuste por diferença
  [chromium] › commerce-4b.spec.ts:178:1 › depósito sai do cofre e confirmação aparece no extrato
  [chromium] › commerce-4b.spec.ts:201:1 › não recebido anula PIX e devolve saldo à venda
  [chromium] › commerce-4b.spec.ts:216:1 › fluxo consolidado e alertas preservam dados pessoais
Total: 13 tests in 1 file
```

Resumo: lint/tipos/prettier aprovados; Vitest com **1.607 aprovados e 1 falha em 1.608 testes (78 arquivos aprovados, 1 com falha)**. A única falha é o registro de `/empresas` na lista protegida do Claude. `git diff --check` executado, saída vazia, código 0. A listagem Playwright comprova coleta dos 13 testes, não sua execução.


## 5. Desvios e solicitações ao Claude

1. **Bloqueador de teste:** adicionar `empresas` a `apps/web/src/lib/security/session-gate.ts`, em `SESSION_ROUTE_SEGMENTS`. O teste de cobertura de pastas falha porque a nova rota não está nesse registro. Arquivo explicitamente proibido; não foi alterado. Páginas novas mantêm a verificação DAL individual.
2. **Detalhe do título:** ampliar `FinanceTitleSchema` e a resposta API/fachada com as baixas/estornos (ou endpoint de consulta por `titleId`) e a regra de adquirente copiada no recebível. Atualmente há apenas valores agregado/bruto/taxa/líquido e carimbos; a fachada permite obter lote só quando seu id já é conhecido. A tela não pode reconstruir histórico nem regra de origem buscando vendas, por LGPD. O mock conserva a regra interna, mas o schema público corretamente a remove.
3. **N24:** fornecer no título de fatura, ou num endpoint financeiro, multa/juros contratuais e base temporal necessários para sugerir mora. Não há `contractId`, `lateFinePercent` ou `lateInterestPercent` em `FinanceTitle`; a leitura de vendas não é autorizada ao Financeiro. Até isso existir, juros/multa são informados manualmente e a sugestão automática está pendente.
4. **Serviços no contrato:** fornecer opções de serviços em endpoint acessível a `companies.manage`, sem ampliar leitura de vendas. O Financeiro possui `stock.read` (vacinas funcionam), mas não `sales.read`; a fachada de serviços usa essa última permissão. A tela informa a limitação, conserva serviços existentes ao editar e permite novos serviços para perfis autorizados (Administrador). Não inventa ids ou concede permissões adicionais.
5. **S11 / descoberta de bancos:** `finance-config.service.ts` lista/detalha para unidade somente contas com `unitId` visível; o endpoint de extrato permite banco da rede sem unidade e oculta seu saldo. A tela suporta o extrato autorizado por link/id, mas bancos sem unidade não aparecem na lista de contas do Gerente. Rever essa descoberta na API se devem ser navegáveis a partir da lista por esse perfil. Mock segue os dois comportamentos da API.
6. **Execução externa:** rodar `WEB_PORT=3214 pnpm --filter @sl/web test:e2e` fora do sandbox e revisar telas em 375/768/1440, claro/escuro. O sandbox recusou `listen 0.0.0.0:3214` com `EPERM`. As rotas necessárias estão no adaptador fornecido; nenhum ajuste nele foi feito.
7. **Otimização opcional do resumo de vendas:** `SaleListItem.companyName` usa fantasia quando existe, enquanto a tarefa pede razão social. A tela resolve pelo detalhe da venda autorizado, e o mock mantém o resumo como a API. Expor razão social/id da empresa no resumo permite remover as leituras adicionais por linha sem depender de associação ambígua de nomes.

## 6. Riscos

- Aceite integral depende dos itens 1–4 e da execução E2E. Não declarar a tarefa totalmente verde enquanto essas pendências existirem.
- Não houve inspeção visual em navegador devido ao bloqueio de servidor; axe e responsividade estão escritos, não comprovados. Testes de componente não substituem essa validação.
- A resolução de razão social faz uma leitura de detalhe por venda à empresa visível; considerar impacto em listas grandes e a melhoria do item 7.
- O mock é servidor sintético de testes, não mecanismo de autorização/persistência/cifragem de produção. Toda integração real continua passando pelas fachadas e autorização da API.
- A regra copiada do cartão e a mora contratual não são inferidas da configuração atual, pois isso poderia divergir da regra histórica. O histórico de título continua acessível por lotes/extrato, mas não está agregado no detalhe sem contrato de consulta.
- Uma conferência com categoria ausente salva a categoria com versão antes de conferir; se houver conflito entre as duas chamadas, recarrega e pede nova confirmação. Não há alteração silenciosa do valor.

## 7. Arquivos exatos e escopo

```text
.ai/handoffs/T-0014-codex.md
apps/web/e2e/commerce-4b.spec.ts
apps/web/e2e/commerce.spec.ts
apps/web/src/app/(app)/empresas/[id]/page.tsx
apps/web/src/app/(app)/empresas/contratos/[id]/page.tsx
apps/web/src/app/(app)/empresas/contratos/page.tsx
apps/web/src/app/(app)/empresas/page.tsx
apps/web/src/app/(app)/financeiro/baixas/[id]/page.tsx
apps/web/src/app/(app)/financeiro/configuracoes/page.tsx
apps/web/src/app/(app)/financeiro/contas/[id]/page.tsx
apps/web/src/app/(app)/financeiro/contas/page.tsx
apps/web/src/app/(app)/financeiro/pagar/page.tsx
apps/web/src/app/(app)/financeiro/page.tsx
apps/web/src/app/(app)/financeiro/receber/page.tsx
apps/web/src/app/(app)/financeiro/titulos/[id]/page.tsx
apps/web/src/app/(app)/financeiro/transferencias/page.tsx
apps/web/src/config/navigation.ts
apps/web/src/features/companies/companies.tsx
apps/web/src/features/companies/contracts.tsx
apps/web/src/features/finance/accounts.tsx
apps/web/src/features/finance/calculations.ts
apps/web/src/features/finance/dashboard.tsx
apps/web/src/features/finance/settlements.tsx
apps/web/src/features/finance/shared.tsx
apps/web/src/features/finance/statement.tsx
apps/web/src/features/finance/titles.tsx
apps/web/src/features/finance/transfers.tsx
apps/web/src/features/sales/approvals.tsx
apps/web/src/features/sales/detail.tsx
apps/web/src/features/sales/form.tsx
apps/web/src/features/sales/invoice.tsx
apps/web/src/features/sales/list.tsx
apps/web/src/features/sales/requests.tsx
apps/web/src/features/sales/shared.tsx
apps/web/src/features/stock/receipt-form.tsx
apps/web/src/mocks/commerce/README.md
apps/web/src/mocks/commerce/companies.ts
apps/web/src/mocks/commerce/finance.ts
apps/web/src/mocks/commerce/invoice.ts
apps/web/src/mocks/commerce/reports.ts
apps/web/src/mocks/commerce/sale-rules.ts
apps/web/src/mocks/commerce/sales.ts
apps/web/src/mocks/commerce/seed-4b.ts
apps/web/src/mocks/commerce/seed.ts
apps/web/src/mocks/commerce/settlements.ts
apps/web/src/mocks/commerce/store.ts
apps/web/src/mocks/commerce/titles.ts
apps/web/src/mocks/session.ts
apps/web/tests/commerce/companies-finance.test.ts
apps/web/tests/commerce/fixtures.ts
apps/web/tests/commerce/sales.test.ts
apps/web/tests/commerce/screens-4b.test.tsx
apps/web/tests/stock/receipt-installments.test.tsx
```

Conferência dos padrões `allowed`/`forbidden` de `.ai/scope/T-0014.json`:

```text
53 arquivos alterados/novos; 0 violações de escopo.

```
