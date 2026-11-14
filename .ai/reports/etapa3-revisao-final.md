# Etapa 3 (M03 + M04): revisão final independente

_13/11/2026. Dois revisores independentes, só de leitura: segurança/LGPD (17 achados) e funcional (18 achados). Cada achado foi conferido no código pelo Claude antes de corrigir._

## Resumo

| | Segurança/LGPD | Funcional |
|---|---|---|
| ALTA | 1 (recolhimento) | 1 (o aprovador não via o que aprovava) |
| MÉDIA | 6 | 11 |
| BAIXA | 10 | 6 |

**O que foi feito:**
- **Corrigidos pelo Claude** (API, banco e roteiro): commit `f26e7f0`, migração `20261113200000_revisao_final_etapa3` e 9 testes novos em `apps/api/test/supplies/stock-review.e2e.test.ts`.
- **Telas e mock:** com o Codex, na T-0010.
- **Restante:** fica como pendência registrada ou decisão do proprietário (seções 3 e 4).

## 1. Corrigido pelo Claude

| # | Achado | Correção |
|---|---|---|
| S1 (ALTA) | Encerrar um recolhimento liberava doses de lote ainda coberto por outro recolhimento ativo (por vacina e por fabricante coexistem) | As doses passam a um bloqueio novo do outro recolhimento |
| S3 / F5 | Recolhimento "escondia" a quarentena ou a temperatura de chegada; ao encerrar, liberava tudo | A entrada volta ao bloqueio de qualidade (`arrival_temperature` ou `quarantine`) |
| S2 / F4 | Limite diário de perda contornável por duas requisições simultâneas | Trava por unidade × lote antes da soma do dia (teste com duas perdas em paralelo) |
| S4 | Corrida entre liberação de bloqueio e criação de recolhimento | A liberação trava o número do lote antes de conferir o recolhimento |
| F10 | Liberação parcial sem idempotência (um retry liberava duas vezes) | `POST /stock/blocks/:id/release` exige `Idempotency-Key` |
| S5 / F2 | Correção de validade (que vale para a rede) decidida por duas pessoas de uma unidade; auditoria sem as datas | Recusa lote recolhido; exige `stock.adjust` em todas as unidades com saldo do lote; auditoria com o lote e as datas antes e depois |
| S7 | Lote achado no inventário criado sem a trava do número do lote | Trava (`lockLotNumber`) como no recebimento |
| F3 | Inventário com falta em lote todo bloqueado não aprovava | A falta sai do disponível e depois dos bloqueios do lote |
| F6 | Total da nota não era conferido quando havia recusas | A soma do que entrou não passa do total da nota |
| F7 | A visão da rede escondia a unidade zerada com mínimo | Aparece com 0 e "abaixo do mínimo" |
| F8 | Leitura de temperatura errada com mais de 24 h não se corrigia | A correção vale depois da janela, mantendo o horário da leitura corrigida (CHECK do banco ajustado) |
| F17 | Alerta de recebimento sem pedido para todo leitor; licença do fornecedor no fuso da unidade da requisição | Alertas de recebimento (sem pedido, bonificação, preço) só para quem tem `stock.adjust`; licença no fuso da unidade do pedido |
| S6 (parte) | Bonificação sem alerta | Recebimento com bonificação gera o alerta para o Gerente |
| S9 | O banco aceitava aprovação sem aprovador e `editor_ids` nulo | CHECK `approved_at ⇔ approved_by` (pedido e inventário); `editor_ids NOT NULL` |
| S14 | Leitura do XML sem recusar DOCTYPE/ENTITY (expansão de entidades) | Recusada antes de ler |
| F18 (parte) | `stock.conversion_invalid` apontava um campo que a tela não tem | Aponta `items.N.lots.0.doses` |
| F11 | O roteiro do README travava no passo 4 | Passos corrigidos (caixa de confirmação, justificativa sem pedido, unidade do outro CNPJ) e a segunda NF-e sintética `docs/homologacao/nfe-sintetica-etapa3-temperatura.xml` |

## 2. Telas e mock (T-0010, Codex)

- **F1 (ALTA):** o cartão de Aprovações mostra o que está sendo aprovado:
  - a validade nova;
  - a chave da NF de devolução;
  - o motivo da perda;
  - a nota do estorno;
  - as linhas do saldo inicial.
- **F18:** o `detail` dos erros aparece na tela.
- **F9 (parte):** a leitura fora da faixa oferece o bloqueio por excursão também depois de recarregar a página.
- **Paridade:** o mock fica igual à API nas regras novas da seção 1.

## 3. Pendências registradas (sem impacto na homologação)

- **S10:** `stock_post` não confere o estado da referência do lançamento (inventário aprovado, pedido aprovado). A API sempre passa referências válidas; é defesa em profundidade.
- **S11:** recolhimento e reservas: o recolhimento bloqueia só doses livres. Hoje nada reserva; vale para o M06/M08 (agenda e aplicação).
- **S13a:**
  - **Problema:** as rotas de criação do estoque guardam a resposta na idempotência por 24 h, com os nomes dos funcionários. Fornecedores e compras guardam só o id.
  - **Correção prevista:** trocar por `replayById`.
- **F12:** o lote achado no inventário nasce na contagem, não na aprovação (mitigado pela trava; mudar exige outro modelo de dado).
- **F14:** FEFO como função pura do domínio para o M07 (hoje existe só na leitura do saldo).
- **F15:** a validade curta (30 dias) é constante, não configurável.
- **F16:** a auditoria não tem eventos próprios para a recusa na porta nem para a mudança de situação do pedido causada pelo recebimento. O custo opcional do saldo inicial não é gravado (vai para o módulo financeiro).
- **F9 (resto):** pré-marcar os lotes do equipamento no bloqueio por excursão exige devolver o equipamento de armazenamento no saldo.

## 4. Decisões do proprietário

1. **Bonificação ou doação (S6):**
   - **Hoje:** entra sem pedido, sem justificativa e sem aprovação, só com o alerta ao Gerente (decisão 10).
   - **Pergunta:** exigir justificativa? Ou aprovação acima de um número de doses?
2. **Saldo inicial (S12):** hoje pode ser pedido a qualquer momento, sempre com aprovação de outra pessoa. Restringir à implantação da unidade (antes do primeiro movimento)?
3. **Correção de leitura de temperatura (S8):**
   - **Hoje:** a mesma pessoa que registrou a excursão pode corrigi-la; o alerta some, e a correção fica no histórico e na auditoria.
   - **Pergunta:** exigir que outra pessoa revise a correção de uma leitura fora da faixa?
4. **Contato do fornecedor (S13c):** o detalhe mostra nome, e-mail e telefone do contato a quem tem `suppliers.read` (Gerente, Financeiro), sem auditar a leitura. Auditar ou restringir?
5. **Horário do alerta de temperatura (F13):** 12 h sem leitura, provisório até o responsável técnico definir os horários do expediente.

## 5. Conferido e de acordo (dos revisores)

- **Banco e RLS:**
  - RLS `ENABLE + FORCE` nas tabelas novas, com FKs compostas com `tenant_id`;
  - funções `SECURITY DEFINER` com `search_path` fixo e grants mínimos;
  - `stock_balances` e `stock_movements` só leitura para a aplicação.
- **Permissões:**
  - conferidas na unidade do registro;
  - rotas de rede exigem vínculo de rede.
- **Controle duplo e alçadas:**
  - controle duplo em pedidos de compra, pedidos do estoque e inventário (inclusive `counter_ids`);
  - alçadas por papel.
- **LGPD:**
  - contato do fornecedor fora das listas, da auditoria e da idempotência;
  - o XML da NF-e nunca é guardado nem enviado;
  - nada pessoal em URL.
- **Regras e roteiro:**
  - transições de compra, conversão em doses, chave da NF-e, FEFO na leitura, inventário cego e cadeia de frio estão conforme o documento;
  - o roteiro do README e a NF-e sintética conferem.
