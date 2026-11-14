# T-0012 — Vendas, caixa, aprovações e configuração financeira

## 1. Resumo

Implementadas as telas da etapa 4a sobre as três fachadas existentes, com API fictícia compartilhada em memória, livro-razão, recebíveis de cartão/PIX/transferência, controle duplo, versões e contagem cega. Entrega deixada na worktree, **sem commits**, sem dependências novas e sem acesso à internet. Nenhuma fachada, contrato, API, configuração de segurança ou componente primitivo/composto foi editado.

Leituras realizadas: AGENTS da raiz e do web, escopo T-0012, arquitetura M05/M06 nas seções pedidas, ADR-0011, contratos 0.5.1, fachadas, serviço de configuração financeira da C-12 e padrões de compras/estoque. Consultado o guia local Next 16 de Server/Client Components. Todas as páginas mantêm `requireSession()` e `SessionSync`; layout raiz e nonce não foram alterados.

**Ressalvas para aceite:** o aviso antecipado de alçada personalizada depende de informação ausente no contrato atual; a reedição conserva os descontos como valores consolidados por item. E2E/axe foi escrito, mas sua execução foi impedida pelo sandbox antes dos cenários. Detalhes nas seções 5 e 6.

## 2. Arquivos

### Rotas

- `src/app/(app)/vendas/page.tsx`, `nova/page.tsx`, `[id]/page.tsx`, `[id]/editar/page.tsx`, `caixa/page.tsx`, `aprovacoes/page.tsx`, `precos/page.tsx`.
- `src/app/(app)/financeiro/page.tsx`, `saldo-inicial/page.tsx`, `unidade/page.tsx`, `adquirentes/page.tsx`, `categorias/page.tsx`.

### Implementação

- `src/features/sales/{shared,form,list,detail,payment,requests,approvals,prices,receipt}.tsx`, `validation.ts`, `print.css`.
- `src/features/cash/{session,review}.tsx`.
- `src/features/finance/{accounts,openings,settings,acquirers,categories}.tsx`.
- `src/mocks/commerce/{store,seed,sale-rules,sales,cash,finance}.ts` e `README.md`.
- `src/mocks/session.ts`, `src/mocks/mocks.test.ts`, `src/config/navigation.ts`.

### Testes e relatório

- `tests/commerce/{fixtures,sales.test,cash-finance.test}.ts`, `screens.test.tsx`.
- `e2e/commerce.spec.ts`.
- `.ai/handoffs/T-0012-codex.md`.

Os caminhos acima, exceto o relatório, são relativos a `apps/web`. A lista exata do diff e dos arquivos novos foi conferida contra os padrões `allowed` e `forbidden` de `.ai/scope/T-0012.json`.

## 3. Entrega por item da seção 2

### 2.1 Vendas

- Lista com situação, pagamento, pagador, resumo dos itens, total, saldo, data/hora e criador. Filtros em estado local: situação, pagamento, período e atraso superior a 24 horas. Paginação por cursor e alertas da unidade.
- Busca de pagador/beneficiário pela fachada de pacientes, apenas nomes no DOM. Aviso de cadastro incompleto e link para Pacientes. Vacina exige paciente ativo e intenção; serviço dispensa beneficiário. A leitura de pessoa unificada resolve o cadastro atual sem reescrever a referência original armazenada.
- Itens com quantidade, preço vigente não editável, desconto percentual/em reais por item e global, total e percentual efetivo. O mock rateia pelo maior resto e usa a maior alçada dos vínculos; cortesia sempre vai para aprovação. A tela explica os padrões e que a confirmação verifica a alçada vigente.
- Rascunho criado/editado com versão, confirmado ou descartado. Mudança de tabela mostra preço salvo → vigente, recarrega e exige salvar e confirmar novamente.
- Detalhe com itens, doses canceladas, resumo/lista de direitos, pagamentos e confirmação bancária, pedidos e devoluções. Troca de item, troca de beneficiário com motivo, cancelamento sem pagamento pelo autor, correção de pagamento com sessão aberta e pedido de cancelamento com plano de devolução.
- Recebimento em dinheiro com troco, PIX com instrução para localizar o E2E, transferência, débito e crédito nos três modos. Sem caixa: atalho Abrir caixa. Vários pagamentos, sem exceder o saldo.
- Plano de devolução usa `cancelledDosesValue` e `refundDueCents`; erros de grupos de itens/plano têm mensagem e foco acessíveis. Troca abaixo do pago oferece o pedido de cancelamento. Chave PIX é descartada após formar a máscara, sem retornar inteira.
- Execução de devolução em dinheiro ou estorno na maquininha com NSU. Recibos/comprovantes com numeração, 2ª via, `RECEIPT_NOTICE`, assinatura do cliente na devolução e CSS de impressão que remove a navegação.

### 2.2 Caixa

- Abertura por caixa da unidade, contagem e revisão por outra pessoa quando diverge do razão.
- Sangria por trânsito, suprimento do cofre, despesa com categoria/descrição/comprovante e limite da unidade.
- Fechamento cego, fechamento automático dentro da tolerância, submissão para conferência e recontagem. Sessão com despesa sempre exige conferência. Sessão de outro dia só aceita sangria/fechamento.
- Tela do operador usa somente `CashSessionMine`. Não renderiza esperado, saldo ou soma por forma; o teste verifica texto, todos os atributos e valores de inputs. Relatório e saldos também bloqueiam o próprio gerente operador.

### 2.3 Conferência e aprovações

- Fila `awaitingMyApproval`, filtro por tipo e opção de consultar todos os pedidos. Mesmo na visão de todos, elegibilidade vem da fila autorizada, evitando botões de decisão para autores/editores. O solicitante retira o próprio pedido.
- Cartão e diálogo mostram pagador, bruto, desconto/percentual/cortesia, total, pagamento completo a corrigir, itens/beneficiários/doses, novo total, plano por pagamento e forma, solicitante e motivo. Aprovação envia a versão vista; conflito recarrega e pede nova decisão. Rejeição exige motivo.
- Sessões da unidade, relatório com valores e totais por forma, despesas/comprovantes, sangrias/suprimentos e correções. Revisão da abertura, confirmação, pedido de recontagem e fechamento forçado com justificativa.
- Recebimento de sangria no cofre exige outra pessoa e nota se diferente. Devoluções pendentes permitem troca de forma por outra pessoa.

### 2.4 Preços, serviços e alçadas

- Tabela vigente, origem rede/unidade, aviso de preço local anterior ao reajuste da rede e histórico por item. Novo preço com vigência agora/futura, sem retroagir; gestão exige permissão de rede.
- Serviços: lista, criação, edição, desativação e reativação.
- Alçadas em aba exclusiva de `admin.settings.manage` de rede; salvar substitui a tabela inteira. Abas com setas, Home/End, foco e painel nomeado.

### 2.5 Configuração financeira

- Contas bancárias, caixas e cofres; banco/CNPJ/agência/conta; saldos com explicação quando nulos; edição e ativação. Um cofre ativo por unidade; contas com saldo/sessão em uso não desativam; trânsito é do sistema.
- Saldo inicial em conta sem movimento, com fila e decisão de outra pessoa da rede.
- Configuração por unidade de recebimento, tolerância e despesa; versão padrão 1 e primeira gravação 2.
- Adquirentes com conta de recebimento, edição/ativação e inclusão de taxas por modo/faixa/prazo/vigência. Faixas do mesmo modo e mesma vigência não se sobrepõem.
- Categorias de receita/despesa em dois níveis; sistema marcado e sem edição. A receber, a pagar e fluxo de caixa permanecem explicitamente em construção para 4b.

### 2.6 Navegação

- Preservados Comercial → Vendas e caixa e Gestão → Financeiro; acrescentadas as subnavegações pedidas, condicionadas às permissões.
- Atalho Nova venda agora exige `sales.write`.
- Perfil Caixa com `patients.read`, Recepção/Caixa com escrita/operação, Gerente com aprovação, Financeiro com permissões financeiras de rede. O teste de schema inclui o novo perfil Caixa.

## 4. Mock e testes

O escritor `post` deriva conta e valor da referência de negócio. Cada mutação ocorre sem `await` no corpo transacional; qualquer erro restaura a loja inteira. A autorização/latência ocorre antes. Todas as entradas públicas são validadas pelos contratos; dinheiro usa BigInt e as funções dos contratos/compras. Saldos são a soma do razão, com sinais de `FINANCE_MOVEMENT_SIGNS`. Caixa, cofre e trânsito não ficam negativos. Sangria retira do caixa na saída e chega ao cofre somente na confirmação.

Totais da venda são derivados das linhas, com `pago − devolvido − pendente ≤ total`. Cartões geram parcelas com taxas copiadas e previsão em dia útil; PIX/transferência ficam a confirmar, sem entrada bancária antecipada. Correção estorna o dinheiro ou cancela títulos; devolução de cartão reduz recebíveis a partir da última parcela. Há sementes em várias unidades e situações, latência/reset/relógio e vínculos de alçada sobrescrevíveis para testes.

A suíte de comércio cobre regras monetárias, versões, dupla aprovação/execução concorrente, rollback, permissões de rede/unidade/tenant, recibos, sigilo de chave, preço mudado, trocas, cancelamentos proporcionais sucessivos, estorno de cartão, configuração financeira e telas. `invariants()` verifica independentemente razão, sinais, vínculos dos movimentos e totais de pagamentos/devoluções; é executado ao fim de cada teste de domínio e entre etapas financeiras críticas. As 12 telas são testadas com e sem permissão, inclusive ausência de chamadas às fachadas quando bloqueadas.

### Resultado dos comandos

A rodada final está registrada nos logs `/tmp/T-0012-{lint,typecheck,test,prettier,e2e,e2e-list}.log`.

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Saída **0**, sem erros ou avisos. |
| `pnpm --filter @sl/web typecheck` | Saída **0**, geração de tipos e TypeScript aprovados. |
| `pnpm --filter @sl/web test` | Saída **0**, **1.246 testes em 67 arquivos aprovados** (93 testes de comércio). |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | Saída **0**, todos os arquivos correspondentes formatados. |
| `WEB_PORT=3212 pnpm --filter @sl/web test:e2e` | Saída **1**, bloqueado antes dos cenários: `listen EPERM: operation not permitted 0.0.0.0:3212`. O servidor do Playwright não iniciou. |
| `pnpm --filter @sl/web exec playwright test e2e/commerce.spec.ts --list` | Saída **0**, **11 testes descobertos**. Descoberta não é execução. |

Verificação local dos 46 arquivos alterados/criados contra os padrões de `.ai/scope/T-0012.json`: nenhum arquivo fora do escopo. `git diff --check` sem erros.

Os 11 E2E incluem as seis combinações claro/escuro × 375/768/1440 nas telas principais e os cinco fluxos pedidos. Axe usa `toPass`, duas animações de quadro e espera de animações encerradas, sem exclusões de regras. A impressão também tem asserções de CSS no modo print.

## 5. Desvios e solicitações ao Claude

1. **Alçada antecipada:** `SessionContext` não traz vínculos/limite efetivo e `discountLimits()` é restrito a `admin.settings.manage` de rede. Não inferi autorização por rótulo do papel. A confirmação aplica a tabela real do mock e a tela informa percentual/padrões, mas não consegue antecipar com exatidão a alçada personalizada de qualquer pessoa. Solicitação: expor `effectiveDiscountLimitPercent` da pessoa/unidade em uma resposta acessível ao balcão. Fachadas/contratos não foram alterados.
2. **Reedição de descontos:** `SaleItem` só devolve `discountAmount` já somado ao rateio global. Para não inventar a entrada original, a reedição conserva o valor total do desconto em reais por item e zera a entrada global; a tela explica. Solicitação, se necessária a preservação exata da modalidade original: devolver desconto original do item e sua parcela do rateio separadamente.
3. **E2E/axe:** executar fora do sandbox. Não há declaração de acessibilidade visual/contraste aprovada por navegador nesta entrega.
4. **Perfil Caixa nos E2E:** incluir `caixa` na lista local `PROFILES` de `e2e/support/fake-api.ts` (arquivo proibido nesta tarefa). Os cenários escritos usam perfis já reconhecidos.
5. **Compartilhamento de mocks no navegador:** as fachadas entregues delegam diretamente ao mock. A loja vive no ambiente JavaScript e reinicia em recarga completa; os fluxos E2E usam navegações Next para conservar estado e alternar perfis. Para compartilhar entre abas/contextos e manter após recarga, levar essa loja ao servidor fictício na integração C-15a, sem persistir dados clínicos em localStorage.
6. **Cartão já baixado:** o mock da 4a modela títulos abertos/cancelados. Reduz as parcelas abertas; se alguém preparar externamente um cenário com recebível já baixado, a execução recusa e orienta Financeiro. Débito de adquirente/baixas pertence à integração financeira 4b e não foi exposto nesta tela.

## 6. Riscos e limites

- Persistência, idempotência HTTP, transações/travas de banco, autorização real, cifragem de chave e auditoria de produção são responsabilidade da API do Claude. O mock não representa essas garantias de infraestrutura.
- Layout foi implementado com os componentes do design system, tabelas roláveis com legenda/foco, estados e formulários existentes; validação visual real e axe dependem da execução externa citada acima.
- O aviso exato de alçada antes de confirmar é a principal lacuna funcional dependente de contrato. Os limites efetivos e a proibição de autoaprovação são aplicados pelo mock na operação.
- Nenhum commit, push, merge, branch switch, dependência ou arquivo proibido foi necessário. Alterações ficam para revisão e commit do Claude.

## 7. Rodada 2

### Resumo e limites

Correções aplicadas sobre `692e1ec`, após ler o prompt original, este handoff, o parecer da revisão, o guia local Next 16 de Client Components e os serviços/testes de comércio da API. A API foi consultada somente para leitura. As decisões explícitas da rodada 2 prevalecem quando diferentes do comportamento da rodada anterior.

Todas as alterações permanecem na worktree, sem commit, rede ou dependências novas. Fachadas, contratos, API, primitivas do design system, configuração e arquivos sensíveis permanecem intactos. Os caminhos das tabelas abaixo são relativos a `apps/web/`.

Esta seção substitui as descrições antigas sobre bloqueio de pagamentos com pedido pendente, nova decisão após conflito, `patients.get`, cancelamento exclusivo pelo autor, cartão não confirmado, geração antecipada de conta a pagar, redução parcial de recebíveis e perfil Caixa indisponível nos E2E. Mantêm-se as limitações de contrato já registradas sobre alçada antecipada personalizada e desconto original na reedição.

### Decisões do Claude — seção 1

| Item | Alteração e arquivos |
| --- | --- |
| 1.1 — pagamento/pedido/versão | `src/mocks/commerce/sales.ts`: pagamento e troca de beneficiário aceitam pedido pendente; `requests()` preserva a versão gravada; aprovação compara versão enviada e gravada com a venda. `src/features/sales/detail.tsx`: pagamento e beneficiário continuam disponíveis. `src/features/sales/approvals.tsx`: conflito mostra exatamente a mensagem pedida e retira Aprovar, mantendo Rejeitar; autor mantém Retirar. Testes reais em `tests/commerce/review-{regressions.test.ts,screens.test.tsx}`. |
| 1.2 — alçada da troca | `src/mocks/commerce/{sales,sale-rules}.ts`: compara desconto/bruto somente dos novos itens; desconto anterior aprovado não entra; novos itens gratuitos representam 100%. Regressão de troca após desconto aprovado e recusa de novos itens totalmente descontados. |
| 1.3 — cancelar sem pagamento | `src/mocks/commerce/sales.ts`, `src/features/sales/detail.tsx`: qualquer pessoa com escrita, motivo obrigatório, nenhum pagamento vigente, doses pendentes e nenhum pedido pendente (`sale.invalid_transition`). Pagamento corrigido não impede cancelar. |
| 1.4 — pessoas | `src/features/sales/shared.tsx`: `PersonField` usa somente `PatientListItem`, `cpfHint`, `isPatient` e `status`, sem `patients.get`. Aviso exato de pagador sem CPF; `src/features/sales/form.tsx` fornece nomes do rascunho por `sale.payer`/beneficiários dos itens. `detail.tsx`: erro de confirmação mantém o formulário e oferece Completar cadastro somente com `patients.write`. |
| 1.5 — troca da devolução | `src/mocks/commerce/{sales,store}.ts`: mantém vínculo interno com o pedido e recusa autores da venda e solicitante com `sale.self_approval`; aprovador pode trocar. `src/features/sales/approvals.tsx`: usa autor/solicitantes disponíveis na resposta para orientar a ação; validação definitiva permanece no mock/API, inclusive para editores não expostos no contrato. |
| 1.6 — link na aprovação | `src/features/sales/detail.tsx`: `RequestDetails` inclui link `/vendas/<id>`, inclusive nos pedidos de desconto. |

### Correções altas — seção 2

| Item | Alteração e arquivos |
| --- | --- |
| 2.1 — devolução de cartão | `src/mocks/commerce/{sales,sale-rules}.ts`, `src/features/sales/requests.tsx`: plano aceita pagamentos não confirmados e campo de cartão habilitado. Só a execução bancária aguarda confirmação de pagamento PIX/transferência. Removida a mutação manual de `bankConfirmation` em `tests/commerce/sales.test.ts`; teste de tela executa cartão ainda pendente de baixa. |
| 2.2 — versão nas aprovações | `tests/commerce/review-regressions.test.ts` e `review-screens.test.tsx`: pedido de cancelamento → pagamento integral do saldo → conflito da aprovação; a tela exibe a mensagem nova, oculta Aprovar e permite rejeitar. Nem enviar a versão atual permite aprovar pedido antigo. |

### Correções médias — seção 3

| Item | Alteração e arquivos |
| --- | --- |
| 3.1 — comprovante liberado | `src/mocks/commerce/{sales,store}.ts`: E2E entre pagamentos não corrigidos; NSU por adquirente/dia entre não corrigidos. Testes corrigem e relançam PIX e NSU, aceitam NSU de outra adquirente e no dia seguinte. |
| 3.2 — caminhos dos erros | `src/mocks/commerce/{store,sale-rules,sales}.ts`: fallback `errors` pelo `field` do catálogo; caminhos de beneficiário, preço, descontos, taxas, conta e forma do plano conforme API. `src/features/sales/validation.ts`, `form.tsx`, `requests.tsx`: traduzem o objeto de desconto para o controle `.value`. Corrigido teste do preço em `sales.test.ts`; regressões verificam cada caminho e dois erros de desconto na tela real com foco/descrição acessíveis. |
| 3.3 — rascunho incompleto | `src/mocks/commerce/{sales,store}.ts`: criar/editar dispensa CPF/telefone, preservando validação de pagador ativo; confirmação exige completude. Testes de domínio e de tela com cadastro sem telefone. |
| 3.4 — fechar à força | `src/mocks/commerce/cash.ts`, `src/features/cash/review.tsx`: apenas aberta/recontagem; submetida recusa sem sobrescrever a contagem. Testes de mock e tela verificam fechamento e ausência do botão na submetida. |
| 3.5 — outra sessão | `src/mocks/commerce/cash.ts`: trava do operador somente em revisão de abertura/aberta/recontagem; `current()` escolhe a sessão mais recente. `src/features/cash/session.tsx`: sessão submetida permite Abrir outro caixa. Teste abre outro caixa e confere a sessão usada pelo pagamento. |
| 3.6 — recibos | `src/mocks/commerce/{sales,sale-rules}.ts`: itens/quantidades vigentes, data/operador do recebimento ou execução, leitura com `sales.read`, numeração separada por tipo/unidade; comprovante numerado só para dinheiro, como API. `src/features/sales/detail.tsx` libera impressão para leitura. Fachadas e rotas `POST /sales/:id/receipts/:paymentId/print` e `POST /sale-refunds/:id/receipt/print` mantidas. |
| 3.7 — Financeiro | `src/mocks/commerce/cash.ts`: sessões/detalhe/relatório com aprovação ou leitura financeira; sangrias com aprovação ou escrita financeira; própria sessão excluída. `src/features/sales/{shared,approvals}.tsx`, `src/features/cash/review.tsx`: entrada pela subnavegação Financeiro, visão de caixas sem fila clínica e sem botões de decisão para mero leitor financeiro. Testes de domínio/tela. |
| 3.8 — chave PIX | `src/features/sales/{shared,requests}.tsx`: campo próprio com `autoComplete="off"`; efeito limpa chave quando plano deixa de usá-la ou forma vira dinheiro. `src/mocks/commerce/sales.ts` só guarda máscara em formas bancárias e recusa chave sem aplicação. Testes enviam após esconder o campo e verificam ausência da chave/máscara indevida. |
| 3.9 — títulos da devolução | `src/mocks/commerce/{sales,store}.ts`: estorno cancela parcelas de cartão abertas inteiras, da última para a primeira, sem alterar seu bruto; saldo vira título a pagar `acquirer_debit`. PIX/transferência executados criam título a pagar ao pagador, `origin: refund`, estado `sent_to_finance`. Confirmação bancária da resposta deriva dos títulos. Teste adicional garante que estorno posterior à baixa não cancela débito de devolução anterior. `detail.tsx` distingue mensagens de dinheiro, cartão e encaminhamento ao Financeiro. |
| 3.10 — suprimento de outro dia | Regra já aplicada em `src/mocks/commerce/cash.ts` via `owner()`; mantida e executada a regressão `dia encerrado só permite sangria e fechamento` em `tests/commerce/cash-finance.test.ts`, que espera `cash.session_day_over` para suprimento. |
| 3.11 — fora da unidade | `tests/commerce/sales.test.ts`: apenas Recepção local (5%) e Gerente de outra unidade (15%); desconto de 10% fica aguardando aprovação, sem vínculo de administrador de rede. |

### Correções baixas — seção 4

| Item | Alteração e arquivos |
| --- | --- |
| Dias bancários | `src/mocks/commerce/sale-rules.ts`: mesma regra de Páscoa e offsets −48/−47/−2/+60 da API, cobrindo Carnaval e Corpus Christi; 20/11 a partir de 2024. Regressões com datas concretas em `review-regressions.test.ts`. |
| Caixa indisponível | `src/mocks/commerce/store.ts`: revisão/recontagem/submetida retornam `cash.session_not_open`; ausência retorna `cash.session_required`. `src/features/sales/payment.tsx`: Abrir caixa só sem sessão; testes de tela para os três estados. |
| Fila sem aprovação | `src/mocks/commerce/sales.ts`: `awaitingMyApproval` sem `sales.approve` devolve página vazia; regressão em `review-regressions.test.ts`. |
| Duas contagens | `src/mocks/commerce/{cash,store}.ts`: conserva contagem original e `openingReviewedCounted` interno, lança diferença com a revisão e mantém diferença original na resposta, igual à API. O contrato expõe apenas a original. Testes de domínio e tela. |
| Vigência | Novo `src/features/sales/validity-field.tsx`, usado em `sales/prices.tsx` e `finance/acquirers.tsx`: `ui/date-picker`, hora e conversão no fuso da unidade, com opção imediata; nenhuma entrada textual ISO. Teste de tela/conversão. |
| Percentuais e alçadas | `src/features/sales/form.tsx`: ajuda percentual sem “Informe em reais”; valores padrão obtidos de `DEFAULT_SALE_DISCOUNT_LIMITS`. |
| Rótulos | `src/features/sales/detail.tsx`: item/dose na troca de beneficiário, recibo de origem na execução, número do comprovante na impressão; `RequestDetails` consulta a venda pela fachada para identificar recibo e forma no plano, sem trecho de UUID. `src/features/finance/acquirers.tsx`: nome da adquirente na nova regra. `src/features/cash/review.tsx`: data no botão de conferir. Lista em `sales/list.tsx` já usa número da venda. |
| Formatação | `src/features/cash/session.tsx`: limite da despesa com `formatMoney` e milhares; `src/features/sales/receipt.tsx`: separadores somente entre valores presentes, sem “· ·” nos serviços. |
| Navegação | `src/features/sales/shared.tsx`: `aria-current="page"` na subnavegação ativa. |
| Design system | `src/features/sales/prices.tsx`: `ui/tabs`; `sales/{list,approvals}.tsx`: `ui/checkbox`; `sales/shared.tsx`: `ui/combobox` na escolha de pessoa e região de status com quantidade de resultados. Sem alterações nos componentes compartilhados. |

### Testes e E2E — seções 5 e 6

- `tests/commerce/review-screens.test.tsx`: fluxos sobre fachadas/mocks reais de estorno no cartão, PIX esperando confirmação e posterior encaminhamento, fechamento forçado, abertura recontada, troca de forma, descarte da chave, conflito após pagamento, erros de desconto nos controles reais, busca sem abrir cadastro, pagador incompleto, conferência pelo Financeiro, estados de caixa e calendário.
- `tests/commerce/review-regressions.test.ts`: regressões de domínio enumeradas acima, inclusive autoaprovação na correção. `invariants()` roda após cada cenário, conferindo razão e totais independentemente da implementação.
- `tests/commerce/{sales.test.ts,screens.test.tsx}`: expectativas antigas atualizadas para a API; seleção por combobox; conflito sem sugerir nova aprovação.
- `e2e/commerce.spec.ts`: o cenário instável espera o cabeçalho persistente “Cancelamento com devolução · Aguardando aprovação” em vez do aviso passageiro, sem aumentar timeout. Os três fluxos de caixa usam `caixa` (abertura/recebimento, cancelamento/devolução e fechamento); seletores acompanham recibos, data e combobox.
- `src/mocks/commerce/README.md`: atualizado o comportamento dos títulos, confirmação bancária, recibos, contagens e perfil Caixa.

### Verificação final — seção 7

E2E de navegador não executado nesta rodada, conforme orientação explícita: o Claude executará fora do sandbox. `--list` somente descobre cenários, sem declarar execução ou axe aprovado.

**`pnpm --filter @sl/web lint` — saída 0**

```text
$ eslint .
```

**`pnpm --filter @sl/web typecheck` — saída 0**

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

**`pnpm --filter @sl/web test` — saída 0**

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0012/apps/web


 Test Files  69 passed (69)
      Tests  1282 passed (1282)
   Start at  12:27:57
   Duration  17.33s (tests 52%, environment 21%, import 18%, setup 6%, transform 3%)

    Isolate  69 workers spawned · ~489ms startup each (spawn + environment, per file)
             at least ~2.10s faster with isolate: false — reuses workers across files instead of one per file
```

**`pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` — saída 0**

```text
Checking formatting...
All matched files use Prettier code style!
```

**`pnpm --filter @sl/web exec playwright test e2e/commerce.spec.ts --list` — saída 0**

```text
Listing tests:
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade light 375
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade light 768
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade light 1440
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade dark 375
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade dark 768
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade dark 1440
  [chromium] › commerce.spec.ts:80:1 › abre caixa, vende dentro da alçada, recebe dinheiro/cartão e imprime recibo
  [chromium] › commerce.spec.ts:132:1 › desconto acima da alçada é aprovado por outro perfil
  [chromium] › commerce.spec.ts:151:1 › pede cancelamento em dinheiro, outra pessoa aprova e operador devolve
  [chromium] › commerce.spec.ts:191:1 › fecha às cegas com diferença e outro perfil confere
  [chromium] › commerce.spec.ts:214:1 › configura conta, pede saldo inicial e outro perfil aprova
Total: 11 tests in 1 file
```

Os avisos informativos do Vitest/Vite foram preservados acima; nenhuma configuração ou dependência foi alterada para removê-los. Logs integrais: `/tmp/T-0012-r2-{lint,typecheck,test,prettier,e2e-list}.log`.

### Desvios, solicitações e riscos

Nenhuma nova dependência ou alteração fora de escopo necessária. As limitações de contrato da rodada 1 (alçada antecipada e modalidade original do desconto na reedição) continuam documentadas, sem impedir as correções desta rodada. A recontagem de abertura é mantida internamente; exibir ambas as contagens exigiria campo adicional no contrato, que também não é devolvido pela API atual.

A aprovação final do E2E/axe continua com o Claude, fora do sandbox. Não foi declarada validação visual de navegador nesta rodada. Persistência, transações reais e autorização de produção permanecem responsabilidade da API.

Verificação final dos padrões `allowed`/`forbidden` de `.ai/scope/T-0012.json`: **25 arquivos, nenhum fora do escopo**, incluindo este relatório. `git diff --check` sem erros.
