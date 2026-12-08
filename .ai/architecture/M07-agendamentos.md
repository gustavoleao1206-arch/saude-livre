# Etapa 5 — M07 Agendamentos (Fase A, análise)

> **Situação:** análise feita em 23/11/2026, a pedido do proprietário ("Continue o módulo de agendamento"). A Etapa 5 junta o M07 e o M08. O M08 veio primeiro (decisão D1 do M08), e a agenda completa a etapa.
>
> **Decisões do proprietário em 23/11/2026** (seção 4):
> - AG1, AG2, AG3, AG5 e AG6 como recomendadas;
> - **AG4:** a confirmação vai por **envio automático pelo WhatsApp oficial**. O código usa um emissor simulado até a contratação do serviço, que volta ao proprietário com o custo;
> - **AG7:** o **atendimento em domicílio entra**; a vacinação em empresas fica para depois.
>
> **Fase B e código do M07a em 23/11/2026** (seção 3; ADR-0018 e ADR-0019; contratos 0.13.0): agenda na unidade, reserva de estoque e confirmação pelo WhatsApp com o emissor simulado. Telas na T-0028 (Codex), aprovadas em 24/11/2026.
>
> **AG8 a AG10 respondidas em 24/11/2026** (seção 4): a taxa de domicílio vem da tabela e a venda é paga antes da visita; não há limite fixo de área nem de visitas por turno; a aplicação é registrada na hora, no celular do aplicador.
>
> **Ainda pendente:** o responsável técnico (RT) confere as regras da vacinação em domicílio (seção 2.7), antes da parte M07b.

## 1. Objetivo

A agenda marca dia e hora para a pessoa tomar a vacina **na unidade ou em casa**. Ela também garante a dose no estoque perto da data, confirma o horário pelo WhatsApp e leva a pessoa até a sala de vacina (M08) ou o aplicador até a casa.

Ela atende:
- a venda com aplicação futura (fluxo B do M05), que hoje cria o direito de dose e para aí;
- as doses seguintes de um esquema, sugeridas pela situação vacinal (ADR-0014);
- as doses dos pacotes (M09), que nascem para agendar;
- mais tarde, o chatbot (M11 modo C), que precisa da agenda para marcar.

O envio pelo WhatsApp feito aqui é a primeira peça do canal de mensagens. O M11 modo B (mensagens automáticas do CRM) e o modo C (chatbot) vão usar o mesmo canal.

## 2. Fase A — Análise

### 2.1 O que já existe e a agenda reaproveita

| Peça | Onde | Uso na agenda |
|---|---|---|
| Direito de dose com os estados `scheduled` (agendada) e `reserved` (reservada) | M05: CHECK `dose_entitlements_status_check` e `DOSE_ENTITLEMENT_STATUSES` | Os estados já existem. Mas a guarda `dose_entitlements_guard` (migração do M08) **recusa** hoje a ida a eles. O M07 abre as transições da seção 2.5 |
| Venda com `intent = 'scheduled'` (aplicar depois) | M05 | O direito nasce pendente e espera a agenda |
| Serviço como item da venda (`sale_services`, item `service`) | M05 | A taxa de domicílio (AG8) |
| Movimentos `reserve` e `release` e a coluna `stock_balances.reserved` | M03/M04: CHECK do razão e `stock_post(...)`, com `reserved + blocked ≤ on_hand` | A reserva usa o razão como está. `stock_post` já recusa reservar lote vencido. Nenhum código lança esses tipos hoje |
| FEFO (o lote que vence primeiro sai primeiro) | Só como ordenação SQL: `lots()` no M08 e `nextFefoLot` no estoque | A revisão da Etapa 3 deixou a F14: "FEFO como função pura do domínio para o M07". O M07 a faz, com a regra "lote válido **na data agendada**" (diagnóstico inicial) |
| Bloqueio e recolhimento de lote | M03/M04, item 9 | O documento do estoque já decide: "o bloqueio prevalece; a reserva é liberada e o M07 tenta outro lote ou avisa". Hoje o recolhimento só bloqueia as doses livres |
| Equipamentos de frio e leituras de temperatura (`cold_equipments`, `temperature_readings`) | M04 | A caixa térmica do domicílio (regra 14) |
| Aplicação que aceita o direito `reserved` | M08: `vaccine_applications_guard` e `applications.service.ts` | O consumo hoje não baixa o `reserved`. Com a reserva, a aplicação passa a consumir a dose do lote reservado |
| Fila da sala de vacina | M08 | A pessoa agendada que chega entra na mesma fila |
| Situação vacinal com `dueFrom` (a data a partir da qual a dose pode ser tomada) | ADR-0014, `vaccinationStatus` | Sugere a data da próxima dose e avisa quando o agendamento fica antes do intervalo mínimo |
| Unidade com fuso horário (`units.timezone`) | M01 | A agenda é no fuso da unidade. **Não existem** horário de funcionamento, salas nem capacidade (o M01 deixou "horários de funcionamento entram com Agendamentos") |
| Endereço do paciente (`AddressSchema`) | M02 | O endereço da visita em domicílio |
| "Pode contatar?" (`ConsentsService.canContact`) | M02 | O lembrete de dose usa a finalidade `vaccination_reminders`. O M02 já decidiu que **confirmação e remarcação** são comunicações do serviço: não dependem de consentimento, com direito de oposição |
| Fila com emissor simulado (`fiscal_documents`, ADR-0015) | M13 | O mesmo desenho serve para a fila de mensagens: na fila, enviada, entregue, lida ou com falha |
| Padrão de job por tenant (`JobTenantsService`) | Núcleo | Para o job diário da agenda e a fila de mensagens |
| Permissão `appointments.read`, menu, cartão "Agendamentos de hoje" e duas páginas provisórias | Contratos, papéis padrão e web | O M07 cria as permissões de escrita e troca as páginas provisórias pelas telas (Codex) |

### 2.2 Dentro do escopo

**M07a, agenda na unidade e confirmação pelo WhatsApp:**

| # | Item | Como |
|---|---|---|
| 1 | **Grade da unidade** (AG1) | Horário de funcionamento por dia da semana, intervalo entre horários (por exemplo, 15 min) e vagas por horário. Exceções por data: feriado, fechamento ou horário especial |
| 2 | **Agendamento** (AG2) | Pessoa (paciente ativo), unidade, dia e hora, e as doses. Cada dose é um **direito já vendido** ou uma **vacina a vender na chegada** |
| 3 | **Situações** | Agendado → confirmado → chegou → atendido, ou faltou, ou cancelado. Remarcar cancela o horário e cria outro, ligado ao primeiro |
| 4 | **Reserva de estoque** (AG3) | Quando faltarem 7 dias ou menos, o lote pelo FEFO válido na data. Usa os movimentos `reserve` e `release` do razão, ligados à dose do agendamento |
| 5 | **Chegada na recepção** | A dose a vender vira venda (M05) na hora; a dose já vendida vai para a fila da sala de vacina (M08) |
| 6 | **Aplicação** | Consome a dose reservada, e o direito passa de `reserved` a `applied` |
| 7 | **Falta e cancelamento** (AG5) | Liberam a reserva, e o direito volta a pendente. A falta fica registrada, sem multa nem bloqueio |
| 8 | **Confirmação automática pelo WhatsApp** (AG4) | Na véspera, uma mensagem com botões "Confirmar" e "Preciso remarcar". A resposta muda a situação do agendamento. Usa o emissor simulado até a contratação do WhatsApp oficial |
| 9 | **Lista de pendências da recepção** | Quem não respondeu, quem pediu para remarcar, as mensagens com falha e quem não tem WhatsApp. A recepção liga e registra o resultado, como no CRM modo A. **Com o canal desligado** (`disabled`, no ar até a contratação), o horário de hoje ou de amanhã ainda não confirmado entra como "Confirmar por telefone" (`confirm_by_phone`, melhoria A1 de 05/12/2026, contratos 0.44.0): a confirmação da véspera fica na fila e não sai. **A falta** (melhoria A5 de 06/12/2026, contratos 0.46.0, ADR-0041) entra como "Faltou: remarcar" do dia seguinte até 7 dias depois, e sai com outro horário depois dela ou com o contato que encerra. Ao agendar, a nota "Faltou N vezes nos últimos 12 meses", sem bloquear (AG5) |
| 10 | **Sugestão de data** | A próxima dose pela situação vacinal e, no pacote, pela previsão do M09. **O esquema inteiro** (melhoria A2 de 06/12/2026, contratos 0.47.0, ADR-0042): ao marcar uma dose, a proposta das seguintes (até 4 por vacina, pelo calendário ou pelo intervalo do pacote), cada uma no próximo dia aberto com vaga, e a marcação de todas de uma vez, numa transação |
| 11 | **Visões da agenda** | Dia e semana por unidade; a lista do dia para o aplicador |
| 12 | **Dashboard** | "Agendamentos de hoje" e "Próximos agendamentos" com dados reais. **Ocupação da grade** (melhoria A5 de 06/12/2026, contratos 0.46.0, ADR-0041): "Ocupação da grade · próximos 7 dias" (vagas usadas ÷ oferecidas e a taxa de confirmação), também no REL-05 |
| 13 | **Alertas** | Dose agendada sem estoque para reservar; reserva perdida por bloqueio ou recolhimento |

**M07b, atendimento em domicílio (AG7):**

| # | Item | Como |
|---|---|---|
| 14 | **Agenda de visitas** | Por unidade, em turnos (por exemplo, manhã e tarde), sem limite fixo de área nem de visitas por turno: a recepção decide caso a caso (AG9). O sistema só impede duas visitas no mesmo horário para o mesmo aplicador |
| 15 | **Visita** | Endereço da pessoa (do cadastro ou informado), doses, taxa de domicílio (AG8) e o aplicador designado |
| 16 | **Saída e volta** | Lista de saída: doses, lotes reservados e leitura da caixa térmica. Na volta: outra leitura, e as doses não aplicadas voltam ao disponível |
| 17 | **Aplicação na casa** | Pelo M08, no celular ou tablet do aplicador (AG10) |

### 2.3 Fora do escopo (desta etapa)

- **O paciente marcar sozinho** (site, aplicativo ou chatbot): M11 modo C, depois desta etapa.
- **Mensagens do CRM e ofertas pelo WhatsApp:** M11 modo B, sobre o canal feito aqui.
- **Agenda por profissional e escala de trabalho** (AG1). No domicílio, o aplicador é só designado à visita.
- **Vacinação em empresas** (AG7).
- **Roteirização automática** das visitas.
- **Agendar em outra unidade** que não a da venda: depende da transferência entre unidades (M10). O M08 só aplica na unidade da venda.
- **Fila de espera e encaixe automático.**
- **Multa por falta** (AG5).

### 2.4 Quem faz o quê (AG6)

| Permissão | Alcance | Papéis padrão |
|---|---|---|
| `appointments.read` (existe) | Unidade | Recepção, Aplicador e Gerente |
| `appointments.manage`: agendar, remarcar, cancelar, registrar chegada, falta e contato; designar o aplicador da visita | Unidade | Recepção e Gerente |
| `appointments.settings`: grade, exceções, turnos e área de domicílio da unidade | Unidade | Gerente |

- **Gerente:** pela regra dos papéis padrão, ele só recebe os códigos `.read`. As duas permissões novas chegam a ele por `ROLE_RULE_ROLLOUTS`, como no CRM.
- **Aplicador:** vê a lista do dia da unidade. O endereço da visita aparece só para o aplicador designado, para a recepção e para o gerente.
- **Administrador da rede:** tem todas.

### 2.5 Regras de negócio

1. **Quem.**
   - Só paciente ativo.
   - Para menor, o contato é o do responsável (M02).
2. **Quando.**
   - Dia e hora no fuso da unidade, nunca no passado.
   - Dentro da grade e com vaga.
   - **Encaixe** acima das vagas só com motivo, auditado.
3. **Dose vendida.**
   - Só se agenda na unidade da venda (regra do M08 até o M10).
   - Uma dose fica em no máximo um agendamento ativo, com garantia por índice único no banco.
4. **Intervalo mínimo.** Se a data ficar antes do `dueFrom` da situação vacinal, a agenda **avisa sem bloquear**. Quem decide é o profissional na triagem (M08).
5. **Estados do direito de dose.** A guarda passa a aceitar:
   - pendente → agendado, ao agendar;
   - agendado → reservado, na reserva;
   - reservado → agendado, quando a reserva cai por bloqueio sem outro lote;
   - agendado ou reservado → pendente, no cancelamento do horário ou na falta;
   - reservado ou agendado → aplicado (o M08 já aceita reservado).
6. **Reserva (AG3).**
   - Acontece quando faltam 7 dias ou menos: ao agendar, se a data já estiver perto, ou pelo job diário.
   - O lote precisa valer até a data agendada.
   - Sem estoque, o agendamento fica "sem reserva" e gera um alerta para a unidade. A reserva é tentada de novo a cada entrada de estoque e no job diário.
   - A dose **a vender** também é reservada, para a vaga não ficar sem vacina; a reserva cai se o agendamento for cancelado.
7. **Bloqueio e recolhimento.** O bloqueio prevalece:
   - a reserva do lote é liberada na mesma transação;
   - a agenda tenta outro lote pelo FEFO;
   - se não houver, o direito volta a agendado e entra no alerta.
8. **Cancelamento da venda (M05).** Hoje ele só cancela direitos pendentes. Passa a cancelar também os agendados e os reservados: tira a dose do agendamento e libera a reserva, na mesma transação. O M05 já previa isso para a Etapa 5.
9. **Troca de beneficiário.** Continua só para dose pendente: para trocar uma dose agendada, cancela-se o horário antes.
10. **Falta (AG5).** No fim do dia, o job marca como falta o que não teve chegada; a recepção também pode marcar. A reserva é liberada e o direito volta a pendente.
11. **Comunicação.**
    - Confirmação e remarcação são comunicações do serviço: não pedem consentimento e respeitam a oposição (M02).
    - O lembrete de dose ainda não agendada é do CRM, com `vaccination_reminders`.
12. **Mensagens pelo WhatsApp (AG4).**
    - **Modelos fixos** de "utilidade", aprovados pela Meta, sem texto livre: confirmação na véspera, aviso de remarcação e aviso de cancelamento.
    - **Conteúdo:** só o primeiro nome, a unidade, a data e a hora. Sem CPF, sem o nome da vacina e sem dado de saúde.
    - **Quando:** das 8h às 20h, no fuso da unidade.
    - **Respostas:** chegam por um webhook com a assinatura conferida. "Confirmar" confirma; "Preciso remarcar" põe o agendamento na lista da recepção; "SAIR" registra a oposição às mensagens do serviço.
    - **Fila:** só inclusão, com as situações na fila, enviada, entregue, lida e com falha, e novas tentativas com limite. A falha vai para a lista da recepção.
    - **Emissor:** simulado em desenvolvimento e nos testes, desligado em produção até a contratação. Nenhuma credencial no repositório.
13. **LGPD.**
    - Nome e CPF nunca em URL.
    - O aplicador vê só a lista do dia da sua unidade e o endereço das suas visitas.
    - Os registros de contato não guardam texto livre, como no CRM.
    - O provedor do WhatsApp é operador de dados e precisa de contrato com a rede (seção 2.7).
14. **Domicílio (M07b, AG7).**
    - **A visita é da unidade:** o estoque, a reserva e a aplicação ficam na unidade que atende, e a dose não sai do razão ao viajar.
    - **Caixa térmica:** a lista de saída exige uma leitura da caixa, e a volta outra. Fora da faixa, o lote é bloqueado por excursão (M04) e o RT decide.
    - **Doses não aplicadas** voltam ao disponível na volta, com a reserva liberada.
    - **Aplicação na casa:** pelo M08, com a triagem. O registro guarda o local "domicílio".

### 2.6 Integrações

| Módulo | O que muda |
|---|---|
| M05 Vendas | Venda na chegada a partir do agendamento; taxa de domicílio como serviço; cancelamento de dose agendada ou reservada (regra 8) |
| M08 Aplicações | Fila com os agendados que chegaram; consumo da reserva; local "domicílio" |
| M03/M04 Estoque | Reserva e liberação no razão; FEFO como função pura (F14); bloqueio contra reserva; caixa térmica |
| M09 Pacotes | As doses do pacote viram agendamentos; a previsão sugere a data |
| M11 CRM | A lista "Doses compradas" deixa de mostrar dose já agendada; os modos B e C usam o canal do WhatsApp feito aqui |
| M02 Pacientes | "Pode contatar?", a oposição às mensagens do serviço, o responsável do menor e o endereço |
| Dashboard | Os dois blocos de agendamentos passam a ter dados |

### 2.7 Base legal e regulatória (a validar)

- **Vacinação fora da unidade:** a RDC 197/2017 da Anvisa trata dos serviços de vacinação e da vacinação extramuros. O **RT** confere as exigências: equipe, kit de emergência, transporte em cadeia de frio e registro. Confere também se a vigilância sanitária local pede autorização para o domicílio.
- **WhatsApp:**
  - a Meta exige a verificação da empresa e a aprovação dos modelos de mensagem;
  - o provedor é operador de dados (LGPD, arts. 37 a 39) e precisa de contrato;
  - se o provedor tratar os dados fora do Brasil, valem as garantias do art. 33.
- **Mensagens do serviço sem consentimento:** a base é a execução do contrato (art. 7º, V), com direito de oposição. O jurídico confirma junto com os termos do M11.

## 3. Fase B — Arquitetura do M07a (23/11/2026)

> **Feita em 23/11/2026**, com o código da parte M07a (contratos **0.13.0**, migração `20261123100000_m07a_agendamentos`, ADR-0018 e ADR-0019). O M07b (domicílio) fica para depois de AG8 a AG10.

### 3.1 Modelo de dados

Dez tabelas novas, todas com `tenant_id`, RLS e FORCE, sem acesso do `sl_readonly` (a grade é a exceção: ele lê as três tabelas da grade, que não têm dado de pessoa).

| Tabela | O que guarda | Escrita pelo `sl_app` |
|---|---|---|
| `unit_schedule_settings` | Uma por unidade: intervalo (5 a 60 min), vagas por horário (1 a 50), antecedência mínima (min) e máxima (dias), `version` | INSERT e UPDATE só das colunas da grade |
| `unit_opening_hours` | Períodos por dia da semana (1 = segunda … 7 = domingo), em minutos desde a meia-noite, no fuso da unidade | INSERT e DELETE: a grade é trocada inteira |
| `unit_schedule_exceptions` | Uma por data: fechado ou horário especial, com o motivo (sem dado de pessoa) | INSERT e DELETE (auditados) |
| `appointments` | Unidade, pessoa, local (`unit`; `home` no M07b), início, situação, origem (`reception`; `chatbot` no M11), motivo do encaixe, remarcado de, as marcas (confirmação, pedido de remarcação, chegada, atendimento, falta, cancelamento) e `version` | INSERT e UPDATE só das colunas das marcas |
| `appointment_items` | A dose: a vacina e o direito (`NULL` = a vender na chegada), situação (`open`, `applied`, `released`), o motivo da liberação e a aplicação | INSERT e UPDATE só do direito, da situação e da aplicação |
| `appointment_reservations` | A reserva no estoque: o item, a unidade, o lote, o movimento `reserve` e, no fim, o `release` ou o `consume`, com o motivo | INSERT e UPDATE só das colunas do fim |
| `appointment_contacts` | O contato da recepção: quem atendeu, canal e resultado, sem texto livre | Só INSERT |
| `outbound_messages` | A mensagem do serviço: o modelo, quem recebe, a janela (`not_before` e `expires_at`). Sem o texto | Só INSERT |
| `outbound_message_events` | Os eventos da mensagem: tentativa, enviada (com o id do provedor e o HMAC do número), nova tentativa, falha, entregue, lida, não enviada e resposta (só o código) | Só INSERT |
| `service_message_opt_outs` | A oposição às mensagens do serviço pelo WhatsApp: pelo "SAIR" ou pela recepção | Só INSERT (o encerramento vem com o M11) |

**Guardas no banco** (escopadas ao `sl_app`; linha de outro tenant: o RLS recusa sem a guarda se adiantar):
- `appointments_guard`: nasce "agendado", pela pessoa da sessão; a remarcação parte de um horário "remarcado" da mesma pessoa e unidade; a identidade não muda; `version` sobe de um em um; cada marca é gravada uma vez; só as transições da seção 3.2; o horário termina sem dose em aberto; "atendido" sem chegada só com dose aplicada (dose aplicada em outra visita).
- `appointment_items_guard`: a dose nasce em aberto num agendamento ativo; o direito é da mesma pessoa, vacina e unidade, ainda a aplicar; recebe a venda (direito, uma vez), a aplicação (do mesmo direito, já aplicado) ou a liberação (sem reserva aberta).
- `appointment_reservations_guard`: o movimento é uma reserva de uma dose do mesmo lote e unidade; a dose está em aberto num horário ativo; o lote é da vacina e **vale na data agendada** (no fuso da unidade); fecha uma vez, com o `release` ou o `consume` do mesmo lote.
- `appointment_insert_only_guard`: só inclusão no contato (pela pessoa da sessão), nas mensagens, nos eventos e na oposição.

**Índices que garantem regras:**
- `appointment_items_open_entitlement_key`: uma dose em no máximo um agendamento ativo (regra 3);
- `appointment_reservations_active_item_key`: uma reserva aberta por dose;
- `outbound_messages_appointment_template_key`: uma mensagem de cada modelo por agendamento;
- `outbound_message_events_provider_key` e `outbound_message_events_once_key`: um envio e uma resposta por id do provedor (o WhatsApp reenvia o webhook), e cada marca da mensagem uma vez.

### 3.2 Situações do agendamento e do direito de dose

| Agendamento | Para | Quem |
|---|---|---|
| agendado | confirmado, chegou, faltou, cancelado, remarcado, atendido | Recepção ou Gerente; o WhatsApp ("Confirmar"); o job (falta) |
| confirmado | chegou, faltou, cancelado, remarcado, atendido | idem |
| chegou | atendido | a aplicação da última dose (M08) ou o job, no fim do dia |

O direito de dose (`dose_entitlements_guard`, regra 5) passa a aceitar, sempre coerente com a dose em aberto e a reserva:

| De | Para | Condição no banco |
|---|---|---|
| pendente | agendado | dose em aberto, sem reserva |
| pendente | reservado | dose em aberto, com reserva (agendar perto da data, venda na chegada) |
| agendado | reservado | reserva aberta |
| reservado | agendado | sem reserva aberta (bloqueio sem outro lote, validade corrigida) |
| agendado ou reservado | pendente | sem dose em aberto (cancelamento, remarcação, falta, sobra do dia) |
| pendente, agendado ou reservado | aplicado | aplicação valendo e sem reserva aberta (consumida pela aplicação) |
| pendente | cancelado | sem dose em aberto: a venda tira a dose do agendamento antes (regra 8) |

A aplicação (`vaccine_applications_guard`) passa a aceitar também o direito agendado.

### 3.3 Reserva no razão (AG3)

**Decisão: sem coluna nova no razão.** A ADR-0010 previu `reserve` e `release` sem migração do razão, e isso se mantém. A referência vai ao contrário: `appointment_reservations` aponta o movimento `reserve` e, no fim, o `release` ou o `consume`, com chave única em cada um. Assim:
- o razão continua com a mesma função única de lançamento (`stock_post`) e o mesmo formato;
- a história de uma dose que troca de lote (bloqueio, recolhimento) fica inteira, uma reserva por lote;
- a conferência `appointment_reservation_divergences()` (SECURITY INVOKER) compara o `reserved` de cada saldo com as reservas abertas. O job a roda a cada passada, e os testes a conferem depois de cada fluxo. Um `reserve` lançado sem reserva aparece ali.

**FEFO como função pura (F14 da Etapa 3):** `fefoPick(lots, validOn, exclude)` em `@sl/contracts` escolhe, entre os lotes com dose livre que **valem na data** (vencem nela ou depois), o que vence primeiro; empate pelo número e pelo id. A agenda usa a data do horário; a aplicação continua com a de hoje.

**Quando reserva:**
- ao agendar, se faltam 7 dias ou menos;
- na chegada, para a dose que ainda estiver sem;
- no job, de hora em hora, para os horários de hoje a 7 dias;
- depois de cada entrada de estoque (recebimento), fora da transação do recebimento (uma falha ali não desfaz a entrada).

**Travas:** só a `stock_post` trava o lote e o saldo (o `sl_app` só lê o saldo). Uma recusa dela abortaria a transação inteira, então a reserva lança num *savepoint* e, recusada (outra transação levou a dose), tenta o lote seguinte. Quem reserva em mais de um lote segue a ordem FEFO, que nem sempre é a dos ids; o risco de impasse é aceito (só quando o primeiro lote acaba no meio) e o banco o desfaz.

**Bloqueio e recolhimento (regra 7), o bloqueio prevalece:**
- **bloqueio manual ou de qualidade:** libera só as reservas que faltam para o bloqueio caber, das horas mais distantes primeiro (que têm mais tempo de achar outro lote);
- **recolhimento:** libera todas as reservas dos lotes atingidos e bloqueia também essas doses;
- depois do bloqueio, na mesma transação, a agenda tenta outro lote pelo FEFO, sem os bloqueados. Sem lote, o direito volta a agendado e a dose entra no alerta;
- a auditoria grava `appointment.reservations_released`, com as contagens.

**Validade corrigida:** o job libera a reserva de um lote que não vale mais na data (motivo `invalid_date`) e reserva de novo.

**Alertas:** `appointment_doses_unreserved` nos alertas do estoque (por vacina, sem dado de pessoa) e `no_stock` na lista de pendências da recepção.

### 3.4 Canal de mensagens (AG4, ADR-0019)

- **Adaptador com três modos** (`WHATSAPP_PROVIDER`), no desenho do emissor fiscal (ADR-0015):
  - `simulated`: padrão fora de produção e recusado em produção; "envia" na hora com o id `sim-<mensagem>`, sem sair nada da máquina; recusa números que terminam em 0000, para testar a falha;
  - `disabled`: padrão em produção; a fila não roda e o webhook não existe;
  - `meta`: o WhatsApp oficial (API de nuvem), só com a contratação. Exige quatro valores no ambiente do servidor (`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET` e `WHATSAPP_VERIFY_TOKEN`), nunca no repositório.
- **Modelos fixos de "utilidade"** (`WHATSAPP_TEMPLATES`): confirmação da véspera (botões "Confirmar", "Preciso remarcar" e "Não quero receber"), aviso de remarcação e aviso de cancelamento. Os quatro parâmetros são o primeiro nome da pessoa vacinada, a unidade, a data e a hora. Sem CPF, sem vacina, sem dado de saúde. A mensagem do menor vai para o responsável legal.
- **Fila só de inclusão:** a mensagem guarda o modelo, quem recebe e a janela. O texto é montado na hora do envio, e a situação é o último evento. A cada 30 segundos, por rede, sob uma trava consultiva por rede (o `sl_app` não trava as mensagens):
  1. reserva até 20 mensagens (evento `attempt`), só das 8h às 20h no fuso da unidade;
  2. confere de novo antes de enviar: o horário ainda vale para o modelo, a pessoa está ativa, tem WhatsApp e não pediu para sair. Senão, a mensagem fica "não enviada" (`cancelled`, com o motivo);
  3. envia fora da transação;
  4. grava `sent` (com o id do provedor e o HMAC do número), `retry` (1, 5, 15 e 60 min) ou `failed` (definitiva ou depois de 5 tentativas).
- **Webhook** (`/webhooks/whatsapp`), só no modo real e fora da sessão:
  - o GET responde à verificação da inscrição com o token;
  - o POST confere a assinatura `X-Hub-Signature-256` (HMAC-SHA256 do corpo cru, com o segredo do aplicativo) antes de qualquer efeito. O CSRF não se aplica: é servidor a servidor, e a assinatura o substitui;
  - o tenant vem do envio, nunca do corpo: as funções `outbound_message_by_provider_id` e `outbound_message_by_phone_hash` (SECURITY DEFINER, donas `sl_owner`) devolvem só o tenant e a mensagem. O tratamento segue numa transação do tenant;
  - "Confirmar" confirma; "Preciso remarcar" marca o pedido (lista da recepção); "SAIR" (ou o botão) registra a oposição e deixa "não enviadas" as que ainda não saíram; outra coisa vai para a lista como "respondeu outra coisa". O texto da resposta é lido só para reconhecer o "SAIR" e nunca é guardado;
  - o "SAIR" digitado sem responder a uma mensagem chega só com o número: o HMAC do número (`BlindIndex.whatsappPhone`, sem tenant) acha o último envio dos últimos 90 dias;
  - a mesma resposta (o WhatsApp reenvia) conta uma vez.
- **Simulado:** sem webhook; nos testes, as respostas entram pelo mesmo serviço (`InboundMessagesService`), com o corpo no formato da Meta.

### 3.5 Job da agenda

`AppointmentsJobService`, de hora em hora (a primeira passada 10 minutos depois de subir), por rede e no fuso de cada unidade. Cada passo é idempotente e o efeito é diário:
1. **fim do dia:** o horário de um dia anterior sem chegada vira falta, a reserva é liberada e o direito volta a pendente (AG5). O horário com chegada é fechado como atendido, e as doses não aplicadas voltam a pendentes;
2. **reservas:** troca a reserva de lote que não vale mais na data e reserva as doses de hoje a 7 dias;
3. **confirmação da véspera:** o horário de amanhã ainda "agendado" ganha a mensagem na fila;
4. **conferência:** `appointment_reservation_divergences()` (o log avisa se não for zero).

### 3.6 Rotas

| Rota | Permissão | Observação |
|---|---|---|
| `GET /appointment-schedules/:unitId` | `appointments.read` | `configured: false` sem grade |
| `PUT /appointment-schedules/:unitId` | `appointments.settings` | A grade inteira; `version` 0 cria |
| `GET /appointment-schedules/:unitId/exceptions?from&to` | `appointments.read` | Até 366 dias |
| `POST /appointment-schedules/:unitId/exceptions` | `appointments.settings` | `Idempotency-Key`; devolve quantos horários ativos ficaram fora |
| `DELETE /appointment-schedules/:unitId/exceptions/:id` | `appointments.settings` | 204 |
| `GET /appointments/availability?unitId&date[&vaccineId]` | `appointments.read` | Horários, vagas e o estoque que vale na data |
| `GET /appointments?unitId&from&to[&status]` | `appointments.read` | Até 31 dias (dias da unidade) |
| `GET /appointments/follow-up?unitId[&reason]` | `appointments.read` | Lista de pendências, de hoje a 7 dias |
| `GET /appointments/next-doses?unitId&patientId` | `appointments.manage` | Próxima dose de cada esquema da pessoa, para sugerir a data ao agendar: sem o histórico do cartão, com leitura auditada (`appointment.next_doses_viewed`). Contratos 0.13.2, de 27/11/2026, T-0031 |
| `GET /appointments/:id` | `appointments.read` | Com as mensagens e os contatos |
| `POST /appointments` | `appointments.manage` | `Idempotency-Key`; avisos que não bloqueiam |
| `POST /appointments/:id/reschedule` | `appointments.manage` | 201, o novo horário |
| `POST /appointments/:id/cancel`, `/check-in`, `/no-show` | `appointments.manage` | `version`; a chegada só no dia; a falta só depois do horário |
| `POST /appointments/:id/contacts` | `appointments.manage` | Sem texto livre |
| `GET` e `POST /webhooks/whatsapp` | pública | Só no modo real, com a assinatura conferida |

**Problemas novos:** `appointment.schedule_not_configured`, `appointment.slot_unavailable`, `appointment.slot_full`, `appointment.entitlement_unavailable`, `appointment.patient_unavailable` e `appointment.invalid_transition`.

**O horário vale** (regra 2) quando está na grade e na exceção da data, no início exato de um horário, no futuro, depois da antecedência mínima e antes da máxima. As vagas são contadas sob uma trava consultiva do horário; sem vaga, só com o motivo do encaixe (lista fechada: dose com prazo, viagem, família no mesmo horário, outro motivo).

**Avisos** (regra 4, não bloqueiam): `before_due_date`, quando a data fica antes do `dueFrom` da situação vacinal da linha da vacina (`vaccinationStatus`, ADR-0014), e `overbooked`.

### 3.7 Permissões e papéis (AG6)

- `appointments.manage` e `appointments.settings`, de unidade e não sensíveis (a Recepção, de MFA opcional, agenda).
- **Gerente:** a regra do papel passa a selecionar o módulo `appointments` inteiro. Os dois códigos são **novos**, então chegam ao Gerente das redes existentes pela própria regra, na execução do seed que os introduz (`grantIntroducedCodes`); o `appointments.read` ele já tinha.
  - **Desvio do esboço:** o esboço dizia "por `ROLE_RULE_ROLLOUTS`, como no CRM". Esta lista serve a códigos que **já existiam** (no CRM, a Recepção passou a receber o `crm.read` antigo), e mesmo com entrada é a regra do papel que decide o que ele recebe. Uma entrada aqui não mudaria nada; a regra do papel é o que faz o Gerente receber. O teste `test/access/m07a-rollout.test.ts` prova a chegada nas redes existentes.
- **Recepção:** o módulo menos `appointments.settings`.
- **Aplicador:** só `appointments.read` (antes selecionava o módulo inteiro).
- **Administrador da rede:** todas.

### 3.8 Integrações

| Módulo | O que muda |
|---|---|
| M05 Vendas | **Venda na chegada:** ao confirmar a venda (`confirmNow`, inclusive na aprovação do desconto), cada direito novo da pessoa e da vacina entra na dose "a vender" do agendamento em que ela chegou hoje na unidade, com a reserva da vaga. **Cancelamento** (regra 8): o total, o sem dinheiro, o parcial, a troca e o pedido aprovado tiram a dose agendada ou reservada do agendamento antes de cancelar (as pendentes saem primeiro); o horário que fica sem dose é cancelado ("venda das doses cancelada") |
| M08 Aplicações | Aceita o direito agendado. O lote reservado vem primeiro nas opções (`reserved: true`) e conta a dose reservada; aplicar nele consome a reserva (`consume` com `reserved_delta = -1`); aplicar em outro lote, com motivo, libera a reserva antes. A dose do agendamento vira aplicada, e o horário sem dose em aberto, atendido |
| M03/M04 Estoque | Reserva e liberação no razão; bloqueio e recolhimento (3.3); a entrada de estoque tenta as reservas; o alerta `appointment_doses_unreserved` |
| M11 CRM | A lista "Doses compradas" só mostra a dose pendente (a agendada já tem horário). Nas oportunidades, qualquer dose a aplicar da linha continua tirando a linha |
| M02 Pacientes | O cadastro com horário ativo não é marcado como duplicado (cancele o horário antes). A mensagem de pessoa inativa não sai |
| Dashboard | "Agendamentos de hoje" e "Próximos agendamentos" vêm de `GET /appointments` (telas da T-0028) |

### 3.9 Auditoria (allowlist de mascaramento)

Sem nome, sem as vacinas e sem contato; só datas, contagens e códigos:

| Ação | Campos |
|---|---|
| `appointment.schedule_updated` | intervalo, vagas, antecedências e a quantidade de períodos |
| `appointment.schedule_exception_created` / `_removed` | data, tipo e os horários afetados |
| `appointment.created` | data, hora, doses, a vender, encaixe, reservadas, avisos de intervalo |
| `appointment.rescheduled` | de qual, data, hora, encaixe |
| `appointment.cancelled` | motivo e doses liberadas |
| `appointment.checked_in` | doses sem reserva |
| `appointment.no_show` | doses liberadas e se foi o job |
| `appointment.confirmed` | por onde |
| `appointment.contact_registered` | canal e resultado |
| `appointment.reply_received` | a resposta e o modelo |
| `appointment.reservations_released` | liberadas, reservadas de novo e sem estoque |
| `appointment.service_messages_opted_out` | origem e canal |

### 3.10 Testes obrigatórios

| Teste | O que prova |
|---|---|
| `packages/contracts/src/m07a.test.ts` | Fuso (dia e hora da unidade ↔ instante), dia da semana, horários da grade e da exceção, períodos inválidos, pedido de agendamento, período de 31 dias, FEFO na data, janela de 7 dias, janela das 8h às 20h e os modelos sem dado de saúde |
| `apps/api/src/modules/appointments/appointment-rules.test.ts` | Situação da mensagem pelos eventos, resposta pelo WhatsApp, quem atende (o menor pelo responsável legal), grade e antecedência, reserva e os motivos da lista de pendências (também com o canal desligado) |
| `apps/api/src/modules/messaging/messaging-provider.test.ts` | Simulado, o adaptador oficial (corpo, falhas passageiras e definitivas) e a assinatura do webhook |
| `apps/api/test/appointments/appointments.e2e.test.ts` | Grade e permissões; agendar com reserva FEFO, vaga, encaixe, fora da grade, remarcar e cancelar; chegada, venda na chegada e aplicação no lote reservado e em outro; job (reserva a 7 dias, véspera, falta, fim do dia), envio simulado, respostas, oposição, janela; venda cancelada, bloqueio, recolhimento, entrada de estoque e alerta; lista de pendências e contato; o canal desligado com o "Confirmar por telefone" |
| `apps/api/test/appointments/whatsapp-webhook.e2e.test.ts` | No modo simulado o webhook não existe; no real (servidor local no lugar da Meta), a verificação, o envio, a assinatura errada recusada, a entrega, a leitura e a resposta, uma vez só |
| `apps/api/test/access/m07a-rollout.test.ts` | Os códigos novos chegam ao Gerente, à Recepção (só agendar) e não ao Aplicador nas redes existentes |
| `apps/api/test/tenancy/rls-isolation.test.ts` | As dez tabelas: RLS e FORCE, leitura, inclusão, alteração e exclusão cruzadas |
| `apps/api/test/isolation/*` | As 16 rotas novas na matriz de isolamento, com a agenda semeada nas duas redes |

A conferência `appointment_reservation_divergences()` (e a do razão) dá zero ao fim de cada fluxo do e2e.

### 3.11 Plano de execução

| Peça | Quem | Situação |
|---|---|---|
| Fase B, ADR-0018 e ADR-0019 | Claude | Feita (23/11) |
| C-20: contratos 0.13.0, migração, API, job, canal e testes | Claude | Feita e enviada (23/11) |
| T-0028: telas do M07a (agenda do dia e da semana, novo agendamento, chegada, pendências, grade) | Codex | Aprovada em 24/11/2026 (`.ai/reports/T-0028-review.md`) |
| Mock e API fictícia dos E2E das telas | Codex (mock) e Claude (API fictícia, na revisão da T-0028) | Feitos em 24/11/2026 (`d2df2fc`) |
| Contratação do WhatsApp oficial (custo, verificação na Meta, modelos, contrato de operador) | Proprietário | Pendente |
| M07b (domicílio) | Claude e Codex (T-0029) | Depois da conferência do RT (AG8 a AG10 respondidas em 24/11) |

### 3.12 Riscos e pendências da Fase B

- **Reativar as mensagens** de quem pediu para sair: sem rota na v1 (a tabela já tem as colunas do encerramento). Entra com o M11, na tela de preferências do canal.
- **Perda de uma dose reservada** (frasco quebrado): a perda só sai do livre; para registrar a perda da dose reservada, cancele ou remarque o horário antes. A regra "perda prevalece" fica para a revisão da etapa.
- **Inativação** (óbito, sem ser duplicado) com horário ativo: o horário fica até a falta do job e nenhuma mensagem sai (a pessoa não está ativa). Cancelar junto fica para a revisão.
- **Impasse** entre reservas em mais de um lote e o recolhimento de outro lote: aceito, o banco desfaz e quem perde tenta de novo.
- **Um número de WhatsApp para a instalação:** os quatro valores do modo real são do servidor, não por rede. Uma rede com número próprio pede a configuração por rede (cifrada), depois da contratação.

## 4. Decisões do proprietário

| # | Pergunta | Recomendação | Resposta (AG1 a AG7 em 23/11/2026; AG8 a AG10 em 24/11/2026) |
|---|---|---|---|
| AG1 | Como é a grade? | Por unidade, com vagas por horário, sem agenda nominal por profissional | ✅ Como recomendado |
| AG2 | Pode agendar sem ter vendido? | Sim: a vacina é vendida na chegada (sem isso, o chatbot não consegue marcar) | ✅ Como recomendado |
| AG3 | Quando reservar a dose no estoque? | Quando faltarem 7 dias ou menos, ao agendar ou pelo job diário | ✅ Como recomendado |
| AG4 | Como confirmar o agendamento? | Lista para a recepção confirmar | **Envio automático.** Canal: **WhatsApp oficial** (recomendado na segunda pergunta). O emissor fica simulado até a contratação, que volta ao proprietário com o custo |
| AG5 | O que acontece na falta? | O direito volta a pendente e a falta fica registrada, sem multa nem bloqueio | ✅ Como recomendado |
| AG6 | Quem agenda? | Recepção e Gerente agendam; o Aplicador vê a lista do dia; o Gerente cuida da grade | ✅ Como recomendado |
| AG7 | Domicílio e empresas entram agora? | Não: só a unidade | **Domicílio entra**; empresas ficam para depois |
| AG8 | Domicílio: taxa e pagamento | **Taxa como serviço da tabela de preços** (o valor é da rede ou da unidade e pode ser zero). **A venda é paga antes da visita** (PIX ou cartão), porque não há caixa fora da unidade | ✅ Como recomendado |
| AG9 | Domicílio: área e capacidade | **Cada unidade lista os bairros ou cidades que atende e quantas visitas cabem por turno**, sem roteirização | **Sem limite fixo:** a recepção decide caso a caso, sem lista de área nem limite de visitas por turno |
| AG10 | Domicílio: registro da aplicação | **No celular ou tablet do aplicador, na hora, com internet.** Sem conexão, o registro é feito na volta, com a hora real e o motivo. A Fase B confere se o M08 aceita a hora informada | ✅ Como recomendado |

## 4a. M07c — agenda automática, encaixe e fila (ADR-0044, 08/12/2026)

O pedido do proprietário de 08/12/2026 revê a AG1 e o encaixe "acima das vagas":
- **Sem cadastro:** a unidade sem grade própria usa o horário padrão da rede (`NETWORK_DEFAULT_SCHEDULE`). A grade
  própria vira exceção da engrenagem, com "Voltar ao padrão da rede" (`POST /appointment-schedules/:unitId/reset`).
- **Domingo e feriados** fecham sempre (`agendaDayOf`, `holidaysOf`): regras em código com a lei de origem, sem rede.
- **Tipo de atendimento** (`kind`): agendamento, encaixe (no horário livre ou extraordinário, com
  `appointments.fit_in_extra` e motivo) e demanda espontânea. Ninguém passa da vaga do horário.
- **Fila:** situações `in_service` e `left`, `appointments.attend`, ordem pelo horário ou pela chegada (o que vier
  depois), espera e previsão como estimativas.
- **Rotas:** `GET /appointments/agenda`, `/queue`, `/next-available`; `POST /appointments/fit-in`,
  `/:id/start`, `/:id/complete`, `/:id/leave`.
- **Banco:** migração `20261208100000_m07c_agenda_automatica` (colunas, situações, guardas revistas). Nada é apagado.

## 5. Ordem sugerida

1. ~~Decisões AG1 a AG7~~, respondidas em 23/11/2026.
2. ~~Fase B completa, ADR-0018, ADR-0019 e contratos~~, feitos em 23/11/2026 (seção 3; contratos 0.13.0).
3. **M07a** (Claude): ~~grade, agendamento, reserva, job, integrações com M05, M08 e estoque, canal de mensagens com o emissor simulado, e testes~~, feitos em 23/11/2026. Telas na T-0028 (Codex): agenda do dia e da semana, novo agendamento, chegada, lista de pendências e grade da unidade (aprovadas em 24/11/2026).
4. ~~Decisões AG8 a AG10~~, respondidas em 24/11/2026. Falta a conferência do RT (seção 2.7).
5. **M07b** (Claude e Codex, T-0029): visitas em domicílio.
6. Contratação do WhatsApp oficial, com a aprovação do proprietário: custo, verificação da empresa na Meta, modelos aprovados e contrato de operador.
7. Homologação da Etapa 5 completa (M07 e M08).
