# Etapa 4b (empresas, contratos e financeiro): revisão independente da API

_15/11/2026. Três revisores independentes, só de leitura: segurança e LGPD (S1–S12), negócio e finanças (N1–N16) e banco e concorrência (D1–D12). O Claude conferiu cada achado no código antes de corrigir. A revisão cobre a API e o banco (`3508fcf..HEAD`). As telas são revisadas na T-0014._

## Resumo

| | Segurança/LGPD | Negócio e finanças | Banco e concorrência |
|---|---|---|---|
| ALTA | 2 (S1, S2) | 2 (N1, N2) | 2 (D1, D2) |
| MÉDIA | 2 | 4 | 4 |
| BAIXA | 8 | 10 | 6 |

Três achados se repetem entre os revisores:
- S2 = N2 = D1: a dispensa da aprovação sobrevive à mudança do valor;
- N1 = D4: cancelamento com parcela paga em parte;
- S4 = N8: permissão na conta da baixa.

**O que foi feito:**
- migração `20261115030000_m06_revisao_4b`, numa transação;
- serviços da API;
- testes novos em `test/commerce/settlements.e2e.test.ts` (bloco "revisão da 4b" e decisão 28) e em `test/supplies/stock.e2e.test.ts` (decisão 12).

Os contratos não mudam (continuam na 0.6.1). Seguem para o proprietário as decisões da seção 3; as pendências baixas estão na seção 4.

## 1. Corrigido pelo Claude

| # | Achado | Correção |
|---|---|---|
| S1 (ALTA) | O extrato da conta mostrava o saldo e os movimentos do caixa em uso (fura a contagem cega da decisão 20) | O caixa com sessão aberta ou em recontagem (ou com uma sessão ainda não fechada de quem consulta) responde `cash.session_active` |
| S2/N2/D1 (ALTA) | A dispensa da aprovação (decisão 12) continuava valendo depois que o valor mudava na conferência, e uma pessoa só pagava a nota | Na API e no banco: mudar o valor derruba a dispensa e grava quem mudou (`amount_changed_by`, que não aprova). "A conferir" → "aprovado" só com a dispensa. A dispensa não nasce depois da inclusão. Os títulos da nota não passam do total dela + R$ 0,05 (`finance.installments_mismatch`) |
| N1/D4 (ALTA) | Cancelar uma venda à empresa com parcela paga em parte dava 500 (cancelamento total) ou criava crédito para quem ainda devia (parcial) | A redução da fatura não corta parcela paga em parte. O pedido é recusado na hora (`sale.invalid_transition`, "conclua ou estorne a baixa dela"), e a aprovação confere de novo |
| D2 (ALTA) | Por SQL direto, uma linha nova entrava num lote já lançado e baixava um título sem dinheiro | A trava da linha recusa lote já lançado. A conferência do razão ganha "lote × linhas + ajuste" (`settlement_lines`) |
| N3 (MÉDIA) | A devolução por PIX podia ser paga depois que a confirmação do PIX de origem fora estornada (perda real) | A devolução só se paga com o PIX ou a transferência de origem baixado (API e banco). A confirmação não se estorna depois que a devolução foi paga |
| N4 (MÉDIA) | A troca da devolução para dinheiro dispensava a confirmação do PIX | A execução de qualquer devolução de pagamento por PIX ou transferência exige a confirmação (`sale.payment_unconfirmed`) |
| N5 (MÉDIA) | O título já pago com marca (recebimento estornado, devolução ao fornecedor) não gerava alerta | Alerta também para o título pago com essas marcas |
| N6 (MÉDIA) | Os alertas olhavam só os 500 títulos abertos mais antigos | Uma busca por tipo de alerta, cada uma com o seu limite |
| S4/N8 (MÉDIA) | A baixa não conferia a permissão na conta (o papel de unidade baixava na conta bancária da rede), e o cofre de outra unidade dava uma mensagem diferente da de conta inexistente | `finance.write` na unidade da conta; a bancária sem unidade só de rede; a mesma resposta para conta sem permissão e conta inexistente |
| D3 (MÉDIA, em parte) | Linha zero (desconto igual ao principal) baixava a fatura sem dinheiro | Nenhuma linha zero ou negativa, fora do débito do adquirente (API e banco). O teto de juros, multa e desconto está na seção 3 |
| D5 (MÉDIA, em parte) | Título aprovado sem carimbo, ou já nascido aprovado ou baixado | CHECK: "aprovado" exige a aprovação ou a dispensa. O título nasce "a conferir" ou "em aberto", sem baixa e sem decisões |
| D6 (MÉDIA, em parte) | O banco não conferia o tipo da conta na baixa e na transferência | A baixa aceita só banco ou cofre. Transferência entre banco e cofre do mesmo CNPJ; do cofre para o banco, só o depósito (N13) |
| N10 | Desconto na baixa da devolução concluía a devolução com menos dinheiro | Devolução e crédito à empresa saem pelo valor, sem juros, multa nem desconto (API e banco) |
| N11 | O fluxo realizado contava o saldo inicial e ignorava as diferenças de chegada no trânsito | Sem o saldo inicial; com as diferenças de chegada do trânsito |
| N13 | A "transferência" do cofre para o banco pulava o trânsito | Recusada (API e banco): use o depósito |
| N14/D9 | A baixa do adquirente travava as vendas dos recebíveis | Só a fatura, o crédito, a devolução e o PIX do balcão travam a venda |
| N15 | A descrição da parcela crescia a cada corte e acabava em 500 | O sufixo não se repete |
| N16 | O estorno da baixa do título da nota estornada reabria o título como pagável | Com a marca `receipt_reversed_paid` e sem baixa, o título sai cancelado com o estorno |
| S5 | O saldo da conta de trânsito (do CNPJ) aparecia para quem lê só uma unidade | Só para a rede |
| S8 (em parte) | A trilha do título usava a descrição (texto livre no lançamento manual); `refundsCancelled` saía oculto | Rótulo gerado pelo servidor (direção, origem e parcela); o campo entra na lista da auditoria |
| D7 | O lançamento uma vez só estava sem índice único | Índices únicos parciais: um lançamento por lote e um estorno por linha |
| D8 | Os gatilhos deferidos da 4b deixavam passar quando o tenant mudava até o commit | Falham fechado, como o da 4a |
| D10 | Por SQL direto, um pagamento de balcão entrava numa venda à empresa | O banco recusa: só na venda de balcão |
| D11 | Migrações sem transação | A migração nova roda em `BEGIN`/`COMMIT`; as já aplicadas não mudam |

## 2. Conferido e correto (nos três pareceres)

- **Tenant e privilégios:** RLS habilitada e forçada nas 5 tabelas novas; privilégios por coluna; funções SECURITY DEFINER com `search_path` fixo e o EXECUTE revogado.
- **Rotas e permissões:**
  - as 32 rotas novas na matriz de isolamento;
  - a permissão da tabela 2.3 em cada rota, e a unidade do recurso conferida no serviço;
  - controle duplo na aprovação, no estorno e na decisão 28.
- **LGPD:**
  - o contato da empresa fora das listas e da auditoria;
  - a chave PIX cifrada e lida com auditoria;
  - descrições sem vacina;
  - fluxo de caixa só agregado;
  - `REDACT_PATHS` com os campos novos.
- **Concorrência:**
  - ordem de travas sem ciclo;
  - corridas de baixa dupla, baixa × cancelamento e encerrar contrato × confirmar venda serializadas;
  - numeração com trava consultiva e UNIQUE.
- **Funções recriadas** (`finance_post`, `finance_apply`, conferência do razão): sem perda de ramos.
- **Regras:**
  - fatura, cortesia e crédito na ordem certa;
  - débito do adquirente, ajuste e retenções;
  - PIX confirmado pela baixa;
  - contas a pagar das notas;
  - dinheiro em centavos inteiros com arredondamento meio para cima.

## 3. Para o proprietário

**Respostas de 15/11/2026:** aprovadas as recomendações; viraram as decisões 29 a 33. As de 29 a 32 já estão implementadas pelo Claude (contratos 0.6.2, migração `20261115040000_m06_decisoes_29_32`), com as telas na T-0014-r3. A 33 fica para depois.

| # | Questão | Recomendação do Claude |
|---|---|---|
| S3/D3 | **Teto de juros, multa, desconto e retenções na baixa.** Hoje quem tem `finance.write` lança qualquer valor nesses campos. Exemplos: uma conta a pagar aprovada de R$ 10 sai com R$ 50.000 de juros; uma fatura de R$ 10.000 se baixa com R$ 9.990 de desconto | **Na conta a pagar:** juros e multa até os do contrato ou da nota, e acima disso outra pessoa com `finance.approve`. **Na conta a receber:** desconto ou retenção acima de 5 % do principal pede outra pessoa. Os campos entram na auditoria |
| S10 | **Depósito confirmado por quem o enviou.** Quem envia R$ 1.000 pode confirmar R$ 900, e a diferença vira "diferença de caixa" | Controle duplo só quando há diferença: o depósito com diferença é confirmado por outra pessoa |
| N9 | **Saldo pago em parte que nunca se encerra.** Exemplo: uma conta a pagar de R$ 1.000 com R$ 600 pagos e o resto perdoado | Um "abatimento" com motivo, aprovado por outra pessoa com `finance.approve`, que encerra o saldo sem dinheiro |
| S12 | **Razão social de MEI** (costuma trazer nome e CPF) na busca por URL e no rótulo da auditoria | Busca por `POST …/search` (como a de pessoas) e rótulo com o CNPJ mascarado na auditoria |
| N7 | **Reparcelar a nota na conferência:** dividir o título sem vencimento ou juntar duplicatas | Operação de reparcelamento "a conferir", fechando com o total da nota (melhoria; não bloqueia a homologação) |

## 4. Pendências (baixa)

**17/11/2026:** S9, D5/S11 (as marcas só crescem) e D12 (a devolução pendente só cai pelo "não recebido") também foram resolvidos. Ficam o estorno do ajuste do adquirente e o cancelamento por origem no banco. **16/11/2026:** S6, S7, S8, N12 e D9 foram resolvidos (contratos 0.6.3). N8 e o "vendido × recebido" foram decididos sem mudança. Os detalhes estão em `.ai/architecture/C-14-execucao.md`. Ficam S9, D5/S11 e D12.

- **S6:** as transições de título e de contrato sem `Idempotency-Key`. A `version` evita efeito duplo, mas o reenvio responde 409.
- **S7:** a idempotência das transferências guarda a resposta inteira (nomes e notas). O recebimento do M04 continua igual (S13a da Etapa 3).
- **S8:** a auditoria ainda não tem o CNPJ (`legal_entity_id`) por evento.
- **S9:** o contato da empresa volta nas respostas de cadastro e edição sem `contact_viewed`.
- **D5 e S11** (defesa em profundidade): cancelamento por origem só pela API e `flags` além da dispensa livres para o `sl_app`.
- **D12:** o ajuste do lote do adquirente não tem estorno. A devolução `pending → cancelled` só é segura pelo CHECK de totais.
- **N8:** a conta bancária com unidade padrão só baixa títulos daquela unidade.
- **N12:** o título sem vencimento fica fora do fluxo de caixa. O total à parte exige um contrato novo e vai junto com as telas.
- **"Vendido × recebido" das empresas** (a confirmar): o resumo de vendas da 4a não conta a baixa da fatura no "recebido".
- **D9:** o texto do ADR-0011 sobre a ordem de travas (contrato → venda) precisa de acerto.
