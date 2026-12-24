# ADR-0074 — Sala de vacinação por atendimento e Visão geral da gestão

- **Situação:** aceita e construída em 23/12/2026; juntada à `develop` em 24/12/2026, com o OK do proprietário. O proprietário pediu a reformulação completa da Central
  (`Prompt_Claude_Central_de_Vacinacao_Premium_CCA_Saude.txt`). Entra desligada; ligar em produção pede novo OK dele.
- **Apoia-se em:** ADR-0044 (agenda, chegada e fila do dia), ADR-0068 (Central de Vacinação), ADR-0013 (aplicação transacional), ADR-0053 e 0055 (custo e
  receita por dose), ADR-0066 e 0072 (envio ao DATASUS), ADR-0063 (PDV).
- **Não muda:** a rota `/aplicacoes`, os links salvos, a transação da aplicação, o razão do estoque, a agenda, a fila do DATASUS, as permissões de cada
  papel e a Central atual enquanto a variável nova estiver vazia.
- **Antes de tudo:** a [matriz de paridade](../../docs/central-vacinacao/sala/PARIDADE.md) e a
  [referência antes e depois](../../docs/central-vacinacao/conferencia.sql).

## 1. Liberação por unidade

`VACCINATION_ROOM_REDESIGN_UNITS` no site, com ids separados por vírgula ou `*`; vazia por padrão. Só vale na unidade que também está em
`VACCINATION_CENTER_UNITS`: a tela nova é uma camada sobre a Central, com a mesma base. Cada pessoa pode voltar, no fim da página, à Central anterior e à
tela Aplicações. Voltar não perde nada: o atendimento, a aplicação e a transferência ficam nas mesmas tabelas que as outras telas leem.

## 2. O atendimento é o da agenda

Não há fila nova. O atendimento é a linha de `appointments` (ADR-0044), que já separa a compra, o horário previsto, a chegada, o início, a conclusão e a saída,
com a hora do servidor e quem fez. Repetir a chegada é recusado pela situação e pela versão; duas pessoas ao mesmo tempo, pela trava da linha.

| Indicador | Critério | Conta |
|---|---|---|
| Na fila | Situação `arrived` (chegada confirmada, sem início) | Atendimentos |
| Em atendimento | Situação `in_service` | Atendimentos |
| A chegar | `scheduled` ou `confirmed`, com o horário no dia de hoje da unidade | Agendamentos |
| Doses aplicadas | Aplicações que valem, pela hora da aplicação, no dia da unidade (a regra do Histórico) | Doses |

1. Os quatro números não se somam, e cada um é o total da lista que abre. Com busca ou filtro, o cartão mostra também quantos resultados há naquela etapa.
2. **Ordem da fila:** a da agenda, sem outra regra. Quem tem horário entra pelo maior entre o horário e a chegada; quem não tem, pela chegada.
3. **Espera:** da chegada ao início (ou a agora), pela hora do servidor. O tempo em sala é outro número. Sem hora de chegada gravada, a tela mostra "sem registro".
4. **Compra de hoje "para aplicar na hora" sem chegada registrada:** não é atendimento, por isso não entra nos quatro números. Aparece numa faixa à parte, com
   "Registrar chegada" (o encaixe por demanda da agenda) para quem cuida da agenda, e a conferência direta para quem aplica, como hoje. Se a pessoa **já tem
   atendimento hoje** (voltou ao caixa e comprou mais uma dose), a agenda não aceita outra chegada: a linha abre o atendimento dela, que mostra a compra à parte. A
   dose é conferida ali mesmo e registrada sem o `appointmentId`, porque não faz parte daquele atendimento.
5. Quem esquece de encerrar é tratado pela rotina de fim de dia que já existe.

## 3. Assumir o atendimento

- "Iniciar atendimento" é a operação que já existe (`POST /appointments/:id/start`): trava da linha, situação e versão. Quem perde a corrida vê quem assumiu.
- **Quem inicia pela sala:** só quem também aplica (`appointments.attend` e `applications.write`). Sem isso, a recepção abriria um atendimento que ela não pode
  concluir. Ela vê a fila, registra a chegada e a saída, e continua podendo chamar e iniciar pela fila da agenda, como antes.
- **Retomar** é continuar o próprio atendimento: não grava nada.
- **Transferir** (`POST /vaccination-center/attendances/:id/transfer`): outra pessoa que atende e aplica na mesma unidade assume, com um motivo da lista. Fica
  em `appointment_service_transfers`, só de inclusão, e na auditoria. O início original não muda. O responsável de agora é o da última transferência.
- O registro da dose feito pela tela nova leva o `appointmentId`. A API confere, com a linha travada, que o atendimento está em andamento, é da mesma pessoa, na
  mesma unidade, e que o responsável é quem está na sessão. A dose que está em outro atendimento aberto da pessoa é recusada: registra-se lá. Sem o campo (telas
  anteriores), vale o comportamento de antes.
- **Ordem das travas:** venda, atendimento, custo do estoque, dose. É a de encerrar e cancelar pela agenda; na ordem inversa, registrar e encerrar no mesmo instante
  se travariam.

A migração `20261228090000_m08_transferencia_do_atendimento` é a única desta entrega: uma tabela nova, sem tocar em linha existente. Não havia onde gravar a
transferência: a guarda da agenda, com razão, não deixa mudar quem iniciou.

## 4. A gravação que não respondeu

A chave de idempotência já devolve o mesmo resultado. Falta à tela saber o que aconteceu quando a resposta se perde e a pessoa recarrega ou troca de aparelho:
`GET /vaccination-center/doses/:id/outcome` diz se a dose está em aberto ou aplicada, por quem, quando e com qual lote. A tela guarda no aparelho só ids e hora (nunca
nome, CPF ou lote), mostra "Conferir a gravação" e só deixa repetir depois da resposta. Ela nunca orienta aplicar de novo.

- **A hora da repetição** é a do primeiro envio, e não a de agora: foi antes dele que a dose foi aplicada. A tela mostra essa hora na confirmação. Passados os 15 minutos
  da regra de sempre, pede o motivo e a permissão do registro atrasado.
- **Se quem registrou foi outra pessoa**, não é sucesso: a tela diz quem, quando e com qual lote, avisa que podem ter sido duas doses e não grava nada.

## 5. Visão geral

`POST /vaccination-center/overview`, com período, unidade, vacina e profissional; por unidade, lado a lado, e o consolidado.

1. Cada métrica declara quais filtros a afetam (`VACCINATION_OVERVIEW_METRICS`), e a tela escreve isso. Números de agora não mudam com o período.
2. Cada número abre a lista que o justifica, com a mesma unidade, período e critério.
3. **Espera média:** chegada até o início, dos atendimentos iniciados no período. Os que não têm as duas horas ficam de fora, e a tela diz quantos.
4. **Faturamento associado às doses:** a soma de `sale_revenue_entries` ligada a aplicações (aplicada, estornada e ajuste), no dia do fato, na unidade que vendeu. É a
   mesma fonte do painel gerencial, já com a parte do pacote por dose; não inclui serviço nem recebimento. Exige `dashboard.management.read`. A venda aparece só na
   unidade que vendeu; a coluna "aplicadas" é da unidade que aplicou, e a tela explica a diferença.
5. Sem permissão, "sem acesso". Se uma parte falha, aquele número mostra "indisponível", nunca zero. Quem vê o número só em parte das unidades não recebe o total: ele
   passaria por total de todas.
6. **Tempo médio em sala:** só dos atendimentos encerrados no mesmo dia. A rotina da noite encerra o esquecido, e a hora dela não mede atendimento.

## 6. O que a tela não faz

Não liga nem simula o envio ao DATASUS (desligado, mostra "Envio desligado"), não cria mensagem de WhatsApp, não calcula retorno sem regra aprovada, não registra
várias doses de uma vez e não muda permissão pelo modo de visualização.

## 7. Decisões do proprietário

1. **Quem pode assumir o atendimento de outra pessoa.** Decidido em 24/12/2026: quem já atende e aplica na unidade, com motivo e auditoria, como foi construído. A
   alternativa, só a Gerência, foi descartada.
2. **Responsável técnico** do calendário, em aberto: sem ele, todo retorno calculado continua "para revisão" (já pendente do ADR-0068).
