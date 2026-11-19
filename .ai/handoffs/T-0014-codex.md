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

## Rodada 2

Conclusão em 18/11/2026 da T-0014-r2, retomada pela T-0014-r3. A seção registra o estado atual e substitui as pendências históricas da rodada 1: os contratos 0.6.1–0.6.3 e as fachadas entregues pelo Claude permitem concluir o histórico, a mora, os serviços e a busca de empresas. A pendência de execução E2E fora do sandbox permanece.

### Retomada e tipos

Iniciei por `git show 076e384 --stat` e `git diff 9eafa04 076e384`. O WIP continha os filtros, `canAt`, a redução de consultas de vendas, duplicatas XML, histórico, sugestão de mora e parte da paridade do mock. Preservei esse trabalho e terminei os itens abaixo.

Corrigi os dez usos de `exact` nos localizadores `getByRole` do Testing Library (a correspondência por string já é exata), os quatro acessos a `q` retirado do schema de listagem e a inicialização dos campos novos do título. Substituí os dois `notImplemented` do mock por operações completas. Corrigi também chaves React e formatação pendentes do WIP. Não alterei fachadas, contratos, API, dependências ou segurança; consultei o guia local Next 16 `use-client.md` antes da implementação.

### Item 1 do r2 — E2E

- **WIP:** `Filter` próprio com `useId` e `label htmlFor`; esperas de URL antes de guardar ids/URLs de contrato, título e lote. Isso corrige os seletores exatos de empresa, origem e alcance, e evita guardar a URL da lista antes da navegação para trocar o perfil.
- **Agora:** revisei os cinco cenários e os localizadores pelo DOM dos testes. O teste de lançamento manual comprova que quem lançou não vê “Aprovar pagamento”, enquanto o Financeiro vê, confere os dados e aprova. Corrigi os testes de componente interrompidos do WIP.
- **Decisão 30:** o E2E do depósito agora aguarda o fechamento do diálogo e troca de Financeiro para Administrador antes de confirmar a diferença. Coleta: 13 cenários. Execução: bloqueada por `listen EPERM` na porta 3200; não há afirmação de aprovação E2E/axe.

### Item 2 do r2 — Telas

| Item | Veio do WIP | Conclusão e verificação agora |
| --- | --- | --- |
| 2.1 Filtros vazios | Opção vazia em títulos, empresas, contratos, transferências e empresa da venda | Testes verificam valor vazio, primeira opção selecionável e nome acessível exato em todas as listas. |
| 2.2 Escrita pela unidade | `canAt` e ações de título/depósito/transferência usando a unidade do recurso | Confirmados os testes de unidade sem escrita. A conta da baixa também é filtrada por `canAt`; banco sem unidade exige escrita de rede. |
| 2.3 Aprovação antes de baixar | Botão e seleção ocultos com `approvalRequired` | Testes de seleção e detalhe verdes; a recusa da API continua aparecendo no formulário. |
| 2.4 Seletores de unidade | Filtro, manual e alcance restritos às permissões | Verificados por testes com perfil sem concessão de rede. |
| 2.5 Leituras de venda | Lista usa `companyName`; `RequestDetails` recebe a venda carregada; fila usa `Promise.allSettled` para faturas de empresas | Corrigi localizadores e isolei nos testes a fila de pedidos da seção de troca de devoluções. Falha ao ler uma fatura preserva a fila. A seção de troca de forma mantém a leitura necessária para identificar participação/aprovação anterior. |
| 2.6 Duplicatas XML | Limpeza de `installments` ao editar chave/número | Os quatro casos de recebimento passam, inclusive editar e voltar ao identificador original sem recuperar duplicatas antigas. |
| 2.7 Conferência de caixas | Atalho `/vendas/aprovacoes` na subnavegação financeira | Testado para Financeiro; não duplica a navegação de quem aprova vendas. |

### Item 3 do r2 — Contratos 0.6.1

| Item | Veio do WIP | Conclusão e verificação agora |
| --- | --- | --- |
| 3.1 Histórico | Tabela completa de baixas, carimbos, motivo de estorno e ação por linha | Corrigidos testes de título de devolução e de histórico preservado após recusa. Sinal/texto da saída a pagar corrigidos. Título abatido não oferece estorno; a página do lote mantém a recusa da API. |
| 3.2 Mora sugerida | `suggestLateCharges`, consulta financeira do título e recálculo ao mudar data | Verificados vencido, em dia, sem encargos e edição manual. A baixa agora carrega também a autorização financeira de cada título, sem consultar vendas. |
| 3.3 Serviços | Consulta aceita `companies.manage`; aviso antigo removido | Corrigido localizador “Editar rascunho”; teste do Financeiro inclui e salva serviço no contrato. |
| 3.4 Razão social | `companyName`/`payerName` no mock e nome direto na lista | Testes confirmam razão social e ausência de consulta de detalhe por linha. |
| 3.5 Mock do detalhe | Histórico ordenado, inclusive estornados; mora do contrato da fatura; lista mínima | Confirmados ordem e campos; acrescidos os campos 0.6.2, com `null` inicial e cálculo de saldo abatido. |

### Item 4 do r2 — Mock × API

| Item | Veio do WIP | Conclusão e verificação agora |
| --- | --- | --- |
| 4.1 Pago × devolvido/pendente | Recálculo recusa negativo; estorno da fatura com crédito recusa com `detail` | Testes atômicos verdes, com crédito pendente e pago; recusa visível no detalhe do título. |
| 4.2 Não recebido | Implementação limitada à devolução `pending` | Substituída pela decisão 28 estendida, detalhada abaixo. Expectativa antiga do teste foi atualizada. |
| 4.3 `companies.read` | Cancelar, descartar e pedir cancelamento exigem leitura; aprovar desconto dispensa | Testes dos quatro casos verdes. |
| 4.4 Débito do adquirente | Carimbo e data obtidos da execução da devolução | Teste confirma executor, data e ausência de alerta prematuro de 30 dias. |
| 4.5 Linha negativa | `validation_failed` em `lines.N.discount` | Estendido a linha zero, como na revisão 4b; ambos testados. |
| 4.6 Visão do título | Saldo cancelado/não negativo; aprovação só a conferir/aberto | Incorporado `writtenOff` ao saldo e verificada ausência de aprovação nos demais estados. |
| 4.7 Crédito da empresa | Conta prevista da fatura e descrição da API | Testes preservados; redução agora recusa parcela parcialmente paga antes de criar crédito. |
| 4.8 Códigos/campos | Ajustes de conta/CNPJ, unidade, plano, correção, contrato/empresa inexistente, listas vazias, transferência, depósito e edição sem mudanças | Testes da tabela do r2 verdes. Sem escrita na conta passa a ter a mesma recusa de conta inexistente; o teste de permissão do título usa conta autorizada para isolar o erro de `lines.N.titleId`. |
| 4.9 Filtros booleanos | Só `"true"` liga `openOnly`/`overdue` | Testes de `false`, `true` e lista integral verdes. |
| 4.10 Motivos | Prefixos “Venda cancelada:”, “Cancelamento aprovado:” e “Não recebido:” | Acrescido prefixo da correção do pagamento; título da devolução cancelada conserva “Não recebido: <motivo>”. |

### Mudança 1 do r3 — decisão 28 estendida

- `pending` e `sent_to_finance` sem baixa são canceladas junto. O título `origin: refund` é cancelado antes da devolução, recebe `not_received`, motivo e incremento de versão. A chave completa e a mascarada são apagadas.
- `done` ou qualquer baixa no título da devolução recusam a marcação atomicamente com `finance.invalid_transition` e o `detail` exato informado na tarefa.
- O diálogo explica cancelamento da devolução e título, apagamento da chave e recusa quando já houve pagamento. A recusa aparece sem fechar o diálogo.
- Testes separados para pendente, enviada sem baixa, paga integralmente e paga em parte, além do teste do diálogo.

### Mudança 2 do r3 — revisão independente 4b

1. **Extrato:** caixa aberto, em recontagem ou com sessão própria não fechada recusa com `cash.session_active`; tela explica a indisponibilidade. Casos separados nos testes.
2. **Trânsito:** saldo do extrato só para leitura de rede; teste compara unidade e rede.
3. **Conferência:** alteração real do valor retira `approval_waived` e guarda o autor da alteração para impedir autoaprovação. Conferência só vai direto a aprovado com dispensa. Soma das duplicatas ativas não ultrapassa total da nota + R$ 0,05. Mock consulta recebimento quando há vínculo e as sementes sintéticas têm total de nota explícito; testes incluem parcelas irmãs, limite exato e um centavo acima. Nenhum mock de suprimentos foi editado.
4. **Cancelamento da empresa:** planejamento da redução é validado no pedido e novamente na aplicação, recusando a parcela paga em parte com o `detail` da API. O sufixo da parcela ajustada não se acumula.
5. **PIX/transferência:** qualquer forma de execução, inclusive dinheiro, exige origem confirmada. Baixa da devolução com origem não confirmada aponta `lines.N.titleId`. Estorno da confirmação após devolução paga recusa com `detail`.
6. **Linhas/conta:** zero/negativo recusados fora do débito do adquirente; devolução/crédito sem juros, multa ou desconto; escrita na unidade da conta e banco sem unidade só de rede. Testes com conta inexistente/sem permissão conferem a mesma resposta.
7. **Cofre → banco:** transferência comum recusa em `kind`; seletor não oferece esse destino para transferência. O depósito continua disponível.
8. **Nota estornada:** estornar a última baixa com `receipt_reversed_paid` cancela o título, com motivo da API.
9. **Alertas:** pagos com `receipt_reversed_paid` ou `supplier_return` geram alerta. Seleção por grupo com 200 títulos por busca e 100 transferências; união por id como na API. Teste com 501 títulos antigos comprova que não ocultam devoluções/marcas de outros grupos.
10. **Fluxo:** realizado exclui abertura e incorpora diferenças de chegada no trânsito. Teste compara os totais antes/depois do depósito divergente.

### Mudanças 3 e 4 do r3 — contratos 0.6.2 e 0.6.3

- **29:** `authorizeTitleCharges` implementado com permissão de rede, versão, estado/origem, máximo e motivo. A baixa aplica `settlementLineChargesCents`: pagar exige autorização para juros/multa; receber permite desconto+retenções até 5 %. Acima do livre, exige máximo suficiente de outra pessoa e usa código/campo da API. Tela mostra livre, autorizado, carimbo e aviso antes do envio. Detalhe permite autorizar e apresenta `chargesAuthorization`. Devolução/crédito não oferecem campos de encargos/descontos.
- **30:** confirmação divergente pelo depositante recusa; aviso e botão de confirmação oculto enquanto o valor diverge, mantendo campos editáveis. O próprio depositante pode confirmar valor igual. Testes de mock, tela e E2E ajustados.
- **31:** `writeOffTitle` implementado só para manual/nota/legado pago em parte, com motivo, versão e `finance.approve` de rede. Autor do título ou de baixa ativa não abate. Sem movimento financeiro; `writtenOff` registra valor/pessoa/data/motivo, estado baixado e saldo zero. Estorno posterior recusa. Tela oferece ação somente a elegíveis e mostra o registro; testes cobrem as três origens e restrições.
- **32:** mock separa `q` dos filtros de `ClientCompanyListQuerySchema`. A busca textual continua pela fachada entregue pelo Claude, que usa `POST /client-companies/search`; não alterei a fachada nem a tela.
- **0.6.3, fluxo:** `noDueIn`/`noDueOut` somam títulos abertos sem vencimento e aparecem em “Valores fora da série”, junto dos vencidos.
- **0.6.3, idempotência:** títulos, contratos e empresas continuam usando as fachadas do Claude, que fornecem as chaves. As novas ações de tela chamam essas operações; nenhuma chamada paralela à API nem alteração do adaptador E2E.

### Testes e saída dos comandos da seção 5

Os arquivos `review-061*.ts(x)` do WIP foram concluídos. Acrescentei `review-063.test.ts` e `review-063-screens.test.tsx`: 42 casos das mudanças do r3. Atualizei expectativas antigas somente onde a regra mudou (depósito divergente, cofre → banco, lista sem acesso, devolução enviada sem baixa). As fachadas são usadas nos testes de tela.

#### `pnpm --filter @sl/web lint`

Código de saída: **0**.

```text
$ eslint .
```

#### `pnpm --filter @sl/web typecheck`

Código de saída: **0**.

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

#### `pnpm --filter @sl/web test`

Código de saída: **0**.

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0014/apps/web


 Test Files  83 passed (83)
      Tests  1706 passed (1706)
   Start at  23:42:59
   Duration  17.88s (tests 51%, environment 21%, import 18%, setup 6%, transform 3%)

    Isolate  83 workers spawned · ~503ms startup each (spawn + environment, per file)
             at least ~2.71s faster with isolate: false — reuses workers across files instead of one per file
```

#### `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"`

Código de saída: **0**.

```text
Checking formatting...
All matched files use Prettier code style!
```

#### `pnpm --filter @sl/web exec playwright test e2e/commerce-4b.spec.ts --list`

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
  [chromium] › commerce-4b.spec.ts:101:1 › baixa agrupada de fatura no banco e estorno por outra pessoa
  [chromium] › commerce-4b.spec.ts:131:1 › lança conta manual, outro perfil aprova e baixa no banco
  [chromium] › commerce-4b.spec.ts:162:1 › baixa adquirente agrupado, débito e ajuste por diferença
  [chromium] › commerce-4b.spec.ts:181:1 › depósito sai do cofre e confirmação aparece no extrato
  [chromium] › commerce-4b.spec.ts:207:1 › não recebido anula PIX e devolve saldo à venda
  [chromium] › commerce-4b.spec.ts:222:1 › fluxo consolidado e alertas preservam dados pessoais
Total: 13 tests in 1 file
```

#### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

Código de saída: **1**.

```text
$ playwright test
[WebServer] (node:40693) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:40716) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] ⨯ Failed to start server
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
[WebServer]     at new Promise (<anonymous>) {
[WebServer]   code: 'EPERM',
[WebServer]   errno: -1,
[WebServer]   syscall: 'listen',
[WebServer]   address: '0.0.0.0',
[WebServer]   port: 3200
[WebServer] }
Error: Process from config.webServer was not able to start. Exit code: 1

[ELIFECYCLE] Command failed with exit code 1.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in /Users/luisamorim/Desktop/PROJETOS LEAO
  │ AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0014/apps/web
```

### Solicitações ao Claude e limites de validação

Sem solicitação de dependência ou alteração em arquivo reservado. O único passo externo de aceite é executar os E2E/axe fora do sandbox; a porta 3200 foi recusada antes de qualquer cenário. Os 13 testes coletados não equivalem a testes executados. Lint, tipos, formatação e os 1.706 testes de 83 arquivos passaram. Alterações deixadas na worktree, sem commit, push ou acesso à rede.

### Escopo final

`node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0014` — código 0:

```text
scope-guard: usando escopo específico de T-0014 (.ai/scope/T-0014.json).
scope-guard: 32 arquivo(s) verificados na branch feature/codex-T-0014 — todos no escopo de T-0014.
```

`git diff --check` — código 0, saída vazia. O argumento `--branch` apenas seleciona a política do verificador; nenhuma branch foi trocada.
