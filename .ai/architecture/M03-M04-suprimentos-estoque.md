# Etapa 3 — M03 Fornecedores e compras + M04 Estoque de vacinas

> **Fases A (análise), B (arquitetura) e C (contratos) — APROVADAS pelo proprietário em 12/11/2026**, com as 15 decisões da seção 5 exatamente como recomendadas. Execução a partir da C-08 (seção 6).
>
> **C-08 concluída em 12/11/2026** (ADR-0010 aceito). Ajustes de implementação em relação a esta proposta, registrados no ADR:
> - os pedidos com controle duplo ficam numa tabela só, `stock_requests` com `kind` (estorno, devolução, perda acima do limite, saldo inicial, correção de validade), no lugar de `stock_loss_requests` e `stock_returns`;
> - as FKs para tenants, unidades e usuários ficam só na migração;
> - as recusas do banco levam o código estável no começo da mensagem.
>
> **Decisão 5 revogada em 23/11/2026** pelo proprietário ("No cadastro de fornecedores pode excluir: Número da AFE, Número da licença sanitária e a validade da licença"). O cadastro de fornecedores não tem mais AFE nem licença, e a licença não recusa pedido nem põe o recebimento em quarentena (contratos 0.13.1, migração `20261123110000_fornecedores_sem_afe_e_licenca`). Os recebimentos e bloqueios antigos com quarentena continuam no histórico.
>
> Autor: Claude · 12/11/2026 · início autorizado pelo proprietário em 12/11/2026, logo após a homologação do M02.
>
> Revisada em 12/11/2026 depois de uma **revisão independente adversarial**. Os 22 achados (R1–R22) foram incorporados:
> - inventário sem contagem dupla;
> - bloqueios com identidade e origem;
> - livro-razão com as três colunas de saldo;
> - saldo escrito só por uma função do banco;
> - pedido com rejeição e encerramento;
> - vínculo por item;
> - NF-e real (CNPJ alfanumérico, vários lotes por item);
> - estorno, perda e devolução com controle duplo;
> - alçada por papel;
> - permissões que chegam aos papéis;
> - recolhimento de lote ainda não recebido;
> - leitura de temperatura com correção;
> - contratos completos;
> - plano na ordem certa.
>
> Base já decidida na fundação (`ARCHITECTURE.md` §5): estoque como livro-razão imutável com saldo materializado por unidade × lote, travas em ordem fixa e FEFO entre lotes elegíveis.

## 1. Objetivo

Controlar a vacina do momento em que é comprada até ficar disponível para aplicação:
- **o que se compra** (catálogo de vacinas e apresentações) e **de quem** (fornecedores habilitados);
- **o pedido** de compra por unidade, com aprovação de outra pessoa dentro da alçada;
- **o recebimento** pela nota fiscal, com conferência de lote, validade, quantidade, custo e temperatura de chegada; recusa na porta e devolução;
- **o saldo por unidade e lote**, sempre igual à soma do livro-razão;
- **o que sai sem aplicação** (perdas), **o que não pode sair** (bloqueios, recolhimentos, quarentena) e **o que diverge** (inventário com contagem cega);
- **alertas**: validade próxima, abaixo do mínimo, licenças, temperatura;
- **cadeia de frio**: equipamentos e registro de temperatura (RDC 197/2017).

O consumo pela aplicação, a reserva pelo agendamento e a transferência entre unidades entram com os módulos que os usam (M07, M08, M10). O livro-razão já nasce com as colunas e os tipos deles.

## 2. Fase A — Análise

### 2.1 Dentro do escopo

| # | Capacidade | Detalhe |
|---|---|---|
| 1 | Catálogo | **Vacina** (nome, sigla, via) e **apresentação comercial**: fabricante, nome comercial, registro ANVISA, GTIN, doses por frasco, frascos por embalagem, validade depois de aberto e faixa de conservação. Da rede. Os fatores de conversão **travam depois do primeiro uso**; uma mudança vira apresentação nova. |
| 2 | Fornecedores | CNPJ (inclusive alfanumérico), razão social, nome fantasia, contato comercial, número da AFE e **licença sanitária com validade**. Da rede. |
| 3 | Pedido de compra | Por unidade; o CNPJ comprador é o da unidade, calculado no servidor. Itens por apresentação, em embalagens, com preço negociado. Fluxo com rejeição e encerramento (2.4.4). |
| 4 | Aprovação | Por outra pessoa, que não criou, editou nem submeteu o pedido, e dentro da **alçada do papel** dela (2.4.4). Fila de aprovação da unidade e da rede. |
| 5 | Recebimento pela NF-e | Dados da nota com a chave conferida, itens com **um ou mais lotes**, quantidade na unidade da nota convertida em doses, custo de aquisição e **temperatura de chegada**. O XML da nota é lido no navegador por uma biblioteca do Claude e preenche o formulário. Recusa de itens na porta. |
| 6 | Lotes e recolhimentos | Lote = apresentação + número normalizado + validade, único na rede. **Recolhimento** por vacina ou fabricante e número de lote, mesmo de lote ainda não recebido. Vale para todas as apresentações e para as entradas futuras. |
| 7 | Livro-razão e saldo | Movimentos só por inclusão, cada um com o efeito em `on_hand`, `reserved` e `blocked`. Saldo por unidade × lote, escrito só por uma função do banco, e reconciliado por um job. |
| 8 | FEFO | Uma única função escolhe o lote elegível (não vencido na data, sem bloqueio, com disponível). Na mesma validade, prefere frasco multidose já aberto (M08). |
| 9 | Perdas | Com motivo. Acima do limite, vira **pedido de perda**, com as doses bloqueadas até outra pessoa aprovar. |
| 10 | Bloqueios | Cada bloqueio tem identidade, escopo (unidade ou rede), origem e motivo. Só termina com a permissão da origem. |
| 11 | Devolução | Devolução ao fornecedor com a NF de devolução, aprovada por outra pessoa. |
| 12 | Inventário | Contagem cega por unidade. A diferença é calculada contra o saldo no momento de cada contagem, e o ajuste é aprovado por quem não contou. |
| 13 | Alertas | Validade em 30/60/90 dias, abaixo do mínimo (por vacina), vencido com saldo, recolhimento, licença vencida, temperatura fora da faixa ou registro atrasado, pedido aguardando aprovação. |
| 14 | Cadeia de frio | Equipamentos por unidade, leitura (atual, mínima e máxima) com o horário da medição, correção de leitura e alerta. Na excursão, o sistema sugere os lotes a bloquear. |
| 15 | Saldo inicial | Entrada de abertura (tipo próprio), com controle duplo. É o caminho da migração do ERP (★) e da implantação. |
| 16 | Visão da rede | Saldo consolidado das unidades para quem tem `stock.read` de rede (decisão 13). |
| 17 | Base técnica | RLS, FKs compostas, livro-razão com dupla barreira, função de lançamento `SECURITY DEFINER`, travas em ordem fixa, `Idempotency-Key`, `numeric` e `Decimal`, suíte de isolamento, permissões novas pelo seed, auditoria. |

### 2.2 Fora do escopo

- **Reserva, consumo e abertura de frasco no atendimento:** M07 e M08. Os tipos do livro-razão já existem.
- **Transferência entre unidades:** M10, salvo a decisão 1.
- **Contas a pagar, custo médio contábil e escrituração fiscal:** M06 e M13. Ficam também a manifestação do destinatário e o download de NF-e pela SEFAZ, que exigem certificado digital.
- **Sensores automáticos de temperatura.**
- **Preço de venda:** M05.
- **Importação do saldo do SuaERPWeb:** marco ★. Usa a entrada de abertura (2.1.15).

### 2.3 Quem faz o quê (permissões)

Todo código novo tem módulo. A regra 0.3.3 vale aqui também: escrever ou aprovar num módulo exige a leitura dele (`stock.read`, `purchases.read`, `suppliers.read`).

| Código | Módulo | O que permite | Sensível (MFA) | Só de rede |
|---|---|---|---|---|
| `stock.read` *(existe)* | stock | Consultar saldo, lotes, livro-razão, recebimentos, alertas, catálogo e temperaturas | — | — |
| `stock.receive` | stock | Registrar recebimento e recusa na porta | — | — |
| `stock.loss` | stock | Registrar perda (acima do limite, vira pedido) | — | — |
| `stock.block` | stock | Bloquear e desbloquear, só os bloqueios **manuais da unidade** | — | — |
| `stock.quality.release` | stock | Liberar ou descartar bloqueio de **qualidade** (chegada fora da faixa, excursão, quarentena) | ✅ | — |
| `stock.adjust` | stock | Aprovar ajuste de inventário, estorno de recebimento, devolução, pedido de perda e saldo inicial | ✅ | — |
| `stock.count` | stock | Abrir inventário e registrar contagem | — | — |
| `stock.settings.manage` | stock | Estoque mínimo e equipamentos de refrigeração | — | — |
| `stock.temperature.record` | stock | Registrar e corrigir leitura de temperatura | — | — |
| `stock.recall.manage` | stock | Recolhimento e bloqueio de rede | ✅ | ✅ |
| `stock.catalog.manage` | stock | Vacinas e apresentações | ✅ | ✅ |
| `suppliers.read` *(existe)* | suppliers | Consultar fornecedores | — | — |
| `suppliers.manage` | suppliers | Cadastrar e editar fornecedores | — | ✅ |
| `purchases.read` *(existe)* | purchases | Consultar pedidos | — | — |
| `purchases.write` | purchases | Criar, editar, submeter, enviar, cancelar e encerrar pedidos | — | — |
| `purchases.approve` | purchases | Aprovar e rejeitar pedidos (nunca os próprios), dentro da alçada | ✅ | — |

Papéis do sistema:

| Papel | Estoque | Compras | Fornecedores |
|---|---|---|---|
| Administrador da rede | tudo | tudo | tudo |
| Gerente de unidade | tudo da unidade (receber, perda, bloqueio, qualidade, ajuste, contagem, mínimos/equipamentos, temperatura) | ler, escrever, aprovar | ler |
| Financeiro (rede) | ler | ler, aprovar | ler, gerir |
| Recepção, Caixa | — | — | — |
| Aplicador (enfermagem) | ler, receber, perda, bloqueio manual, contagem, temperatura | — | — |
| Auditor | ler | ler | ler |

- **Contenção do M01 (3.6):** o Gerente tem tudo o que o Aplicador tem, para continuar criando e gerindo aplicadores.
- **Seed:** o seed concede os códigos novos aos tenants existentes pela regra de 3.6 do M02. Um teste confere a distribuição num tenant que já existe.

### 2.4 Regras de negócio

1. **Doses.**
   - Saldo, perda, bloqueio e inventário são sempre em doses.
   - O item da nota ou do pedido informa a unidade comercial (embalagem, frasco ou dose) e converte pelos fatores da apresentação, **copiados no item**.
   - Conversão que não dá doses inteiras é recusada.
2. **Catálogo da rede.**
   - **Vacina:** nome único.
   - **Apresentação:**
     - GTIN único, quando houver;
     - registro ANVISA de 13 dígitos;
     - doses por frasco ≥ 1;
     - validade depois de aberto exigida quando doses por frasco > 1;
     - faixa de conservação, 2 a 8 °C por padrão.
   - **Fatores, faixa e validade depois de aberto:** travados depois do primeiro uso.
   - **Desativação:** apresentação desativada não entra em pedido novo.
3. **Fornecedor.**
   - CNPJ único na rede.
   - Pedido e recebimento só de fornecedor ativo.
   - ~~**Licença sanitária vencida:** recusa pedido novo, e o recebimento entra em **quarentena** (decisão 5).~~ Revogada em 23/11/2026.
   - ~~**AFE:** registrada pelo número.~~ Saiu do cadastro em 23/11/2026.
4. **Pedido de compra.**
   - **Transições** (tabela fixa conferida por gatilho):
     - rascunho → submetido;
     - submetido → aprovado ou rejeitado (com motivo; volta a rascunho);
     - aprovado → enviado;
     - enviado/parcial → parcial/recebido;
     - qualquer um antes do primeiro recebimento → cancelado;
     - parcial → encerrado (fim do saldo pendente, com motivo).
   - **Edição:** só no rascunho. Quem criou, editou ou submeteu fica registrado.
   - **Aprovação:**
     - por quem tem `purchases.approve` na unidade do pedido e não está entre os autores;
     - o total precisa caber na **alçada do papel** (tabela em Configurações, decisão 4);
     - sem alçada configurada para o papel, a aprovação é recusada;
     - com vários vínculos, vale o maior limite.
   - **Alertas:**
     - soma de pedidos do mesmo fornecedor e unidade em 30 dias acima da alçada de quem aprovou (pedido fracionado);
     - preço da nota acima do aprovado além da tolerância (decisão 8).
   - **Recebido:** calculado a partir dos itens de recebimento não estornados.
   - **Valores:** `numeric(14,2)`; preço unitário `numeric(14,4)`.
5. **Recebimento** (uma transação):
   - **Chave da NF-e:**
     - 44 posições com o dígito verificador conferido; as posições do CNPJ do emitente aceitam letras, para o CNPJ alfanumérico, pela regra da NT da SEFAZ (a confirmar);
     - coerente com o emitente, o modelo 55, a série e o número informados;
     - **única na rede** entre recebimentos não estornados.
   - **CNPJs:**
     - **Destinatário:** o CNPJ do **CNPJ (legal entity) da unidade** → senão `stock.receipt_recipient_mismatch`.
     - **Emitente:** o CNPJ do fornecedor → senão `stock.receipt_issuer_mismatch`.
   - **Itens:**
     - cada item pode ter vários lotes;
     - cada item pode apontar para um item de **qualquer pedido aprovado** do mesmo fornecedor e da mesma unidade, sem passar do saldo a receber, salvo a tolerância da decisão 4;
     - sem pedido, só se a decisão 9 permitir; fica marcado, gera alerta e entra na auditoria;
     - **bonificação ou doação:** custo zero, marcada e sem consumir pedido (decisão 10).
   - **Lote:**
     - número normalizado (maiúsculas, sem espaços);
     - validade "mês/ano" vira o último dia do mês;
     - validade passada é recusada; abaixo do prazo mínimo (decisão 11) exige confirmação explícita;
     - lote existente na rede precisa ter a mesma validade (`stock.lot_mismatch`; a correção da validade é uma ação própria, com controle duplo).
   - **Recolhimento:** lote com recolhimento ativo entra **bloqueado** (origem recolhimento).
   - **Temperatura de chegada:**
     - obrigatória;
     - fora da faixa da apresentação, a entrada nasce bloqueada (origem chegada);
     - ~~fornecedor com licença vencida: entrada bloqueada (origem quarentena).~~ Revogado em 23/11/2026 (decisão 5).
   - **Recusa na porta:** itens ou quantidades da nota que não entram (avaria, temperatura, divergência) ficam registrados com motivo e não geram movimento.
   - **Custo de aquisição** por dose:
     - fórmula: (valor do produto − desconto + frete + seguro + outras despesas + IPI + ICMS-ST) ÷ doses, em `numeric(14,4)`;
     - arredondamento por linha, e o total da nota é conferido com tolerância de R$ 0,05;
     - o que entra no custo é a confirmar com o contador.
6. **Estorno de recebimento e devolução** (aprovados por quem tem `stock.adjust` e não registrou):
   - **Estorno:** desfaz um recebimento lançado por engano. Só se o saldo de cada lote absorve a retirada (o bloqueio criado pelo próprio recebimento é retirado junto). Gera movimentos REVERSAL; nada é apagado.
   - **Devolução ao fornecedor:** física, com a chave da NF de devolução e o motivo. Gera RETURN_TO_SUPPLIER, que pode sair de saldo bloqueado (o caso típico: chegou fora da faixa).
7. **Saldo e livro-razão.**
   - **Cada movimento** tem `on_hand_delta`, `reserved_delta` e `blocked_delta`, com CHECK por tipo:

     | Tipo | `on_hand` | `reserved` | `blocked` |
     |---|---|---|---|
     | ENTRY, OPENING, ADJUST_IN | + | 0 | ≥ 0 (entrada já bloqueada) |
     | REVERSAL, RETURN_TO_SUPPLIER, LOSS, ADJUST_OUT | − | 0 | ≤ 0 |
     | BLOCK / UNBLOCK | 0 | 0 | + / − |
     | RESERVE / RELEASE (M07) | 0 | + / − | 0 |
     | CONSUME (M08) | − | −/0 | 0 |
     | TRANSFER_OUT / TRANSFER_IN (M10) | − / + | 0 | 0 |

   - **No saldo:** `on_hand`, `reserved` e `blocked` ≥ 0 e `reserved + blocked ≤ on_hand`, por CHECK.
   - **Escrita:** só pela função do banco `stock_post(...)` (`SECURITY DEFINER`), que trava, confere, grava o movimento e atualiza o saldo. O `sl_app` não tem UPDATE em `stock_balances`.
   - **Conferência:** um job diário confere saldo = soma dos movimentos e gera alerta (e auditoria) se divergir; os testes conferem depois de cada caso.
8. **Perda.**
   - Do disponível, ou de um bloqueio (descarte).
   - Motivo obrigatório: vencimento, quebra, excursão de temperatura, frasco aberto vencido, desvio de qualidade ou outro (com descrição).
   - **Limite** (decisão 6), acumulado por lote × unidade × dia, somando perdas, descartes e estornos: até o limite, a perda é lançada; acima, vira **pedido de perda**, com as doses bloqueadas (origem "perda pendente") até a aprovação por outra pessoa com `stock.adjust`.
   - **Lotes vencidos com saldo:** o sistema sugere a perda por vencimento.
9. **Bloqueio.**
   - **Identidade** (`stock_blocks`): escopo, unidade, lote, origem (manual, chegada, quarentena, excursão, recolhimento, perda pendente), motivo e doses restantes.
   - **Termina:**
     - desbloqueio (UNBLOCK) ou descarte (LOSS), sempre apontando o bloqueio;
     - manual com `stock.block`; qualidade com `stock.quality.release`; recolhimento de rede com `stock.recall.manage`;
     - lote vencido nunca é desbloqueado.
   - **Recolhimento** (`stock_recalls`):
     - por vacina ou fabricante + número do lote;
     - vale para todos os saldos atuais (um BLOCK em cada) e para as entradas futuras (já bloqueadas);
     - termina só com `stock.recall.manage`.
   - **Bloqueio contra reserva (M07):** o bloqueio prevalece. Na mesma transação, a reserva do lote é liberada (RELEASE), e o M07 tenta outro lote pelo FEFO ou avisa.
10. **Inventário.**
    - Um aberto por unidade.
    - **Situações:** aberto → submetido → aprovado ou cancelado.
    - **Contagem cega:** a tela não mostra o esperado.
    - **Cada contagem grava** o contado e o **esperado naquele instante** (saldo do lote quando a linha foi registrada). A diferença é contado − esperado; os movimentos que acontecem depois da contagem não contam duas vezes.
    - **Lote achado que não estava na lista:** entra com os dados do lote. Se o lote não existe na rede, exige número, validade e apresentação, e a aprovação.
    - **Aprovação:** só no aprovar saem os ajustes (ADJUST_IN/ADJUST_OUT, motivo "inventário"), por quem tem `stock.adjust` e não contou.
    - **Quem contou** (C-11) inclui quem teve a contagem substituída (`counter_ids`). Essas pessoas não aprovam e não veem o esperado, nem depois de submetido.
    - **Conferência do estoque físico (ADR-0038, 03/12/2026, contratos 0.40.0):**
      - **A conferência do dia** é um inventário com `scope = 'daily'` (o de sempre é `full`). Usa a mesma contagem cega e a mesma aprovação, e continua valendo um ativo por unidade.
        - Exige os **lotes do dia**: os que movimentaram o saldo físico na unidade no dia da abertura, mais os que têm frasco multidose aberto.
        - Sem diferença, fecha sozinha (`closed`, "Conferido sem diferença"). Com diferença, espera a aprovação.
      - **Cancelamento:** a contagem já enviada só é cancelada por quem tem `stock.adjust` e não contou. A guarda do banco também confere.
      - **Avisos no estoque e na central:**
        - `inventory_awaiting_approval`: crítico quando há diferença;
        - `daily_check_pending`: a aplicação depois da última contagem enviada cobra a conferência de hoje; a do último dia com aplicação que ficou sem conferência vira atenção;
        - `inventory_overdue`: N dias sem inventário completo aprovado (rotina, de 1 a 180 dias, 30 por padrão);
        - `open_vial_expired`.

        As rotinas `daily_stock_check`, `inventory_overdue` e `open_vial_expired` ligam e desligam esses avisos.
      - **Para quem aprova:** cada contagem revelada traz `dayApplications`, as aplicações do lote no dia, como pista da dose que faltou.
      - **O frasco multidose aberto** (`stock_open_vials`):
        - a aplicação abre o frasco, ou usa o aberto e não vencido mais antigo do lote, na mesma transação da baixa;
        - o lote com frasco aberto vem primeiro no FEFO;
        - o estorno sem descarte devolve a dose ao frasco;
        - o frasco vencido com sobra vira aviso de perda, nunca perda automática;
        - o frasco é fechado pela perda (`openVialId`, ou pelo motivo "Frasco aberto vencido") ou pela aprovação do inventário que contou o lote.
11. **Vencido e bloqueado nunca saem** por FEFO, reserva ou consumo: regra no domínio e, no consumo, na própria função `stock_post`.
12. **Data:** "vencido" = `expires_on < hoje` no fuso da unidade. No FEFO para uma data futura, compara com aquela data.
13. **Cadeia de frio:**
    - **Equipamento:** faixa própria, que trava depois da primeira leitura (mudança vira equipamento novo) e é gerida com `stock.settings.manage`.
    - **Leitura:**
      - horário da medição (`measured_at`, até 24 h para trás) separado do horário do registro;
      - faixa do equipamento copiada na leitura;
      - correção por nova leitura que aponta a errada, com motivo;
      - a leitura errada continua no histórico.
    - **Fora da faixa:** alerta e sugestão de bloqueio (origem excursão) dos lotes da unidade, com os do equipamento pré-marcados quando o recebimento informou o equipamento.
    - **Registro atrasado:** alerta na frequência da decisão 3.
14. **Saldo inicial:** entrada OPENING por lote, com custo opcional, aprovada por outra pessoa com `stock.adjust`. Usada na implantação de cada unidade.
15. **Auditoria:**
    - **Eventos:**
      - catálogo, fornecedores e equipamentos;
      - alçadas;
      - pedidos (cada transição);
      - recebimentos, recusas, estornos e devoluções;
      - pedidos de perda;
      - bloqueios de qualidade e recolhimentos;
      - inventário;
      - saldo inicial;
      - leituras fora da faixa e correções;
      - divergência na conferência do saldo.
    - **O livro-razão é a trilha de cada dose.**

### 2.5 Base regulatória (a validar com o responsável técnico)

- **RDC ANVISA 197/2017** (serviços de vacinação):
  - equipamento de refrigeração exclusivo;
  - monitoramento e registro da temperatura;
  - plano de contingência;
  - registro das aplicações.
  - O M04 cobre a temperatura, os bloqueios por excursão e a rastreabilidade por lote; o M08, a aplicação.
- **RDC 222/2018** (resíduos de saúde): o descarte físico de vencidos e quebrados segue o plano de resíduos da unidade. A perda registra o motivo e o lote.
- **NF-e de medicamentos e imunobiológicos:**
  - os grupos `rastro` (lote, validade, fabricação, quantidade por lote) e `med` (código ANVISA) permitem preencher o recebimento;
  - o CNPJ alfanumérico muda a validação da chave (a confirmar na nota técnica vigente).
- **Distribuidor:** ~~AFE e licença sanitária. A validade que importa é a da licença; a da AFE fica a confirmar.~~ O proprietário tirou a AFE e a licença do cadastro em 23/11/2026. A conferência de que o distribuidor está regular fica fora do sistema, com o responsável técnico.
- O **responsável técnico** confirma faixas, frequência de registro, procedimento de perdas e descarte **antes da homologação desta etapa** (atualizar o `ROADMAP.md`).

## 3. Fase B — Arquitetura

### 3.1 Modelo de dados

Todas as tabelas de tenant têm `tenant_id`, `ENABLE` + `FORCE ROW LEVEL SECURITY` e FKs compostas `(tenant_id, id)`. **Todas as tabelas novas ficam fora do `sl_readonly`** (precedente do M02): o contato do fornecedor é dado de pessoa natural.

| Tabela | Campos principais | Observações |
|---|---|---|
| `vaccines` | name, name_key, abbreviation, route, status, version | `name_key` único |
| `vaccine_products` | vaccine_id, manufacturer, trade_name, anvisa_registration, gtin, doses_per_vial, vials_per_pack, open_vial_hours, storage_min_c, storage_max_c, first_used_at, status, version | GTIN único parcial; fatores imutáveis com `first_used_at` (gatilho) |
| `suppliers` | cnpj, corporate_name, trade_name, contact_name, contact_email, contact_phone, afe_number, license_number, license_valid_until, status, version | CNPJ único |
| `purchase_approval_limits` | role_id, max_total | alçada por papel |
| `purchase_orders` | number, unit_id, legal_entity_id (do servidor), supplier_id, status, total, notes, created/edited/submitted/approved/rejected/sent/cancelled/closed (at, by, reason), version | número por tenant; transições por gatilho |
| `purchase_order_items` | order_id, product_id, packs, pack_price, doses_per_pack (cópia), doses | — |
| `stock_receipts` | unit_id, supplier_id, invoice_key, invoice_number, invoice_series, issued_on, issuer_cnpj, recipient_cnpj, invoice_total, arrival_temperature_c, storage_equipment_id?, without_order, received_at/by, reversed_at/by/approved_by/reason | chave única parcial (não estornado); imutável, salvo o estorno |
| `stock_receipt_items` | receipt_id, product_id, order_item_id?, commercial_unit, quantity, doses_per_unit (cópia), doses, acquisition_cost, unit_cost_per_dose, is_bonus | — |
| `stock_receipt_item_lots` | receipt_item_id, lot_id, doses | um item, vários lotes |
| `stock_receipt_refusals` | receipt_id, product_id, quantity, reason | recusa na porta |
| `stock_returns` | unit_id, supplier_id, receipt_id?, return_invoice_key, reason, approved_by | devolução |
| `stock_lots` | product_id, lot_number (normalizado), expires_on, manufactured_on | único `(tenant_id, product_id, lot_number)`; validade só muda pela correção com controle duplo (auditada) |
| `stock_recalls` | vaccine_id?, manufacturer?, lot_number, reason, active, created/ended (at, by) | conferido em toda entrada |
| `stock_blocks` | scope (unit/network), unit_id, lot_id, origin, reason, doses_remaining, recall_id?, created/ended (at, by) | o bloqueio identificado |
| `stock_balances` | unit_id, lot_id, on_hand, reserved, blocked | PK `(tenant_id, unit_id, lot_id)`; CHECK; o `sl_app` só lê |
| `stock_movements` | unit_id, lot_id, kind, on_hand_delta, reserved_delta, blocked_delta, reason, note, receipt_item_lot_id?, block_id?, inventory_id?, loss_request_id?, return_id?, reverses_id?, recorded_by, recorded_at | **livro-razão**; CHECK de sinais por tipo e de referência obrigatória por tipo |
| `stock_loss_requests` | unit_id, lot_id, doses, reason, block_id, status, requested/approved (at, by) | perda acima do limite |
| `stock_inventories` · `stock_inventory_counts` | status, opened/submitted/approved (at, by) · lot_id, counted_doses, expected_doses, counted_by, counted_at | um aberto por unidade |
| `stock_minimums` | unit_id, vaccine_id, min_doses | por vacina (decisão 12) |
| `cold_equipments` | unit_id, name, kind, min_c, max_c, first_reading_at, status | faixa imutável depois da primeira leitura |
| `temperature_readings` | equipment_id, current_c, min_c, max_c, range_min_c, range_max_c (cópias), measured_at, recorded_at/by, corrects_id?, correction_reason, out_of_range | livro-razão |

- **Função de lançamento** `stock_post(...)`, `SECURITY DEFINER` e dona `sl_owner`:
  - trava, na ordem, o lote (`FOR UPDATE`) e os saldos `(unit_id, lot_id)` crescentes;
  - confere vencido, bloqueio e disponível;
  - grava o movimento e atualiza o saldo.
  - O `sl_app` tem EXECUTE e SELECT; o UPDATE fica só dentro da função. É a mesma técnica da limpeza do M02.
- **Ordem global das travas** (todas as operações): pedido → itens do pedido → lote (`INSERT … ON CONFLICT` + `FOR UPDATE`) → recolhimento → saldos → inventário. Um teste cobre recebimento × recolhimento simultâneos.
- **Dinheiro:** `numeric` no banco, `Prisma.Decimal` na API, string decimal no contrato com padrão publicado (`^\d{1,12}(\.\d{1,4})?$`). O total é conferido no servidor.

### 3.2 ADR-0010 — Livro-razão de estoque (proposta, fechado antes da migração)

- **Colunas e tipos** de 2.4.7, com CHECK de sinais e de referências por tipo.
- **Dupla barreira:**
  - privilégio: só INSERT/SELECT em `stock_movements` e `temperature_readings`; nada de UPDATE em `stock_balances` para o `sl_app`;
  - gatilho: recusa alteração e exclusão do razão.
- **Função única de lançamento**, ordem global de travas e conferência diária.
- **Estorno e correção:** sempre por movimento novo (`reverses_id`) e nunca por alteração.

### 3.3 Organização

```
apps/api/src/modules/
  catalog/     vacinas e apresentações (travas de primeiro uso)
  suppliers/   fornecedores
  purchases/   pedidos, transições, alçadas, aprovação
  stock/       StockLedger (chama stock_post), recebimentos, recusas, estornos, devoluções, perdas e
               pedidos de perda, bloqueios e recolhimentos, inventário, mínimos, FEFO, alertas,
               saldo inicial, cadeia de frio, conferência diária
packages/contracts/src/
  stock.ts, purchases.ts, catalog.ts, nfe.ts   (chave da NF-e com CNPJ alfanumérico, mapeamento rastro/med → itens)
apps/web/src/lib/nfe/  leitura do XML no navegador (DOMParser), do Claude, testada com notas sintéticas
```

**Regras puras testadas sem banco:**
- conversões e cópia de fatores;
- tabela de transições do pedido;
- dígito verificador e coerência da chave;
- custo de aquisição e arredondamento;
- FEFO;
- validade "mês/ano";
- diferença de inventário com o esperado no instante;
- limite acumulado de perdas;
- alertas.

### 3.4 Segurança aplicada e testes obrigatórios

- **Idempotência:** `Idempotency-Key` obrigatório em todo POST que cria movimento, pedido, transição, contagem ou leitura.
- **Isolamento:**
  - **entre tenants** e **entre unidades do mesmo tenant:** id de registro de outra unidade sem permissão nela → `resource.not_found`; filtros só aceitam unidades com a permissão; `existingId` só volta se o usuário lê aquela unidade;
  - **catálogo e fornecedores:** são da rede.
- **Concorrência:**
  - duas perdas do último frasco;
  - perda × bloqueio;
  - dois recebimentos da mesma NF;
  - recebimento × recolhimento;
  - aprovação dupla do mesmo pedido;
  - contagem × movimento.
- **Conferência:** saldo = soma dos movimentos depois de cada teste de estoque, e o job diário.
- **Controle duplo:**
  - quem cria, edita ou submete o pedido não o aprova;
  - quem conta não aprova o inventário;
  - quem registra estorno, devolução, perda acima do limite ou saldo inicial não o aprova.
- **Alertas:** filtrados pela permissão (licença de fornecedor só para quem tem `suppliers.read`).
- **Seed:** teste da distribuição das permissões novas num tenant que já existe.

### 3.5 Integração com o frontend (Codex)

- **Menu "Suprimentos":**
  - Estoque (por vacina, apresentação e lote; próximo FEFO; visão da rede);
  - Recebimentos;
  - Pedidos (com a fila de aprovação);
  - Fornecedores;
  - Catálogo;
  - Inventário;
  - Cadeia de frio;
  - Recolhimentos.
- **Do Claude:** as fachadas `features/{stock,purchases,catalog,suppliers}/data.ts` e a leitura do XML (`lib/nfe`). O Codex usa a leitura já pronta.

## 4. Fase C — Contratos de API (`@sl/contracts` 0.4.0, proposta)

Prefixo `/api/v1`, convenções do M01 e do M02:
- listas por cursor (`nextCursor`) em todas as listagens;
- `Problem` do catálogo;
- `X-Unit-Id`;
- CSRF;
- `version` nas edições.

### 4.1 Catálogo e fornecedores (rede)

| Rota | Permissão |
|---|---|
| `GET /vaccines` · `GET /vaccine-products` (cursor, busca) | `stock.read` |
| `POST`/`PATCH` vacinas e apresentações, `POST …/deactivate|reactivate` | `stock.catalog.manage` |
| `GET /suppliers` (cursor, busca) · `GET /:id` | `suppliers.read` |
| `POST`/`PATCH /suppliers`, `deactivate|reactivate` | `suppliers.manage` |

### 4.2 Compras

| Rota | Permissão | Observações |
|---|---|---|
| `GET /purchase-orders` (situação, fornecedor, unidade, período, `awaitingMyApproval`) | `purchases.read` | cursor; unidades com a permissão |
| `POST /purchase-orders` · `PATCH /:id` | `purchases.write` | rascunho |
| `POST /:id/submit|send|cancel|close` | `purchases.write` | transições de 2.4.4 |
| `POST /:id/approve|reject` | `purchases.approve` | nunca pelo autor; alçada |
| `GET/PUT /settings/purchase-approval-limits` | `admin.settings.manage` (rede) | alçada por papel |

### 4.3 Estoque

| Rota | Permissão | Observações |
|---|---|---|
| `GET /stock/balances` · `GET /stock/balances/network` | `stock.read` (rede, para o consolidado) | por vacina, apresentação e lote; próximo FEFO |
| `GET /stock/movements` · `GET /stock/lots/:id` | `stock.read` | cursor |
| `GET /stock/alerts` | `stock.read` | filtrados pela permissão |
| `GET /stock/receipts` · `GET /:id` | `stock.read` | |
| `POST /stock/receipts` | `stock.receive` | regras 2.4.5; recusas no mesmo corpo |
| `GET /stock/receipts/options?unitId=&issuerCnpj=` | `stock.receive` | 0.4.3 (C-10): fornecedor do emitente e itens de pedido a receber, para o Aplicador, que não lê fornecedores nem compras (2.3); sem o contato do fornecedor |
| `POST /stock/receipts/:id/reversal` | `stock.receive` (pedido) → `stock.adjust` (aprovação, outra pessoa) | 2.4.6 |
| `POST /stock/returns` · `POST /:id/approve` | `stock.receive` / `stock.adjust` | devolução com a NF de devolução |
| `POST /stock/losses` · `POST /stock/loss-requests/:id/approve|reject` | `stock.loss` / `stock.adjust` | limite acumulado |
| `POST /stock/blocks` · `POST /stock/blocks/:id/release|discard` | `stock.block` / `stock.quality.release` / `stock.recall.manage`, conforme a origem | bloqueio identificado |
| `GET/POST /stock/recalls` · `POST /:id/end` | `stock.read` / `stock.recall.manage` | |
| `POST /stock/inventories` · `PUT /:id/counts` · `POST /:id/submit|approve|cancel` | `stock.count` / `stock.adjust` | contagem cega |
| `POST /stock/openings` · `POST /:id/approve` | `stock.receive` / `stock.adjust` | saldo inicial |
| `POST /stock/lots/:id/expiry-correction` · `approve` | `stock.receive` / `stock.adjust` | controle duplo |
| `GET/PUT /stock/minimums` | `stock.read` / `stock.settings.manage` | por vacina |
| `GET/POST/PATCH /cold-equipments` | `stock.read` / `stock.settings.manage` | |
| `GET/POST /cold-equipments/:id/readings` · `POST …/readings/:readingId/correction` | `stock.read` / `stock.temperature.record` | |

### 4.4 Códigos de erro novos (principais)

| Código | Status |
|---|---|
| `stock.insufficient_available`, `stock.lot_expired`, `stock.lot_blocked` | 409 |
| `stock.lot_mismatch`, `stock.short_expiry_unconfirmed`, `stock.conversion_invalid` | 422 |
| `stock.receipt_duplicate` (`existingId` se visível), `stock.receipt_not_reversible` | 409 |
| `stock.receipt_recipient_mismatch`, `stock.receipt_issuer_mismatch`, `stock.invoice_key_invalid`, `stock.invoice_total_mismatch` | 422 |
| `stock.inventory_open`, `stock.block_origin_forbidden` | 409 / 403 |
| `stock.self_approval`, `purchase.self_approval`, `purchase.over_limit`, `purchase.no_limit_configured` | 403 |
| `purchase.invalid_transition`, `purchase.over_received` | 409 / 422 |
| `supplier.cnpj_duplicate`, `supplier.inactive`, `supplier.license_expired`, `catalog.gtin_duplicate`, `catalog.name_duplicate`, `catalog.product_inactive`, `catalog.locked_after_use` | 409 |

### 4.5 Auditoria

- **Ações com rótulos pt-BR:**
  - `vaccine.*`, `vaccine_product.*`, `supplier.*`, `cold_equipment.*`;
  - `purchase_approval_limit.updated`;
  - `purchase_order.*` (cada transição);
  - `stock.received|receipt_refused|reversal_requested|reversal_approved|return_*|loss_*|block_created|block_released|block_discarded|recall_*|inventory_*|opening_*|lot_expiry_corrected|minimum_changed|ledger_divergence`;
  - `cold_chain.reading_out_of_range|reading_corrected`.

## 5. Decisões do proprietário

| # | Pergunta | Recomendação do Claude |
|---|---|---|
| 1 | A rede **compra centralizado** (um CNPJ compra e distribui) ou **cada unidade compra e recebe** a própria nota? | **Cada unidade recebe a própria nota.** O destinatário da NF é o CNPJ da unidade (decisão 9 do M02). Com compra central, a transferência entre unidades entra já nesta etapa. |
| 2 | A rede usa **frasco multidose**? | **Controlar sempre em doses**, com a validade depois de aberto no catálogo. A abertura no atendimento entra com o M08. |
| 3 | **Cadeia de frio** já nesta etapa? Com que frequência de registro? | **Sim, registro manual com alerta, no início e no fim do expediente** (frequência a confirmar pelo responsável técnico). |
| 4 | **Alçada de aprovação** dos pedidos e tolerância no recebimento | **Todo pedido aprovado por outra pessoa.** Alçada por papel em Configurações (ex.: Gerente até R$ 20 mil; Financeiro e Administrador sem limite). Tolerância de 0% na quantidade. |
| 5 | Fornecedor com **licença sanitária vencida** | ~~**Recusar pedido novo; o recebimento entra em quarentena (bloqueado) até o Gerente liberar.**~~ **Revogada em 23/11/2026:** o cadastro não tem mais AFE nem licença. |
| 6 | **Perdas sem aprovação** até quantas doses por lote e dia? | **Até 10 doses**; acima disso, pedido de perda aprovado pelo Gerente. O ajuste de inventário, o estorno, a devolução e o saldo inicial sempre têm aprovação. |
| 7 | **Recolhimento na rede** (fabricante ou ANVISA): quem registra? | **Só o Administrador** (permissão de rede, com MFA). O Gerente bloqueia na própria unidade. |
| 8 | **Tolerância de preço** entre a nota e o pedido | **5%: acima disso, alerta e destaque na aprovação do recebimento** (não bloqueia). |
| 9 | **Recebimento sem pedido** é permitido? | **Sim, por quem pode receber, marcado, com alerta para o Gerente e na auditoria.** Na urgência, a vacina não espera o pedido. |
| 10 | Há **doação ou bonificação** (vacina sem custo)? | **Sim, como item de custo zero marcado**, sem consumir pedido. |
| 11 | **Validade mínima** no recebimento | **Abaixo de 30 dias exige confirmação explícita** (configurável). |
| 12 | **Estoque mínimo** por vacina ou por apresentação? | **Por vacina** (as apresentações da mesma vacina somam). |
| 13 | O **Administrador e o Financeiro** precisam da **visão consolidada da rede**? | **Sim, só leitura**, para quem tem `stock.read` de rede. |
| 14 | **Quem libera** um lote bloqueado por temperatura ou quarentena? | **O Gerente** (`stock.quality.release`, com MFA). Se a rede tiver um responsável técnico, ele pode receber um papel próprio com essa permissão. |
| 15 | **Inventário com contagem cega** (sem ver o saldo esperado)? | **Sim.** É o que dá valor à contagem. |

### Decisões da revisão final (proprietário, 13/11/2026)

As decisões abaixo foram aprovadas como recomendadas, depois da revisão final independente (`.ai/reports/etapa3-revisao-final.md`, seção 4).

| # | Pergunta | Decisão |
|---|---|---|
| 16 | **Bonificação ou doação** precisa de justificativa? | **Sim**, um texto curto obrigatório, como no recebimento sem pedido (complementa a decisão 10). O alerta ao Gerente continua. |
| 17 | **Saldo inicial** a qualquer momento? | **Não: só na implantação da unidade**, enquanto ela não tiver movimento que não seja o próprio saldo inicial. Depois, diferenças se corrigem pelo inventário. |
| 18 | A **correção de uma leitura fora da faixa** precisa de outra pessoa? | **Sim.** O alerta de temperatura fica aceso até alguém com `stock.quality.release`, que não registrou a correção, confirmá-la. |
| 19 | Quem vê o **contato do fornecedor** (pessoa natural)? | **Continua como está**, e a leitura do detalhe com contato passa a ser **registrada na auditoria** (como "quem abriu" no cadastro de paciente). |
| 20 | **Horário do alerta de temperatura** atrasada? | **12 h sem leitura, provisório**, até o responsável técnico definir os horários do expediente (decisão 3). |

Sem dependência nova: o XML da NF-e é lido no navegador (`DOMParser`); `numeric` e `Decimal` já existem. Sem serviço pago.

## 6. Plano de execução (fases D–J)

| Tarefa | Responsável | Conteúdo | Depende de |
|---|---|---|---|
| C-08 | Claude | ADR-0010 fechado; contratos 0.4.0 (código, inclusive `nfe.ts`); migração (tabelas, função `stock_post`, gatilhos, RLS, privilégios); permissões pelo seed com teste num tenant existente; APIs de catálogo e fornecedores | aprovação |
| C-09 | Claude | Pedidos, transições, alçadas e aprovação | C-08 |
| C-10 | Claude | Recebimento (com pedido, sem pedido, bonificação, recusas), estorno, devolução, perdas e pedidos de perda, bloqueios e recolhimentos, inventário, saldo inicial, mínimos, FEFO, alertas, cadeia de frio, conferência diária; concorrência e conferência do saldo | C-08, C-09 |
| T-0008 | Codex | Telas de catálogo, fornecedores, pedidos e fila de aprovação, alçadas, sobre contratos e mocks | contratos 0.4.0 |
| T-0009 | Codex | Telas de estoque, recebimento (com a leitura do XML do Claude), recusas, estornos, devoluções, perdas, bloqueios, recolhimentos, inventário, saldo inicial, alertas e cadeia de frio | T-0008, `lib/nfe` |
| C-11 | Claude | Fachadas na API real, API fictícia dos E2E, E2E de ponta a ponta (pedido → aprovação → recebimento com XML → perda → inventário → recolhimento), roteiro do README | C-10, T-0009 |
| Revisão | Claude + revisão independente | Segurança e funcional | C-11 |
| J | Proprietário | Homologação da Etapa 3 (depois da validação do responsável técnico, 2.5) | Revisão |

## 7. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Saldo divergente do físico | Inventário cego com o esperado no instante; conferência diária com alerta; vencidos com saldo destacados |
| Saldo alterado por fora do razão | Função `SECURITY DEFINER` como único escritor; sem UPDATE para o `sl_app` |
| Saldo negativo em operações simultâneas | Ordem global de travas, CHECK no banco, testes de concorrência |
| Mesma NF duas vezes | Chave única entre recebimentos não estornados, `Idempotency-Key` |
| Saída de doses sem controle (estorno, perdas fracionadas) | Controle duplo, limite acumulado por lote × unidade × dia, pedido de perda com bloqueio |
| Recolhimento não aplicado | `stock_recalls` conferido em toda entrada, para lote ainda não recebido e em todas as apresentações |
| Vacina vencida ou bloqueada aplicada | Regra no domínio e na função `stock_post` para o consumo (M08); FEFO só com elegíveis |
| Excursão de temperatura não percebida | Leitura com alerta e registro atrasado destacado; sugestão de bloqueio |
| Leitura digitada errada vira excursão | Correção por leitura nova com motivo, sem apagar a original |
| NF-e válida recusada (CNPJ alfanumérico, vários lotes) | `nfe.ts` com a regra nova da chave e itens com vários lotes, testados com notas sintéticas |
| Arredondamento | `numeric` e `Decimal` ponta a ponta, string decimal com padrão, conferência do total |
