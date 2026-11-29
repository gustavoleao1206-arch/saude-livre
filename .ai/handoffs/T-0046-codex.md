# T-0046 — Telas M10a e M10b

Data: 29/11/2026. Revisor: Claude. Alterações deixadas na worktree, sem commit.

## O que foi feito, por tela

- **Transferências (`/estoque/transferencias`):** acesso pela navegação interna do estoque; abas A receber, Enviadas e Todas, com filtros e paginação pela fachada; número, origem/destino, situação com texto e cor, selo Entre CNPJs, lotes, soma das doses visíveis e data de envio. As ações de criação respeitam as permissões na unidade ativa.
- **Pedido (`/estoque/transferencias/pedir`):** origem exclui a unidade ativa; destino é a unidade ativa; apresentações do catálogo, linhas de doses até o limite contratual, observação e validação pelo contrato.
- **Envio (`/estoque/transferencias/enviar` e envio de pedido):** saldo disponível da origem em FEFO, excluindo lotes vencidos/recolhidos/sem disponível. Pedido sugere lotes e distribui doses em FEFO; o operador pode ajustar lotes e quantidades. Aviso de validade curta, impedimento abaixo do mínimo de dias e acima do disponível. Temperatura com vírgula e até uma casa decimal, aviso e validação da faixa. NF-e exigida somente entre CNPJs, com normalização de espaços e validação pelo contrato. Confirmação em diálogo com destino, lotes, doses e temperatura.
- **Detalhe (`/estoque/transferencias/[id]`):** situação, unidades, selo/indicação de CNPJs, chave da NF-e, temperaturas, carimbos, motivos, pedido, lotes e destino da diferença. Cada ação depende exclusivamente do respectivo `transfer.can` retornado pela API.
- **Recebimento cego:** campos vazios para a contagem de todos os lotes, aceitando zero; temperatura na chegada; aviso de bloqueio até o RT quando fora da faixa. Nenhuma soma ou quantidade enviada é reconstruída. Além de ocultar o enviado, a tela oculta itens do pedido e observações enquanto a conferência for cega, evitando pistas indiretas. Erros da API são apresentados, incluindo “Conte de novo”, contagem incompleta, mesma pessoa, estado e versão; há recarregamento do detalhe.
- **Resolução:** três destinos da diferença, somente perda para lote vencido na viagem, motivo obrigatório. Recusa e cancelamento também exigem motivo; cancelamento em trânsito explica a devolução à origem.
- **Venda de outra unidade (`/vendas/outra-unidade`):** link na lista de vendas com `sales.cash.operate`; busca pela pessoa e número na unidade ativa; aviso de auditoria, lista vazia e resumo de itens/total/pago/saldo sem CPF. Formulário próprio de pagamento com dinheiro, PIX, transferência, débito e crédito, validação por `SalePaymentCreateRequestSchema` e limite pelo saldo. A fachada de vendas recebe a sessão da unidade ativa. Caixa fechado e `cash.session_required` exibem link para o caixa. Após pagar, usa `printPaymentReceipt` e o componente `Receipt` existente; uma falha de impressão permite tentar novamente sem repetir o pagamento. O restante da venda completa retornada não é exibido.
- **Auditoria:** rótulos dos novos campos das transferências e `saleUnitId`, nomes de unidades e rótulos das resoluções/situações.
- **Rotas:** seguem o padrão existente de `await requireSession()`, `SessionSync`, metadata e parâmetros assíncronos do Next.js 16. Nenhuma alteração na implementação de autenticação ou no layout raiz.

## Arquivos alterados

### Novos

- `apps/web/src/app/(app)/estoque/transferencias/page.tsx`
- `apps/web/src/app/(app)/estoque/transferencias/pedir/page.tsx`
- `apps/web/src/app/(app)/estoque/transferencias/enviar/page.tsx`
- `apps/web/src/app/(app)/estoque/transferencias/[id]/page.tsx`
- `apps/web/src/app/(app)/vendas/outra-unidade/page.tsx`
- `apps/web/src/features/stock/transfers/shared.tsx`
- `apps/web/src/features/stock/transfers/list.tsx`
- `apps/web/src/features/stock/transfers/create.tsx`
- `apps/web/src/features/stock/transfers/detail.tsx`
- `apps/web/src/features/sales/other-unit.tsx`
- `apps/web/tests/stock/transfers/fixtures.ts`
- `apps/web/tests/stock/transfers/screens.test.tsx`
- `apps/web/tests/commerce/other-unit.test.tsx`
- `.ai/handoffs/T-0046-codex.md`

### Modificados

- `apps/web/src/features/stock/shared.tsx` — link Transferências.
- `apps/web/src/features/sales/list.tsx` — link Receber venda de outra unidade.
- `apps/web/src/features/admin/audit-changes.ts` — rótulos.

## Comandos executados e resultados

- `pnpm --filter @sl/web lint`: **aprovado**, sem erros ou avisos na execução final.
- `pnpm --filter @sl/web typecheck`: **aprovado**; geração das rotas e TypeScript sem erros.
- `pnpm --filter @sl/web test`: **aprovado**, **116 arquivos e 2.337 testes**. Inclui **43 testes novos** (29 de transferências/auditoria e 14 de venda/pagamento de outra unidade).
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: **aprovado**, todos os arquivos conferidos formatados.
- Prettier `--write`: executado apenas nos arquivos permitidos desta tarefa.
- `pnpm --filter @sl/web test tests/stock/transfers`: primeira rodada com **26 testes aprovados**, posteriormente ampliada para 29 e coberta pela suíte completa.
- `pnpm --filter @sl/web test tests/commerce/other-unit.test.tsx`: primeira rodada com 13 aprovados e uma falha por identificador PIX sintético com comprimento incorreto; fixture corrigida e os 14 passaram na suíte completa.
- As primeiras rodadas também identificaram os requisitos de sessão/metadata das novas rotas, dois tipos dos helpers de testes e o JSX de confirmação; todos corrigidos antes das verificações finais.
- `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`: **bloqueado pelo sandbox**, antes de executar testes: `listen EPERM: operation not permitted 0.0.0.0:3200`.
- Tentativa adicional de iniciar o Chromium headless instalado, sem servidor: **bloqueada pelo sandbox**, `bootstrap_check_in ... MachPortRendezvousServer ... Permission denied (1100)`.
- `git diff --check`: **aprovado**.
- `node scripts/scope-guard.mjs --base HEAD`: **aprovado**, 17 arquivos conferidos, todos no escopo da T-0046.

Os testes de componente substituem as fachadas nos próprios arquivos. As fixtures são sintéticas e não foram adicionadas a `src/mocks`. Os testes cobrem abas, permissões, pedidos, envio direto e a partir de pedido, NF-e, temperatura, validade, resumo, conferência cega, erros da API, resolução, recusa, cancelamento, auditoria, busca e todas as formas de pagamento, caixa fechado e recuperação da impressão. Axe passou nas telas/formulários novos em claro e escuro, incluindo as cinco formas de pagamento. O jsdom não calcula geometria nem contraste: a regra `color-contrast` foi desativada somente nesses testes estruturais, como nos testes existentes do projeto.

## O que ficou de fora e por quê

- **E2E e revisão visual real** em 375, 768 e 1440 px: bloqueados pelas restrições acima. O layout usa cartões responsivos, controles com largura limitada e navegação que quebra linha, mas não declaro a ausência de rolagem horizontal nem o contraste medidos no navegador.
- **Destino de pedido já criado:** permanece o destino do pedido. O contrato `StockTransferDispatch` permite ajustar lotes/quantidades, temperatura, chave e observação, mas não possui `toUnitId`. A tela não simula uma alteração que a API não suporta.
- **CNPJs no detalhe:** o contrato traz `crossEntity`, sem os números de CNPJ das unidades; a tela apresenta o selo e a indicação mesmo CNPJ/CNPJs diferentes.
- `payment.tsx` não exporta seu schema auxiliar nem `PaymentFields`; por isso o formulário próprio reaproveita os componentes públicos de formulário, moeda e recibo e aplica o contrato oficial, sem editar aquele arquivo.
- Fachadas, contratos, mocks compartilhados, API, autenticação, agenda, sala de vacina, financeiro, fiscal, telas do caixa, menu lateral, dependências e E2E não foram alterados.
- O mapeamento de alertas na visão geral do estoque não foi alterado: `features/stock/overview.tsx` não está no escopo da T-0046. As transferências pendentes estão acessíveis pela aba A receber.

## Solicitações ao Claude

1. Executar E2E e revisar visualmente as novas rotas/diálogos em 375, 768 e 1440 px, claro e escuro, em ambiente com servidor e Chromium permitidos. Conferir rolagem horizontal, contraste, foco e impressão do recibo.
2. Na integração, ligar os alertas de transferência da visão geral ao detalhe `/estoque/transferencias/:id`, caso ainda não estejam ligados; o arquivo da visão geral está fora do escopo autorizado.
3. Se “ajustar destino do pedido” significar mudar a unidade já gravada, definir antes a alteração do contrato/API. A entrega atual ajusta os lotes e as quantidades dentro do contrato existente.
