# ADR-0044 — Agenda automática, encaixe e fila de atendimento (M07c)

- **Situação:** aceita (08/12/2026), fase 1 em implementação.
- **Pedido do proprietário (08/12/2026):** reformular o módulo de agendamento por inteiro: "A agenda deverá funcionar
  desde o primeiro acesso, sem configurações manuais desnecessárias", com calendário no estilo do Google Agenda,
  encaixe, fila de atendimento e feriados automáticos. "Não publique alterações em produção sem autorização."
- **Revê:** a AG1 do M07 ("grade por unidade", que precisava ser cadastrada antes de agendar) e o encaixe por
  "acima das vagas" do mesmo horário (regra 2 do M07). O resto do M07a continua: reserva de estoque a 7 dias, direitos
  de dose, pacotes, mensagens do serviço e job da agenda.

## Contexto

A agenda calcula os horários na hora (nada de horário vazio gravado), mas só depois que alguém cadastra a grade da
unidade. Sem grade, a tela mostra "A unidade ainda não tem grade de agendamento" e a API recusa o agendamento
(`appointment.schedule_not_configured`). A fila da sala de vacina (M08) lista doses em aberto, não pessoas: não há
"aguardando", "em atendimento" nem tempo de espera.

## Decisão

### 1. Horário padrão da rede, sem cadastro

- Toda unidade sem horário próprio usa o **padrão da rede** (`NETWORK_DEFAULT_SCHEDULE`, em `@sl/contracts`):
  - segunda a sexta, das 08h às 18h, sem fechar para o almoço: 20 horários (08h00 a 17h30);
  - sábado, das 08h às 12h: 8 horários (08h00 a 11h30);
  - horário de 30 minutos e 1 atendimento por vez;
  - sem antecedência mínima (só não se agenda no passado) e até 365 dias à frente (as doses seguintes do esquema,
    ADR-0042).
- O fuso é o da unidade (`units.timezone`; as unidades de Maceió usam `America/Maceio`).
- A **grade própria** da unidade (`unit_schedule_settings`) passa a ser uma configuração de exceção, na engrenagem
  (`appointments.settings`), com "Voltar ao padrão da rede" (`POST /appointment-schedules/:unitId/reset`, com a
  versão da grade). As grades já gravadas continuam valendo até alguém voltar ao padrão: nada é apagado sem decisão.
- `appointment.schedule_not_configured` e o motivo `not_configured` deixam de existir no fluxo (ficam no enum por
  compatibilidade).

### 2. Domingo e feriado sempre fechados

- Domingo fecha em qualquer grade, também na grade própria e no horário especial.
- **Feriados** saem de regras em código (`holidaysOf(ano, lugar)` em `@sl/contracts`), com a lei de origem e a data
  da conferência:
  - **nacionais:** 01/01, Sexta-feira da Paixão, 21/04, 01/05, 07/09, 12/10, 02/11, 15/11, 20/11 e 25/12 (Leis
    662/1949, 6.802/1980, 9.093/1995 e 14.759/2023);
  - **Alagoas:** 24/06 (São João, Lei 5.508/1993), 29/06 (São Pedro, Lei 5.509/1993) e 16/09 (Emancipação Política);
  - **Maceió:** Corpus Christi, 27/08 (Nossa Senhora dos Prazeres) e 08/12 (Nossa Senhora da Conceição), da Lei
    municipal 1.391/1967, confirmados nos decretos anuais de feriados (Decreto 10.234/2025 para 2026).
- A unidade recebe os feriados da sua UF e da sua cidade (nome sem acento nem caixa). Sem regra para a cidade, valem os
  nacionais e os do estado.
- **Ponto facultativo não fecha** (Carnaval, Quarta-feira de Cinzas, vésperas). Um fechamento por decreto do ano ou por
  decisão da rede entra como fechamento da data, na engrenagem.
- **Por que regras e não um serviço externo:** a BrasilAPI só traz os feriados nacionais, e não há serviço oficial com
  os estaduais e municipais. As regras vêm da lei, valem para qualquer ano (a atualização é automática), funcionam sem
  rede e ficam iguais na API e na tela. Uma cidade nova entra com uma regra nova e o teste dela.
- A API recusa agendamento, encaixe e demanda espontânea em dia fechado, pelo mesmo cálculo da tela.
- Um agendamento ativo que cai em dia fechado (feriado, domingo ou fechamento) **nunca é cancelado sozinho**: entra nas
  pendências como "Unidade fechada ou fora do horário: remarcar" (o motivo `outside_schedule`, com o rótulo novo).

### 3. Tipo de atendimento separado da situação

`appointments.kind`, que não muda depois de criado:

| Tipo | Ocupa horário? | Como nasce |
|---|---|---|
| `scheduled` (agendamento) | Sim | Pela agenda, como hoje |
| `fit_in` (encaixe) | Sim, no horário livre mais próximo de agora; ou **não**, no encaixe extraordinário | A pessoa está na unidade: nasce com a chegada registrada |
| `walk_in` (demanda espontânea) | Não | A pessoa chegou sem horário: nasce na fila |

- **Encaixe extraordinário** (sem horário livre): exige `appointments.fit_in_extra` e o motivo. Quem tem a permissão
  fica registrado como quem autorizou (`authorized_by`). Ele não cria vaga: fica na fila, fora da grade.
- O "acima das vagas" no mesmo horário deixa de ser aceito no agendamento novo (`appointment.slot_full`, com
  sugestões). Os registros antigos com motivo de encaixe ficam como estão.
- **Vagas:** só os atendimentos que ocupam horário e estão ativos contam (agendado, confirmado, chegou e em
  atendimento). Contados sob a trava consultiva do horário, como hoje: dois funcionários no mesmo horário, só a
  capacidade passa.
- **Mesma pessoa:** não pode ter dois horários ativos no mesmo instante, nem duas entradas na fila de hoje da mesma
  unidade (trava consultiva da pessoa).

### 4. Fila de atendimento

- Situações novas: `in_service` (em atendimento) e `left` (saiu antes do atendimento). O fluxo fica:
  agendado → confirmado → chegou (aguardando atendimento) → em atendimento → concluído; e também faltou, cancelado,
  remarcado e saiu.
- Permissão nova `appointments.attend` (iniciar, concluir e registrar a saída): Recepção, Aplicador, Gerente e
  Administrador. Quem inicia fica como o profissional do atendimento (`service_started_by`).
- **Concluir** sem aplicar libera as doses em aberto (o direito volta a pendente), como o fim do dia já faz. A
  aplicação da última dose (M08) continua concluindo sozinha.
- **Ordem da fila:** pelo horário marcado ou pela chegada, o que vier depois (quem chega cedo não passa na frente de
  quem marcou antes); a demanda espontânea, pela chegada. Tempo de espera e previsão são **estimativas** e aparecem
  assim. A prioridade legal (Lei 10.048/2000) e a clínica entram na fase 2, marcadas por quem atende: a automação não
  decide prioridade clínica.

### 5. Rotas novas (contratos 0.49.0)

| Rota | Permissão | O que faz |
|---|---|---|
| `GET /appointments/agenda?from&to[&unitId]` | `appointments.read` | Dias (aberto, domingo, feriado com nome e lei, exceção), vagas e atendimentos de até 42 dias; os horários só até 7 dias; sem `unitId`, todas as unidades da pessoa |
| `GET /appointments/queue?unitId` | `appointments.read` | A fila de hoje: quem vem, quem aguarda (na ordem), em atendimento e concluídos, com espera e previsão |
| `GET /appointments/next-available?unitId[&after]` | `appointments.read` | O primeiro horário livre (60 dias), outros do mesmo dia, o do dia seguinte, o das outras unidades e se abre agora |
| `POST /appointments/fit-in` | `appointments.manage` (+ `fit_in_extra` no extraordinário) | Encaixe ou demanda espontânea: nasce "chegou", na fila |
| `POST /appointments/:id/start`, `/complete`, `/leave` | `appointments.attend` | O andamento da fila |
| `POST /appointment-schedules/:unitId/reset` | `appointments.settings` | Volta ao padrão da rede |

Erros novos: `appointment.unit_closed` (422), `appointment.no_free_slot_today` (409) e `appointment.patient_conflict`
(409). O encaixe extraordinário sem a permissão é `access.forbidden`, com o motivo.

### 6. Telas

A tela da agenda é substituída (Codex): calendário como protagonista (dia, semana, mês, lista e fila), indicadores do
dia que filtram ao clicar, painel lateral retrátil, painel de ação à direita, "Próximo horário disponível", "+ Novo
agendamento" e "+ Encaixe", arrastar e soltar para remarcar (com alternativa por botão) e a engrenagem para as
exceções. A tela se atualiza a cada 20 segundos e depois de cada ação (sem recarregar a página).

## Fases

1. **Fase 1 (esta):** horário padrão, domingo e feriados, tipo de atendimento, encaixe, demanda espontânea, fila,
   indicadores do dia, próximo horário disponível, rotas novas e a tela nova.
2. **Fase 2:** profissional no atendimento (filtro e conflito entre unidades), transferência entre unidades, bloqueios
   de horário e de recurso, edição do padrão da rede, pedido de autorização do encaixe, prioridade legal, lista de
   espera.
3. **Fase 3:** integrações no painel (pacote, estoque, situação financeira, prontuário) e a central de pendências
   completa.
4. **Fase 4:** lembretes e confirmação pelo paciente. Dependem da contratação do WhatsApp oficial (decisão E3, ainda
   sem resposta): sem a integração, nada é simulado no ar.
5. **Fase 5:** relatórios da agenda e exportação.

## Consequências

- Migração: colunas novas em `appointments` (`kind`, `slotted`, `authorized_by`, `service_started_at/by`,
  `left_at/by`), as situações novas na restrição e a guarda revista. Nenhum dado é apagado; os horários antigos ficam
  `scheduled` e ocupando horário.
- Produção tem dados reais: a publicação precisa do OK do proprietário e do backup antes da migração.
- **A conferir com o proprietário:** 24/06 e 29/06 são feriados estaduais por decreto, mas uma liminar do TRT-19 já os
  afastou da iniciativa privada. Por enquanto a agenda fecha nesses dias; abrir neles entra com a fase 2.
