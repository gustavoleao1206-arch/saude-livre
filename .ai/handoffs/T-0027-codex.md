# T-0027 — Relatório de entrega do Codex

## 1. Resumo

Implementadas as telas de catálogo, criação, composição versionada, detalhes e termo de pacote; integração com preços, venda, impressão do termo gravado, doses na venda/paciente, troca de vacina e cancelamento pelas doses. Mock de pacotes compartilha o estado de vendas. Entrega disponível na worktree, sem commit.

**Aceite pendente de integração pelo Claude:** a lista de rotas da segurança não contém `pacotes`; a consulta ao catálogo exige `stock.read` e impede a troca pela Recepção/Caixa com os perfis atuais. Não foram alterados arquivos fora do escopo para contornar esses impedimentos.

## 2. Arquivos criados/alterados

- `.ai/handoffs/T-0027-codex.md`
- `apps/web/src/app/(app)/pacotes/[id]/page.tsx`
- `apps/web/src/app/(app)/pacotes/novo/page.tsx`
- `apps/web/src/app/(app)/pacotes/page.tsx`
- `apps/web/src/app/(app)/pacotes/termo/page.tsx`
- `apps/web/src/app/(app)/vendas/[id]/pacote/[itemId]/page.tsx`
- `apps/web/src/config/navigation.ts`
- `apps/web/src/features/admin/audit-changes.ts`
- `apps/web/src/features/packages/catalog.tsx`
- `apps/web/src/features/packages/doses.tsx`
- `apps/web/src/features/packages/editor.tsx`
- `apps/web/src/features/packages/print-term.tsx`
- `apps/web/src/features/packages/refund.tsx`
- `apps/web/src/features/packages/sale-preview.tsx`
- `apps/web/src/features/packages/shared.tsx`
- `apps/web/src/features/packages/terms.tsx`
- `apps/web/src/features/patients/detail.tsx`
- `apps/web/src/features/sales/detail.tsx`
- `apps/web/src/features/sales/form.tsx`
- `apps/web/src/features/sales/prices.tsx`
- `apps/web/src/features/sales/requests.tsx`
- `apps/web/src/features/sales/validation.ts`
- `apps/web/src/mocks/commerce/packages.ts`
- `apps/web/src/mocks/commerce/sale-rules.ts`
- `apps/web/src/mocks/commerce/sales.ts`
- `apps/web/src/mocks/commerce/seed.ts`
- `apps/web/src/mocks/commerce/store.ts`
- `apps/web/src/mocks/mocks.test.ts`
- `apps/web/src/mocks/packages/data.ts`
- `apps/web/src/mocks/session.ts`
- `apps/web/tests/commerce/screens.test.tsx`
- `apps/web/tests/packages/fixtures.ts`
- `apps/web/tests/packages/mock.test.ts`
- `apps/web/tests/packages/screens.test.tsx`

## 3. Componentes

| Componente | Caminho em apps/web/src | Variantes / comportamento | Testes |
| --- | --- | --- | --- |
| PackageListPage / PackageDetailPage | features/packages/catalog.tsx | Busca, situação, cursor, versões, preço e gestão por permissão | packages/screens.test.tsx |
| PackageEditor / NewPackagePage | features/packages/editor.tsx | Criar, editar dados, nova composição, ordem, faixa e intervalos | packages/screens.test.tsx |
| PackageTermsPage | features/packages/terms.tsx | Leitor, gestor, rascunho, confirmação de publicação | packages/screens.test.tsx |
| PackageSalePreview / PackageWarnings | features/packages/sale-preview.tsx e shared.tsx | Composição, economia, avisos, versão e termo | packages/screens.test.tsx |
| PackageDoses / PatientPackages | features/packages/doses.tsx | N de M, fuso da unidade, atraso, valores recolhidos, permissões | packages/screens.test.tsx |
| SwapForm / SwapRequestSummary | features/packages/doses.tsx | Mesma linha, motivo, dose/beneficiário e de → para na aprovação | packages/screens.test.tsx |
| PackageCancelFields / packageRefund | features/packages/refund.tsx | Seleção explícita, doses travadas, conta P4 | packages/screens.test.tsx e mock.test.ts |
| PackagePrintPage | features/packages/print-term.tsx | Composição e texto da versão gravada, assinaturas, impressão pelo portal existente | packages/screens.test.tsx |

## 4. Decisões de design

- Reutilizados formulários, diálogos, mensagens, carregamento, paginação e tokens de tema existentes. Cards e grids se reorganizam por breakpoint; controles e textos podem quebrar linha.
- Campos em meses com conversão de ajuda para anos/meses. Intervalo aparece apenas para múltiplas doses; o envio remove o intervalo ao reduzir a uma dose.
- Avisos do pacote usam `aria-live`; erros do catálogo preservam o código e os caminhos dos campos. Conflitos no cadastro oferecem recarregamento.
- Pacotes são um item com quantidade 1 e beneficiário, sem intenção de aplicação. Não aparecem na venda empresarial nem na troca sem devolução.
- O termo é texto puro, sem conteúdo jurídico preenchido e sem HTML interpretado. A impressão usa a composição e a versão de termo gravadas, com valores avulsos históricos das doses. Em pagamento incompleto, informa essa situação, sem inventar rateio de pagamento por item que o contrato não fornece.
- Em venda ainda não paga, o cancelamento distingue total contratado/redução do item da devolução efetiva indicada no plano.
- Devolução usa `packageRefundCents`; rateio e datas do mock usam `packageAllocationCents` e `packageDueDates`. O total original do item é preço menos desconto; cancelamentos anteriores são descontados na nova devolução.
- Os perfis ganham somente as permissões de pacotes solicitadas. Não foi concedido `stock.read` à Recepção/Caixa para mascarar a dependência da API.

## 5. Validação

| Comando | Resultado | Testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado | — |
| `pnpm --filter @sl/web typecheck` | Aprovado; Next typegen e tsc | — |
| `pnpm --filter @sl/web test` | Uma falha de integração fora do escopo: session-gate não lista pacotes | 1.969 aprovados / 1 falhou (1.970) |
| `pnpm --filter @sl/web exec vitest run tests/packages tests/commerce src/mocks/mocks.test.ts` | Aprovado: 21 arquivos | 474 aprovados |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado | — |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox antes de executar testes | 0 executados |
| `node scripts/scope-guard.mjs --branch feature/codex-T-0027 --files <todos os arquivos modificados/novos>` | Aprovado: 34 arquivos no escopo | — |
| `git diff --check` | Aprovado | — |

Cobertura nova: 33 testes (componentes e mock), incluindo paginação; composição/ordem; histórico e situação; publicação e visibilidade dos rascunhos; composição/economia/avisos; erros por campo; regravação após mudança de composição; impressão da versão gravada; doses/atraso/pagamento; permissão no paciente; mesma linha e dupla aprovação; cancelamento integral pago, parcial, em duas vezes e mudança de estado entre pedido/aprovação; exclusão do pacote da troca sem devolução.

Saídas relevantes:

```text
Generating route types...
✓ Types generated successfully

Test Files  1 failed | 100 passed (101)
Tests       1 failed | 1969 passed (1970)
Falha: src/lib/security/session-gate.test.ts — pacotes ausente em SESSION_ROUTE_SEGMENTS

Test Files  21 passed (21)
Tests       474 passed (474)

All matched files use Prettier code style!

[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
Error: Process from config.webServer was not able to start. Exit code: 1
```

## 6. Capturas de tela

Não geradas. O servidor local não pôde abrir a porta no sandbox. Não declaro inspeção visual nem ausência de overflow confirmada em 375/768/1440 px ou nos temas claro/escuro; essa validação permanece necessária em ambiente que permita o navegador/servidor. Não foram criados nem modificados E2E.

## 7. Escopo

Somente caminhos permitidos de T-0027 e o presente relatório. Fachadas `features/*/data.ts`, contratos, segurança, dependências, configurações, backend e E2E permaneceram intactos. Sem commits, rede externa, dependências novas ou dados reais.

## 8. Limitações e pendências

- A suíte completa permanece vermelha pelo teste que compara as pastas `(app)` com `SESSION_ROUTE_SEGMENTS`. As cinco páginas criadas usam `requireSession()` e `SessionSync`; a lista complementar do proxy precisa ser atualizada pelo responsável.
- O fluxo de troca está implementado e testado com usuários que podem consultar o catálogo. A Recepção/Caixa atuais recebem `access.forbidden` no catálogo, antes da seleção de vacina.
- A API fictícia HTTP/E2E ainda precisa expor as rotas de pacotes; o mock novo é conectado nos próprios testes via `vi.mock`, como solicitado. Não foi criada semente com texto jurídico nem termo publicado automaticamente.
- O mock de aplicações (`mocks/applications/**`, fora do escopo) tem estado próprio e não implementa `application.package_not_paid`. A integração ponta a ponta com P2 cabe ao Claude. A UI mostra o aviso de pagamento e aceita `paid`/`partially_refunded` como pagamento concluído.
- Para impressão de rascunho ainda sem direitos de dose, não há snapshot de preço avulso retornado pelos contratos. A economia histórica só aparece quando há doses confirmadas. Não foi usado preço atual para fingir um valor histórico.

## 9. Solicitações ao Claude

1. Acrescentar `pacotes` a `apps/web/src/lib/security/session-gate.ts`, sem afrouxar o teste `session-gate.test.ts`.
2. Resolver a leitura do catálogo para o caso de uso de troca com `sales.write`: fachada documenta `stock.read`, e o mock de suprimentos aplica essa regra. Confirmar permissão/endpoint adequado na API e refletir na API fictícia; não ampliar permissões no frontend como substituto da autorização.
3. Conectar `createPackagesMock` à API fictícia HTTP e executar seus E2E, incluindo temas, larguras, foco/teclado, contraste e impressão.
4. Completar a integração do mock de aplicações com os direitos do comércio e P2, sem permitir aplicar pacote não pago.
5. Se for necessário imprimir economia histórica antes da confirmação ou valor parcialmente pago por item, fornecer esses snapshots explicitamente no contrato. Hoje a tela não inventa esses valores.

## 10. Riscos percebidos

- Segurança: o teste de cobertura de rotas deve permanecer falhando até a atualização legítima da lista pelo Claude. Cada página nova valida a sessão independentemente do layout.
- LGPD: telas novas usam nomes e referências da venda; nenhum CPF/identificador pessoal foi acrescentado nem há logs de dados pessoais. Conteúdo de termo é renderizado como texto.
- Acessibilidade: componentes existentes mantêm foco e diálogos acessíveis; avisos e erros são anunciados. A verificação visual real de contraste, overflow e impressão está pendente.
- Desempenho: catálogo de seleção e cálculo de cancelamento percorrem todas as páginas para não omitir vacinas/doses. Listagem principal é paginada. Doses na venda preservam o botão de carregar mais existente.

## Rodada 2

`SwapForm` passa a usar `usePackages().swapOptions(dose.id)`, renderiza somente os itens retornados e mostra a linha com `VACCINE_CARD_GROUP_LABELS`. Lista vazia apresenta o aviso solicitado e esconde o formulário. O mock valida dose de pacote e `sales.write` na unidade da dose; retorna outras vacinas ativas da mesma linha em ordem de nome, ou lista vazia quando não há linha.

Alterados apenas `features/packages/doses.tsx`, `mocks/packages/data.ts`, os dois testes em `tests/packages/` e este relatório. Seis testes novos cobrem retorno exato para Recepção sem `stock.read`, estado vazio, filtros/ordenação, ausência de linha, recusa de dose avulsa e permissão/unidade. O teste existente de pedido e aprovação agora começa com Recepção. O editor de composição permanece intacto. A pendência 2 da rodada 1 está resolvida; rota de sessão e API fictícia/E2E seguem com Claude na integração.

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado |
| `pnpm --filter @sl/web typecheck` | Aprovado |
| `pnpm --filter @sl/web test` | 1.975 aprovados / 1 falhou; somente a falha esperada em `session-gate.test.ts` por ausência de `pacotes` |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado |
| `node scripts/scope-guard.mjs --branch feature/codex-T-0027-telas-pacotes` | Aprovado: 34 arquivos da branch no escopo |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos testes: `listen EPERM 0.0.0.0:3200` |
| `git diff --check` | Aprovado |

Sem dependências novas, commits ou acesso à rede externa. Alterações deixadas na mesma worktree e branch para revisão.
