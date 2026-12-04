# ADR-0038 — Conferência do estoque físico: a conferência do dia, os avisos e o frasco multidose aberto

- **Situação:** aceita (03/12/2026).
- **Pedido do proprietário (03/12/2026):** "Faça com que ao enviar para o DataSus a informação o sistema verifique se
  foi dado baixa no estoque a vacina. Caso não tenha sido dada baixa criar um alerta e baixar imediatamente."
- **O que preocupa o proprietário** (resposta de 03/12): "o estoque físico não bater com o do sistema".
- **A escolha** (03/12): **"As duas de uma vez"**. A parte 1 é a conferência do dia, os avisos ao gerente e o lembrete
  de contar. A parte 2 é o controle do frasco multidose aberto.

## Contexto

A baixa da dose aplicada já é garantida pelo banco:
- a aplicação, a baixa e o envio ao DataSUS saem numa única transação;
- `vaccine_applications.stock_movement_id` é obrigatório, único e ligado ao livro do estoque.

A conferência pedida antes do envio ao DataSUS nunca acharia nada, e uma "baixa imediata" automática poderia baixar
a mesma dose duas vezes. O que separa o físico do sistema está fora do sistema:
- a dose aplicada sem registro;
- a quebra não lançada;
- a sobra do frasco multidose aberto, jogada fora ao vencer;
- o erro de contagem no recebimento.

Só a contagem do físico acha essas diferenças. O M04 já tem o inventário com contagem cega (2.4.10):
- quem conta não vê o esperado;
- o ajuste sai só na aprovação, por quem não contou.

Faltavam quatro coisas:
- o lembrete de contar;
- o aviso ao gerente;
- a contagem curta do fim do dia;
- o controle do frasco aberto.

## Decisão

### Parte 1 — a conferência do dia e os avisos

1. **A conferência do dia é um inventário com `scope = 'daily'`.** O inventário de sempre é `scope = 'full'`.
   - **A mesma máquina:** contagem cega, esperado gravado no instante de cada contagem, aprovação por quem não contou,
     ajustes `adjust_in`/`adjust_out` pela `stock_post`.
   - **Um inventário ativo por unidade** (aberto ou submetido), como hoje. Enquanto uma conferência com diferença
     espera a aprovação, a próxima não abre. Motivo: duas contagens da mesma falta não podem virar dois ajustes.
2. **Os lotes do dia (`dayLots`).** São os lotes que a conferência do dia exige contar:
   - os lotes com qualquer movimento físico (`on_hand_delta ≠ 0`) na unidade, no dia da conferência (fuso da unidade);
   - os lotes com frasco multidose aberto na unidade.
   - Os demais lotes com saldo podem ser contados também, e não ser contado não ajusta nada, como no inventário
     parcial.
   - **Para submeter**, todos os lotes do dia, calculados na hora do envio, precisam de contagem. Senão, o envio é
     recusado com `stock.daily_check_incomplete`, que diz quantos faltam e não revela o esperado.
3. **A conferência do dia sem diferença fecha sozinha.** Se todas as contagens baterem com o esperado, ao submeter
   ela vai para `closed` ("Conferido sem diferença"):
   - não há ajuste a aprovar, e o gerente não precisa abrir nada todo dia;
   - com qualquer diferença, ou com lote achado, fica `submitted` e espera a aprovação.
   - **Quem contou fica sabendo** se bateu ou não, mas não fica sabendo quanto deveria haver. A diferença continua no
     sistema e avisa o gerente: quem contou não cancela a conferência submetida (decisão 4) e não consegue esconder a
     falta contando de novo.
   - **O inventário completo** continua sempre com a aprovação.
4. **Só quem aprova cancela uma contagem submetida.** O cancelamento depois do envio fica com quem tem `stock.adjust`
   e não contou. O inventário aberto continua cancelável por quem conta ou aprova. Antes, quem contou podia cancelar
   a submetida, e a diferença sumia.
5. **Os avisos novos do estoque.** Eles entram em `GET /stock/alerts` e, por ele, na central de avisos (ADR-0025):
   - **`inventory_awaiting_approval`**: a contagem submetida, para quem tem `stock.adjust` na unidade e não contou.
     Com diferença, o aviso é crítico e diz em quantos lotes; sem diferença, é de atenção.
   - **`daily_check_pending`**: é um aviso por unidade, para quem tem `stock.count`:
     - houve aplicação depois da última contagem submetida hoje: "Conferência do estoque de hoje pendente" (informação);
     - a conferência do último dia anterior com aplicação não foi feita, nem a de hoje: aviso de atenção, com a data;
     - hoje, só a aplicação (`consume`) cobra a conferência, e ela vale como conferência dali para trás;
     - a rotina `daily_stock_check` liga e desliga.
   - **`inventory_overdue`**: nenhum inventário completo aprovado na unidade nos últimos N dias. É para quem tem
     `stock.count` ou `stock.adjust`.
     - N vem da rotina `inventory_overdue`: de 1 a 180 dias, 30 por padrão.
     - Sem nenhum inventário aprovado, conta a partir do primeiro movimento do estoque da unidade.
   - **`open_vial_expired`** (parte 2).
   - **A rotina desligada** some também do `GET /stock/alerts`: o estoque lê as rotinas da rede para estes três
     avisos.
6. **Para achar a falta.** Na contagem revelada, para quem aprova, cada lote traz `dayApplications`: as aplicações
   registradas daquele lote, na unidade, no dia da contagem.
   - A tela leva às pessoas vacinadas com o lote (`GET /applications/by-lot/:lotId`, auditada) e à fila de aplicação.
     Uma dose vendida e não registrada costuma ser a que falta.
   - Nenhum nome de paciente no inventário nem nos avisos.

### Parte 2 — o frasco multidose aberto

7. **A tabela `stock_open_vials`.** Um frasco aberto de um lote, numa unidade.
   - Guarda as doses por frasco e a validade depois de aberto, as duas **copiadas** da apresentação, e as doses
     usadas.
   - **Situação:**
     - `open`: aberto;
     - `used_up`: todas as doses usadas;
     - `discarded`: descartado, pela perda ou pela contagem.
   - **"Vencido"** não é uma situação: é `open` com `expires_at` no passado.
   - Os campos fechados têm CHECK no banco; a tabela tem RLS por tenant; `sl_app` faz SELECT, INSERT e UPDATE, sem
     DELETE.
8. **A aplicação abre e usa o frasco, na mesma transação da baixa.** Isso vale quando a apresentação tem mais de uma
   dose por frasco.
   - A aplicação usa o frasco aberto e não vencido daquele lote na unidade, o mais antigo.
   - Sem frasco aberto, abre um novo: doses usadas = 1; vencimento = agora + a validade depois de aberto.
   - O frasco que completa as doses passa para `used_up`.
   - A aplicação guarda `open_vial_id`.
   - Duas aplicações do mesmo lote não abrem dois frascos ao mesmo tempo: a baixa já trava a linha do saldo do lote.
9. **FEFO com o frasco aberto primeiro.** Entre os lotes da vacina, o que tem frasco aberto e não vencido vem antes,
   porque é o que vence primeiro. Depois vêm o lote reservado (ADR-0018) e a ordem da validade.
   - A opção do lote mostra as doses que restam no frasco e a hora do vencimento (`openVial`).
   - Aplicar em outro lote continua pedindo o motivo.
10. **O estorno devolve a dose ao frasco** quando o frasco ainda está aberto e não venceu, e o produto não foi
    descartado: as doses usadas voltam uma, e o `used_up` volta a `open`. Com o produto descartado (C-26), o frasco
    não muda.
11. **O frasco vencido com sobra vira aviso, não perda automática.** O aviso `open_vial_expired` é crítico e vai para
    quem tem `stock.loss` na unidade: "registre a perda de N doses".
    - **N** é o menor entre as doses que restam no frasco e o saldo físico do lote na unidade.
    - O aviso leva à perda de sempre, já preenchida com o lote, as doses, o motivo "Frasco aberto vencido" e o frasco
      (`openVialId`). Vale o limite diário: acima dele, vira pedido de perda.
    - Quem descarta é uma pessoa. O sistema não lança a perda sozinho: a perda automática esconderia um frasco vencido
      que continua na geladeira e sendo usado.
12. **Quem fecha o frasco:**
    - **a perda com `openVialId`:** fecha aquele frasco;
    - **a perda com o motivo "Frasco aberto vencido", sem `openVialId`:** fecha o frasco vencido mais antigo do lote na
      unidade;
    - **a aprovação de um inventário:** fecha os frascos vencidos dos lotes contados, porque a contagem já acertou o
      físico.
    - O frasco fechado guarda o motivo e o lançamento, o pedido ou o inventário.
13. **A virada.** Os lotes multidose já em uso não têm frasco registrado, e o primeiro frasco depois da publicação
    abre cheio. As doses que restam no aviso nunca passam do saldo do lote, e a primeira conferência do dia acerta o
    resto.

## Consequências

- **Contratos 0.40.0:**
  - o escopo, o `dayLots`, a situação `closed` e o `dayApplications` do inventário;
  - os quatro avisos novos e as entidades `stock_inventory`, `stock_open_vial` e `unit`;
  - o frasco aberto e `GET /stock/open-vials`;
  - o `openVialId` na perda e o `openVial` na opção do lote da aplicação;
  - as três rotinas novas: `daily_stock_check`, `inventory_overdue` e `open_vial_expired`.
- **Migração:**
  - `stock_inventories.scope` e a situação `closed`;
  - a tabela `stock_open_vials`;
  - `vaccine_applications.open_vial_id`;
  - o CHECK das rotinas.
- **O web** fica com a T-0065 do Codex:
  - o botão "Conferir o dia";
  - os lotes do dia primeiro na contagem;
  - a situação "Conferido sem diferença";
  - as pistas da falta para quem aprova;
  - os frascos abertos no estoque;
  - a perda preenchida pelo aviso;
  - o frasco na escolha do lote da aplicação.
- **Fica de fora:**
  - a conferência por unidade de medida (frascos e caixas); a contagem continua em doses;
  - a foto da geladeira;
  - a contagem feita por duas pessoas.
