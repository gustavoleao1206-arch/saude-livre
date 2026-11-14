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
