# ADR-0013 — Registro de aplicação: uma transação, imutável, com o estoque

- **Situação:** proposta (21/11/2026). Fecha antes da primeira migração do M08 e é revisada junto com ela.
- **Contexto:** Etapa 5, M08 (`.ai/architecture/M08-aplicacoes.md`). Decisões D1–D7 aprovadas pelo proprietário em 21/11/2026.

## Contexto

Aplicar uma vacina muda três coisas que precisam ficar coerentes para sempre:
- o **direito de dose** da venda (M05), que deixa de estar pendente;
- o **estoque** do lote (M04, ADR-0010), que perde uma dose;
- o **registro de saúde** da pessoa, que fica para a caderneta, para a fiscalização sanitária e, depois, para a RNDS.

Um erro em qualquer uma delas dá dose aplicada sem baixa, dose cobrada duas vezes ou registro de saúde sem lote. São problemas de rastreabilidade sanitária, não só de dinheiro.

## Decisão

### 1. Uma transação, na ordem global das travas

A rota de aplicação faz, numa única transação e com `Idempotency-Key`:
1. trava o **direito de dose** (`FOR UPDATE`) e confere que ele está pendente, é da mesma pessoa e da mesma vacina;
2. grava `vaccine_applications` e `application_screenings`;
3. chama `stock_post()` com `kind = 'consume'` e a referência da aplicação. A função já trava o lote e o saldo na ordem global do ADR-0010 e recusa lote vencido, bloqueado ou sem saldo;
4. marca o direito como `applied`, com a unidade de aplicação.

A ordem das travas segue a do ADR-0010 (§5): direito de dose, depois lote, depois saldo. Assim não há deadlock com as vendas e os ajustes de estoque.

### 2. Guardas no banco, não só na API

Um gatilho em `vaccine_applications`, escopado a `current_user = 'sl_app'`, como os do M06, confere:
- o lote é de uma apresentação da vacina do direito de dose;
- o direito está pendente (ou reservado) e pertence à pessoa da aplicação;
- a unidade da aplicação é a do movimento de estoque;
- o vacinador tem registro profissional preenchido.

`stock_movements` passa a exigir a referência da aplicação no `consume` (CHECK de referência por tipo, ADR-0010 §1).

### 3. Imutável; correção por estorno com controle duplo

- `vaccine_applications` e `application_screenings` só recebem INSERT: sem UPDATE nem DELETE para o `sl_app`.
- **O estorno:**
  - grava `application_reversals`;
  - gera um movimento de estoque `reversal` que devolve a dose ao lote;
  - volta o direito a `pending`.
- Quem estorna não pode ser quem aplicou: controle duplo na API e no gatilho, como o ADR-0010 §8.
- Uma aplicação estornada continua visível no histórico, marcada como estornada.

### 4. Dado de saúde

- **Leitura:** a do histórico de aplicações de uma pessoa é auditada (`application.history_viewed`), com o mesmo limite e o mesmo intervalo do `patient.viewed` do M02.
- **Texto livre** (motivo, conduta do ESAVI, descrição): cifrado com a chave de dados pessoais (ADR-0009).
- **Nunca em log nem em URL:** nome, CPF, respostas da triagem ou texto livre.
- **Acesso:** pelo vínculo com a unidade da aplicação. O histórico de outras unidades da rede aparece só com `applications.read` de rede, para que a mesma pessoa tenha uma caderneta única.
- **A fila da sala de vacina** (22/11, C-17): `GET /dose-entitlements` aceita `sales.read` **ou** `applications.write` na unidade. Quem aplica vê os direitos de dose (número da venda, vacina e pessoa), sem preço, pagador nem pagamento; as vendas continuam só com `sales.read`.

### 5. Pronto para a RNDS, sem integrar agora (D3)

- A aplicação guarda os campos do Registro de Imunobiológico Administrado: estabelecimento (CNES da unidade, campo novo), profissional (CNS ou CPF do vacinador), imunobiológico, lote, fabricante, dose, via, local, data e estratégia.
- **O envio:** uma fila (`rnds_outbox`, depois) lê as aplicações e os estornos, sem mudar a tabela da aplicação.

## Alternativas descartadas

- **Baixar o estoque num segundo passo, assíncrono:** abre a janela de "aplicada sem baixa" e quebra o FEFO na concorrência.
- **Atualizar a aplicação para corrigir:** perde a trilha sanitária; a fiscalização pede o histórico das correções.
- **Guardar a triagem como texto livre:** não dá para auditar nem para mudar as perguntas com versão.

## Consequências

- **Aplicar fica mais lento:** algumas travas a mais por aplicação, bem abaixo do ritmo de uma sala de vacina.
- **Mudanças em tabelas que já existem:**
  - o CHECK de referência do `stock_movements` (nova coluna `application_id`);
  - campos novos em usuários (registro profissional) e em unidades (CNES).
- **Testes obrigatórios:** concorrência de dois vacinadores no mesmo direito, lote vencido e bloqueado no banco, estorno por outra pessoa e isolamento entre redes.
