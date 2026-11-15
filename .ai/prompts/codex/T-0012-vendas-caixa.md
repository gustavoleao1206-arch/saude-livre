# T-0012 — Telas da Etapa 4a: vendas, caixa, aprovações e configuração do financeiro

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md`.
2. `.ai/scope/T-0012.json` — **escopo desta tarefa**. O Claude escreve a API de vendas e caixa ao mesmo tempo (`apps/api`, C-13).
3. `.ai/architecture/M05-M06-vendas-financeiro.md` (aprovada em 14/11/2026):
   - seções 2.1 e 2.3 (permissões e papéis);
   - 2.4.1 a 2.4.8 e 2.4.12, 2.4.15, 2.4.16 (as regras desta tarefa);
   - seções 3.5 (menus), 4.1 a 4.4 (rotas) e 5 (decisões 1 a 7, 14, 17, 19).
   - ADR-0011 (livro-razão financeiro).
4. Contratos (`packages/contracts/src`, versão 0.5.1; só ler):
   - `sales.ts`, `cash.ts`, `finance.ts`, `money.ts` (rateios: `allocateLargestRemainder`, `splitInstallments`, `percentOfCents`, `effectiveDiscountPercent`, `cancelledDosesValue`, `refundDueCents`);
   - `problems.ts` (códigos `sale.*`, `cash.*`, `finance.*`) e `permissions.ts`.
5. Do Claude (**só importar**): as fachadas `src/features/sales/data.ts`, `src/features/cash/data.ts` e `src/features/finance/data.ts`. Também as fachadas de pacientes (escolher pagador e beneficiário) e de catálogo (vacinas).
6. Modelos de padrão já integrados: `src/features/{purchases,stock}/**` e `src/mocks/supplies/**`, inclusive `features/purchases/money.ts` (dinheiro sem ponto flutuante), `shared.tsx` (consultas, foco, confirmações, `SupplyError` com o `detail`) e o cartão de aprovação do estoque (quem aprova vê TUDO o que aprova). **Reaproveite, não duplique.**

## 1. Identificação

- Tarefa: **T-0012**
- Worktree: `../saude-livre-worktrees/codex-T-0012` (já criada, dependências instaladas)
- Branch: `feature/codex-T-0012-vendas-caixa` (base: `develop`)
- Responsável: Codex (frontend) · Revisor: Claude Code
- **Não faça commits.**

## 2. Telas

Tudo em pt-BR, responsivo (375, 768 e 1440 px), acessível (axe sem violações, claro e escuro), com os componentes do design system.
- **Dinheiro** sempre pelas funções de `features/purchases/money.ts` e dos contratos (nunca `number` para somar centavos).
- **Datas** com hora no fuso da unidade ativa; o dia do caixa é o da sessão.
- **Toda ação que mexe em dinheiro ou em venda confirmada** pede confirmação e mostra o resultado.
- **LGPD:** nada de CPF na tela de venda (só nome); pessoa nunca na URL (filtro por id no estado, não em query string legível); a chave PIX digitada nunca aparece depois de enviada (só a máscara).

### 2.1 Vendas (`/vendas`, `sales.read`)

- **Lista** da unidade ativa: número, situação, pagamento, pagador, itens, total, saldo em aberto, data e quem criou. Filtros: situação, pagamento, período e "sem pagamento há mais de 24 h". Cursor ("Carregar mais").
- **Nova venda** (`/vendas/nova`, `sales.write`):
  - pagador: busca de pessoa (fachada de pacientes); sem CPF ou telefone no cadastro → aviso `sale.payer_incomplete` com o caminho para completar o cadastro;
  - itens: vacina (beneficiário obrigatório, paciente ativo; "Aplicar agora" ou "Agendar") ou serviço; quantidade em doses;
  - **preço vem da tabela vigente** (`currentPrices`): a tela mostra, não deixa digitar;
  - desconto por item e na venda, em % ou R$; mostre o percentual efetivo (`effectiveDiscountPercent`) e avise quando passar da alçada do usuário (a venda vai para aprovação);
  - rascunho salvo (criar e editar com `version`), confirmar, descartar;
  - `sale.price_changed`: recarregue os preços, mostre o que mudou e peça nova confirmação.
- **Detalhe** (`/vendas/[id]`):
  - itens com doses canceladas, direitos de dose (resumo), pagamentos (com a situação da confirmação bancária do PIX/transferência/cartão), devoluções e pedidos;
  - **Receber** (`sales.write`, exige caixa aberto): formulário por forma — dinheiro (valor entregue e troco), PIX (código E2E obrigatório, explique onde encontrar), transferência, débito e crédito (maquininha, bandeira, NSU; crédito à vista, parcelado pela clínica ou pelo emissor, parcelas). Sem caixa aberto → `cash.session_required` com o atalho "Abrir caixa". Vários pagamentos na mesma venda;
  - **Recibo** de cada pagamento para impressão (`printPaymentReceipt`), com "2ª via" quando `copy`, e a frase `RECEIPT_NOTICE`. Use estilos de impressão (`@media print`) sem a navegação;
  - **Trocar** item ou vacina sem devolução (`exchange`); se o total novo ficar abaixo do pago, a tela explica e oferece o pedido de cancelamento;
  - **Trocar beneficiário** de uma dose pendente (`changeBeneficiary`, motivo);
  - **Cancelar** venda sem pagamento (motivo);
  - **Pedir correção de pagamento** (só com a sessão aberta) e **pedir cancelamento com devolução**: itens e doses, motivo, plano de devolução por pagamento (o valor a devolver é `refundDueCents`; a soma do plano precisa fechar), chave PIX do pagador quando a devolução for por PIX ou transferência;
  - **Executar devolução** pendente: dinheiro (do caixa aberto) ou estorno do cartão (NSU do estorno); imprimir o comprovante da devolução para a assinatura do cliente.

### 2.2 Caixa (`/vendas/caixa`, `sales.cash.operate`)

- **Minha sessão** (`current`): sem sessão → "Abrir caixa" (escolher o caixa da unidade em `options().registers`, informar o valor contado). Diferente do saldo → a sessão fica "Abertura em revisão" até outra pessoa recontar.
- Com a sessão aberta: sangria (para o cofre; fica "a receber no cofre"), suprimento, despesa do caixa (categoria, descrição, nº do comprovante, até o limite de `options()`), e **Fechar caixa**:
  - **contagem cega**: o operador informa só o dinheiro contado depois da sangria final. **Nenhum total esperado, saldo do caixa ou soma por forma aparece para o operador enquanto a sessão está aberta** (nem em atributo, `title`, `aria-*`, `data-*`);
  - depois de submeter: "Fechado" (dentro da tolerância) ou "Aguardando conferência"; em "Recontagem pedida", o operador conta de novo.
  - `dayOver`: avise que a sessão é de outro dia e só aceita sangria e fechamento.

### 2.3 Conferência e aprovações (`/vendas/aprovacoes`, `sales.approve`)

- **Fila de pedidos** (`requests` com `awaitingMyApproval`): desconto, correção e cancelamento. O cartão mostra **tudo** o que se aprova: pagador, total bruto, desconto e percentual (ou "cortesia"), o pagamento a corrigir, os itens e doses a cancelar, o total novo, o plano de devolução por forma, quem pediu e o motivo. Aprovar envia `saleVersion` (versão vista); `resource.version_conflict` → recarrega e explica. Rejeitar exige motivo. O autor pode **retirar** o próprio pedido.
- **Caixas da unidade** (`sessions`): situação, operador, dia. Abrir uma sessão mostra o relatório (`report`) — **esta tela é de quem confere**. Ações: revisar abertura (recontar), conferir (justificativa obrigatória quando há diferença), pedir recontagem, fechar à força (contar o caixa de quem saiu).
- **Sangrias a receber no cofre** (`transfers` com `pending_receipt`): confirmar o valor recebido (nota obrigatória se diferente).
- **Devoluções pendentes** com troca de forma (`rerouteRefund`).
- Quem operou a sessão ou pediu não vê o botão de decidir (a API recusa: `cash.self_confirmation`, `sale.self_approval`).

### 2.4 Preços, serviços e alçadas (`/vendas/precos`, `sales.read`; gerir com `sales.prices.manage` em `networkPermissions`)

- Preços vigentes da unidade ativa com a origem (rede ou unidade) e o aviso `unitPriceOlderThanNetwork`; histórico por item; preço novo (rede ou unidade, vigência agora ou depois).
- Serviços vendáveis: lista, criar, editar, desativar e reativar.
- Alçadas de desconto: aba "Alçadas" em `/vendas/precos`, só com `admin.settings.manage` de rede (a tabela inteira é substituída ao salvar).

### 2.5 Configuração do financeiro (`/financeiro`, `finance.read`; gerir com `finance.settings.manage` de rede)

- **Contas**: banco (CNPJ, código do banco, agência, conta), caixa e cofre (unidade); saldo quando vier (nulo = "—" com a explicação "o saldo total desta conta é da rede"); editar, desativar e reativar.
- **Saldo inicial**: pedir (`finance.write`) numa conta sem movimento; fila para quem aprova (`finance.approve` de rede), nunca a própria.
- **Configurações da unidade**: conta de recebimento do PIX e das transferências, tolerância do caixa e limite da despesa do caixa.
- **Adquirentes**: cadastro e regras de taxa (modo, faixa de parcelas, taxa %, dias até a primeira parcela, intervalo, vigência).
- **Categorias**: receita e despesa, dois níveis; as do sistema aparecem marcadas e sem edição.
- O resto do financeiro (a receber, a pagar, fluxo de caixa) continua "em construção" (4b).

### 2.6 Navegação

- Grupo "Comercial": "Vendas e caixa" (`/vendas`) com subnavegação Vendas · Caixa · Aprovações (só com `sales.approve`) · Preços e serviços.
- Grupo "Gestão": "Financeiro" (`/financeiro`) com subnavegação Contas · Saldo inicial · Unidade · Adquirentes · Categorias.

## 3. Mock (`src/mocks/commerce/{sales,cash,finance}.ts` e uma loja compartilhada)

Substitua os pontos de partida por uma API fictícia **em memória**, **igual à API** nas regras da seção 2.4 do documento, integrada às lojas existentes (pacientes do M02, vacinas do M03).
- **Livro-razão financeiro de verdade:** todo efeito no saldo de caixa, cofre, trânsito ou banco é um movimento com o sinal de `FINANCE_MOVEMENT_SIGNS`; o saldo é a soma dos movimentos; caixa, cofre e trânsito nunca negativos; a sangria passa pela conta de trânsito do CNPJ (sai do caixa na hora; entra no cofre quando outra pessoa confirma).
- **Totais da venda** derivados das linhas: pago (pagamentos não corrigidos), devolvido (devoluções feitas), devolução pendente; `pago − devolvido − pendente ≤ total`; situação do pagamento como na API.

Regras principais:
1. **Preço:** vigente da unidade antes do da rede; sem preço → `sale.price_not_found`; o rascunho copia o preço; confirmar com a tabela mudada → `sale.price_changed`.
2. **Desconto:** rateio do desconto da venda pelo maior resto (`allocateLargestRemainder`); percentual efetivo; alçada = maior limite entre os papéis da pessoa na unidade e os de rede (padrões `DEFAULT_SALE_DISCOUNT_LIMITS`); acima ou cortesia → `awaiting_approval` com o pedido `discount`; decide outra pessoa que não é autora (`sale.self_approval`), dentro da alçada dela (`sale.over_discount_limit`), na mesma `version`.
3. **Confirmação:** número sequencial por unidade; um direito de dose por dose de vacina (pendente).
4. **Pagamento:** só em venda confirmada a pessoa, na unidade da venda (`sale.unit_mismatch`), com sessão aberta da pessoa no dia (`cash.session_required`, `cash.session_day_over`); soma ≤ total (`sale.payment_exceeds_balance`); E2E do PIX e NSU únicos (`sale.duplicate_payment_reference`); dinheiro entra no caixa da sessão; cartão gera os recebíveis por parcela (`splitInstallments`, taxa pela regra do adquirente com `percentOfCents`); PIX e transferência geram o título a confirmar (`bankConfirmation: 'pending'`). Recibo numerado por unidade.
5. **Correção, troca, cancelamento e devolução:** como 2.4.8 — correção só com a sessão aberta e aprovada por outra pessoa (estorna o lançamento sem devolver dinheiro); troca sem devolução; cancelamento sem pagamento pelo autor; pedido de cancelamento com o valor a devolver `refundDueCents`, a soma do plano conferida (`sale.refund_plan_mismatch`), devolução só de pagamento confirmado (`sale.payment_unconfirmed`), valor da dose cancelada por `cancelledDosesValue`; aprovação cria as devoluções pendentes; execução em dinheiro sai do caixa (`cash.insufficient_balance`), cartão reduz os recebíveis a partir da última parcela, PIX/transferência vira "com o Financeiro".
6. **Caixa:** uma sessão não fechada por caixa (`cash.register_busy`) e uma aberta por operador; abertura com diferença → revisão por outra pessoa; só o dono opera (`cash.session_not_owner`); fechamento cego com a tolerância da unidade; conferência, recontagem e fechamento forçado por outra pessoa (`cash.self_confirmation`); despesa até o limite (`cash.expense_over_limit`).
7. **Financeiro (configuração):** as regras de `finance-config.service.ts` da API (C-12, já pronta): visibilidade por unidade e saldo nulo para quem não pode vê-lo, um cofre ativo por unidade, saldo inicial com controle duplo e só antes do primeiro movimento, configurações com versão (padrões na versão 1), regra de taxa sem sobreposição e sem vigência retroativa, categorias do sistema imutáveis e dois níveis.
- **Sementes sintéticas:** caixas e cofre em duas unidades, conta bancária, um adquirente com regras, categorias, preços (rede e uma unidade com preço próprio), serviços, vendas em cada situação (rascunho, aguardando aprovação, confirmada sem pagamento, paga em parte, paga, com devolução pendente), uma sessão aberta e uma submetida aguardando conferência, uma sangria a receber.
- **Perfis:** os de `src/mocks/session.ts`; ajuste pela tabela 2.3 (Caixa com `patients.read`; Gerente com `sales.approve`; Financeiro com o financeiro de rede).
- **Controles de teste:** latência, reset e relógio, como em `src/mocks/supplies`.
- **README** dos mocks atualizado.

## 4. Testes

Rode e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
WEB_PORT=3212 pnpm --filter @sl/web test:e2e   # se o sandbox bloquear, registre; o Claude roda fora
```

- **Vitest** (`tests/commerce/**`):
  - cada regra da seção 3 no mock, conferindo depois de cada operação: saldo = soma dos movimentos e os totais da venda = linhas;
  - centavos: rateio do desconto, parcelas do cartão, taxa e valor a devolver fecham;
  - cada tela com e sem permissão;
  - **contagem cega** (o esperado nunca aparece para o operador enquanto a sessão está aberta, inclusive em atributos);
  - o cartão de aprovação mostra todos os dados do que se aprova;
  - os erros `sale.*`, `cash.*`, `finance.*` no campo certo, com o `detail`.
- **Playwright** (`e2e/commerce*.spec.ts`), com axe claro/escuro em 375, 768 e 1440 px (helper com `toPass` e espera de animações, como `e2e/supplies.spec.ts`):
  - abrir o caixa, vender com desconto dentro da alçada, receber em dinheiro e no cartão, imprimir o recibo;
  - venda com desconto acima da alçada aprovada por outro perfil;
  - pedir cancelamento com devolução em dinheiro, aprovar com outro perfil e executar;
  - fechar o caixa às cegas com diferença e conferir com outro perfil;
  - configurar uma conta e pedir/aprovar um saldo inicial.

## 5. Arquivos

**Permitidos:** exatamente os de `.ai/scope/T-0012.json`.

**Proibidos:** todo o resto. Em especial as três fachadas (`features/{sales,cash,finance}/data.ts`), `src/lib/**`, `components/ui` e `components/ds`, `e2e/support/**`, `e2e/*-real.spec.ts`, `packages/**` e `apps/api/**`. Se precisar de algo fora do escopo, registre como solicitação no relatório.

Sem dependências novas, sem rede e sem commits.

## 6. Relatório — `.ai/handoffs/T-0012-codex.md`

Mesmo formato da T-0009: resumo, arquivos, o que foi feito por item da seção 2, resultado de cada comando, desvios e solicitações ao Claude, riscos.

## 7. Critérios de aceite

- As telas da seção 2 funcionam sobre o mock, com as regras da seção 3.
- No mock, o saldo é sempre a soma do razão e os totais da venda batem com as linhas.
- Contagem cega e "quem aprova vê tudo o que aprova".
- Permissões respeitadas e explicadas; controle duplo.
- Dinheiro sem ponto flutuante; centavos fecham.
- Nada de CPF na venda; pessoa nunca na URL; chave PIX só mascarada depois de enviada.
- Lint, tipos, testes e prettier verdes; E2E com axe escrito (o Claude roda fora do sandbox).
- Nenhum arquivo fora do escopo.
