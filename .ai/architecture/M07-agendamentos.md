# Etapa 5 — M07 Agendamentos (Fase A, análise)

> **Situação:** análise feita em 23/11/2026, a pedido do proprietário ("Continue o módulo de agendamento"). A Etapa 5 junta o M07 e o M08. O M08 veio primeiro (decisão D1 do M08), e a agenda completa a etapa.
>
> **Decisões do proprietário em 23/11/2026** (seção 4):
> - AG1, AG2, AG3, AG5 e AG6 como recomendadas;
> - **AG4:** a confirmação vai por **envio automático pelo WhatsApp oficial**. O código usa um emissor simulado até a contratação do serviço, que volta ao proprietário com o custo;
> - **AG7:** o **atendimento em domicílio entra**; a vacinação em empresas fica para depois.
>
> **Ainda pendente:**
> - AG8 a AG10 (detalhes do domicílio), antes da parte M07b;
> - o responsável técnico (RT) confere as regras da vacinação em domicílio (seção 2.7).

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
| 9 | **Lista de pendências da recepção** | Quem não respondeu, quem pediu para remarcar, as mensagens com falha e quem não tem WhatsApp. A recepção liga e registra o resultado, como no CRM modo A |
| 10 | **Sugestão de data** | A próxima dose pela situação vacinal e, no pacote, pela previsão do M09 |
| 11 | **Visões da agenda** | Dia e semana por unidade; a lista do dia para o aplicador |
| 12 | **Dashboard** | "Agendamentos de hoje" e "Próximos agendamentos" com dados reais |
| 13 | **Alertas** | Dose agendada sem estoque para reservar; reserva perdida por bloqueio ou recolhimento |

**M07b, atendimento em domicílio (AG7):**

| # | Item | Como |
|---|---|---|
| 14 | **Agenda de visitas** | Por unidade, em turnos (por exemplo, manhã e tarde), com quantas visitas cabem por turno e a área atendida (AG9) |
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

## 3. Fase B — esboço (a fazer depois das decisões)

- **Tabelas novas** (todas com `tenant_id`, RLS e FORCE):
  - `unit_schedule_settings`: intervalo, vagas por horário, antecedência mínima e máxima, e os turnos de domicílio;
  - `unit_opening_hours`: dia da semana, início e fim;
  - `unit_schedule_exceptions`: data, fechado ou horário especial, e motivo;
  - `appointments`: unidade, paciente, local (unidade ou domicílio), início, situação, origem, remarcado de, chegada, cancelamento e `version`;
  - `appointment_items`: a dose, com o direito (ou a vacina a vender) e o lote reservado;
  - `appointment_contacts`: só inclusão, com resultados fechados, como o `crm_contacts`;
  - `outbound_messages`: só inclusão, com o modelo, o canal, a situação e o identificador do provedor. Sem o texto da mensagem;
  - M07b: o endereço da visita (cifrado, como no M02), o aplicador designado e as leituras da caixa.
- **Direito de dose:** a guarda passa a aceitar as transições da regra 5, e um índice único impede a mesma dose em dois agendamentos ativos.
- **Razão de estoque:** `reserve` e `release` apontam o item do agendamento. A Fase B decide se isso pede uma coluna de referência, já que a ADR-0010 previa os tipos sem migração do razão.
- **Canal de mensagens:** um adaptador com três modos, simulado, desligado ou real, como o emissor fiscal (ADR-0015). O webhook confere a assinatura e só existe com o modo real configurado.
- **Job diário:** reservas pela regra do AG3, faltas do dia anterior, confirmações da véspera e alertas.
- **Rotas (rascunho):**
  - `GET /appointments` (unidade e período) e `GET /appointments/availability` (unidade, data e vacina);
  - `POST /appointments` com `Idempotency-Key`;
  - `POST /appointments/:id/reschedule`, `/cancel`, `/check-in` e `/no-show`;
  - `GET /appointments/follow-up` (a lista de pendências) e `POST /appointments/:id/contacts`;
  - grade, exceções e turnos da unidade;
  - `POST /webhooks/whatsapp`, fora da sessão e com a assinatura conferida.
- **Registros:** ADR-0018 (agenda e reserva) e ADR-0019 (canal de mensagens). Contratos na versão seguinte à do M09 (que usa 0.13.0).
- **Telas:** Codex, T-0028 (M07a) e T-0029 (M07b).

## 4. Decisões do proprietário

| # | Pergunta | Recomendação | Resposta (23/11/2026) |
|---|---|---|---|
| AG1 | Como é a grade? | Por unidade, com vagas por horário, sem agenda nominal por profissional | ✅ Como recomendado |
| AG2 | Pode agendar sem ter vendido? | Sim: a vacina é vendida na chegada (sem isso, o chatbot não consegue marcar) | ✅ Como recomendado |
| AG3 | Quando reservar a dose no estoque? | Quando faltarem 7 dias ou menos, ao agendar ou pelo job diário | ✅ Como recomendado |
| AG4 | Como confirmar o agendamento? | Lista para a recepção confirmar | **Envio automático.** Canal: **WhatsApp oficial** (recomendado na segunda pergunta). O emissor fica simulado até a contratação, que volta ao proprietário com o custo |
| AG5 | O que acontece na falta? | O direito volta a pendente e a falta fica registrada, sem multa nem bloqueio | ✅ Como recomendado |
| AG6 | Quem agenda? | Recepção e Gerente agendam; o Aplicador vê a lista do dia; o Gerente cuida da grade | ✅ Como recomendado |
| AG7 | Domicílio e empresas entram agora? | Não: só a unidade | **Domicílio entra**; empresas ficam para depois |
| AG8 | Domicílio: taxa e pagamento | **Taxa como serviço da tabela de preços** (o valor é da rede ou da unidade e pode ser zero). **A venda é paga antes da visita** (PIX ou cartão), porque não há caixa fora da unidade | Pendente (antes do M07b) |
| AG9 | Domicílio: área e capacidade | **Cada unidade lista os bairros ou cidades que atende e quantas visitas cabem por turno**, sem roteirização | Pendente (antes do M07b) |
| AG10 | Domicílio: registro da aplicação | **No celular ou tablet do aplicador, na hora, com internet.** Sem conexão, o registro é feito na volta, com a hora real e o motivo. A Fase B confere se o M08 aceita a hora informada | Pendente (antes do M07b) |

## 5. Ordem sugerida

1. ~~Decisões AG1 a AG7~~, respondidas em 23/11/2026.
2. Fase B completa, ADR-0018, ADR-0019 e contratos.
3. **M07a** (Claude): grade, agendamento, reserva, job, integrações com M05, M08 e estoque, canal de mensagens com o emissor simulado, e testes. Telas na T-0028 (Codex): agenda do dia e da semana, novo agendamento, chegada, lista de pendências e grade da unidade.
4. Decisões AG8 a AG10 e a conferência do RT (seção 2.7).
5. **M07b** (Claude e Codex, T-0029): visitas em domicílio.
6. Contratação do WhatsApp oficial, com a aprovação do proprietário: custo, verificação da empresa na Meta, modelos aprovados e contrato de operador.
7. Homologação da Etapa 5 completa (M07 e M08).
