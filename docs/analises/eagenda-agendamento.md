# O eAgenda e o nosso agendamento: o que dá para aproveitar

> **Situação:** análise de 05/12/2026, só de leitura. Nenhum módulo novo começou.
>
> **Atualização (06/12/2026):** a **A1** foi feita e está no ar desde 05/12/2026, às 22:21 (contratos 0.44.0,
> `producao` 9e8f4e5). Com o WhatsApp desligado, a lista de pendências da agenda mostra "Confirmar por telefone" nos
> horários de hoje e de amanhã ainda não confirmados. As outras melhorias continuam só como proposta.
>
> **Pedido do proprietário (05/12/2026):** "REFERENTE AO TOPICO DE AGENDAMENTO, ANALISE ESSE SISTEMA:
> https://eagenda.com.br/painel/ E VERIFIQUE O QUE PODE EXTRAIR PARA MELHORAR".
>
> **Como foi feita:**
> - **O eAgenda:** só pelas páginas públicas (início, recursos, planos, central de ajuda, notas de atualização e títulos
>   dos vídeos), sem login e sem conta. O `/painel/` leva direto ao login, então as telas internas não foram vistas. As
>   fontes estão na seção 8.
> - **O nosso agendamento:** pelos documentos e pelo código do M07, no `develop` 4d7ab61:
>   - `.ai/architecture/M07-agendamentos.md` e `M07-calendario-externo.md`;
>   - ADR-0018 e ADR-0019;
>   - `apps/api/src/modules/appointments/` e `apps/web/src/features/appointments/`;
>   - `packages/contracts/src/appointments.ts`.
> - **Direitos:** este documento traz só ideias de funcionalidade, descritas com as nossas palavras. Nenhum texto, tela
>   ou marca do eAgenda foi copiado. Os preços citados são fatos públicos da página de planos.

## 1. Resumo

- **O que é o eAgenda:** uma agenda on-line genérica, para vários ramos e também para a saúde. É vendida por assinatura
  (do gratuito a R$ 387 por mês), e as mensagens são pagas à parte, em créditos.
  - **Pontos fortes:** o lado do paciente (link público para marcar, lembretes configuráveis, lista de espera e
    pagamento antecipado) e a configuração da agenda (feriados automáticos, bloqueios em lote e limites por paciente).
  - **O que não tem:** estoque, lote, calendário de doses e pacote com saldo. O agendamento recorrente dele é só semanal.
- **Onde já estamos à frente:**
  - a reserva da dose no estoque, por lote;
  - a venda na chegada e a fila da sala de vacina;
  - a próxima dose pela situação vacinal, com os intervalos reais de cada esquema;
  - os pacotes com saldo de doses e a multiunidade com CNPJ;
  - o DataSUS;
  - a auditoria e a minimização de dados (LGPD).
- **Lacunas que valem a pena, da mais barata à mais cara:**
  1. **A confirmação parada no ar:** um achado no nosso código (seção 5);
  2. **Agendar o esquema inteiro** de uma vez;
  3. **Faltas e ocupação à vista**;
  4. **Lista de espera**;
  5. **A família no mesmo horário**;
  6. **Feriados e bloqueios em lote**;
  7. **Um segundo canal de mensagens**, o e-mail;
  8. a maior de todas: **o paciente marcar sozinho** por um link.
- **Recomendação:**
  1. Primeiro a **A1**: cerca de 1 dia e sem custo. Faz a recepção ligar para quem ainda não confirmou.
  2. Depois a **A2** e a **A5**.
  3. Em seguida, a decisão do canal de mensagens.
  4. O agendamento pelo paciente (**C1**) só com a Fase A própria e a aprovação como módulo.
- **Perguntas:** estão na seção 7.

## 2. O que o eAgenda tem

| Área | Como funciona lá (resumo com as nossas palavras) |
|---|---|
| **Paciente marca sozinho** | Página pública de agendamento, sem o paciente criar conta. Pode ter um link da conta, um por agenda ou um que junta só algumas agendas. Gera QR Code e pode ser embutida no site, com as cores da clínica. O paciente escolhe a agenda, o serviço, o dia e o horário e preenche os dados que a clínica pede. Está em todos os planos |
| **Mensagens** | "Regras de envio" configuráveis. Cada regra escolhe as agendas, quem recebe, o canal (e-mail, SMS ou WhatsApp), o momento (na hora, ou tanto tempo antes ou depois) e um filtro pela situação (por exemplo, só quem faltou) |
| **Confirmação** | O paciente confirma, remarca ou cancela por um link que vai na mensagem. O WhatsApp usa modelos aprovados pela Meta. Não deu para confirmar se há botões dentro da conversa |
| **Custo das mensagens** | Créditos pré-pagos, em todos os planos, por envio: cerca de R$ 0,02 o e-mail, R$ 0,23 o WhatsApp e R$ 0,26 o SMS (preço de revenda deles). Os e-mails básicos de confirmação vêm no plano |
| **Lista de espera** | Por agenda, nos planos pagos. O paciente entra na fila quando o horário está cheio. Se alguém cancela, a vaga passa para o próximo da fila e ele é avisado |
| **Encaixe** | Um paciente a mais num horário cheio, pela equipe |
| **Bloqueios e feriados** | Bloqueio de um horário ou em lote, em várias agendas, por faixa de horas ou dia inteiro. Feriados nacionais e estaduais bloqueados sozinhos, se a opção estiver ligada. Horários extras fora da grade, com vagas próprias (um sábado de mutirão, por exemplo) |
| **Agendas** | Uma agenda por profissional. A sala vira uma agenda "ligada" às outras que a usam. Cada agenda pode ter várias vagas por horário. Unidades com endereço e link próprios, a R$ 9,90 por mês cada |
| **Recorrência** | Semanal ou a cada N semanas, até uma data ou um número de sessões, nos planos pagos. Pacote com saldo de sessões: não achado |
| **Pagamento antecipado** | Na própria página de agendamento, por um único intermediador (Pix, cartão ou boleto). O horário só confirma depois do pagamento. Custa 2% para eles mais a taxa do intermediador, nos planos pagos. O paciente cancela e remarca sozinho até um prazo que a clínica define |
| **Painel e relatórios** | Agendados contra atendidos; a presença (comparecimentos e faltas em 30 dias, confirmados nos próximos 7); a ocupação de cada agenda; a lista por situação, com exportação; o faturamento. Relatório de origem do agendamento: não achado |
| **Google e Outlook** | Nos dois sentidos, por profissional: o agendamento vai para o calendário dele, e o compromisso de lá bloqueia o horário. Só nos planos pagos. iCloud: não achado |
| **Celular** | Web que se ajusta à tela, sem app nas lojas. As notas de atualização citam um app do paciente em preparação |
| **Formulários** | No agendamento, antes do atendimento (questionário ou termo), interno e de satisfação (nota de 0 a 10 e comentário). A página de saúde diz que não é prontuário |
| **Limites** | Antecedência mínima e máxima. Prazo para o paciente cancelar. Limite de agendamentos ou de faltas por paciente e por período, identificando por CPF, telefone, e-mail ou IP. Lista de quem pode agendar e restrição por distância |
| **Outros** | Perfis com permissões e histórico de ações, verificação em duas etapas, API e webhooks, um conector com assistentes de IA, acompanhantes e vários serviços num horário, mensagem para quem faltou, acordo de tratamento de dados (LGPD) |
| **Planos (mês)** | Gratuito (200 agendamentos, até 15 por dia); Básico R$ 45 (500); Intermediário R$ 90 (1.000); Avançado R$ 172 (2.000); Empresa R$ 387 (5.000). Os pagos têm os mesmos recursos, com 3 usuários e 1 unidade. Usuário, unidade e mensagens são pagos à parte |

## 3. O que nós já temos (M07a, no ar no ccasaude.com)

| Área | Como funciona hoje |
|---|---|
| **Grade da unidade** | Horário de funcionamento por dia da semana, com vários períodos por dia. Horários de 5 a 60 minutos, de 1 a 50 vagas por horário, antecedência mínima (até 48 h) e máxima (até 365 dias). Só o Gerente mexe |
| **Exceções** | Uma por data: "Fechado" ou "Horário especial" (um período só), com o motivo. A tela avisa quantos horários já marcados ficam fora |
| **Agendar** | Pela recepção ou pelo Gerente: a pessoa (ou o responsável, no menor), a unidade, o dia, a hora e as doses. A dose pode já estar vendida ou ser "a vender na chegada" (AG2) |
| **Encaixe** | Acima das vagas, só com um motivo de lista fechada (dose com prazo, viagem, família no mesmo horário, outro), com auditoria |
| **Situações** | Agendado → confirmado → chegou → atendido. Ou: faltou, cancelado, remarcado (ligado ao horário anterior) |
| **Reserva do estoque** | A 7 dias da data, no lote que vence primeiro e ainda vale na data. Bloqueio e recolhimento trocam o lote ou geram aviso |
| **Chegada e venda** | Na chegada, a dose "a vender" vira venda, e a dose vendida vai para a fila da sala de vacina (M08) |
| **Falta** | O job marca no fim do dia. A reserva é liberada e a dose volta a pendente, sem multa (AG5) |
| **Sugestão de data** | A próxima dose de cada esquema da pessoa. Se a data ficar antes do intervalo mínimo, a tela avisa sem bloquear |
| **Pacotes e outra unidade** | As doses do pacote e a dose avulsa paga podem ser agendadas nas unidades autorizadas do mesmo CNPJ (M09 e M10) |
| **Confirmação** | Na véspera, pelo WhatsApp oficial, com os botões "Confirmar", "Preciso remarcar" e "Não quero receber" (AG4). **O canal está pronto, mas desligado no ar**: espera a contratação. A recepção também confirma ao registrar um contato feito à mão (ligação, WhatsApp, SMS ou e-mail) |
| **Pendências da recepção** | Pediu para remarcar, não respondeu, mensagem com falha, sem WhatsApp, respondeu outra coisa, dose sem estoque, fora do horário |
| **Visões** | Lista, Semana e Mês, por unidade. Os cartões "Agendamentos de hoje" e "Próximos" no Dashboard |
| **Calendário externo** | Cada usuário gera o próprio link `.ics` para Google, iCloud ou Outlook. Só leitura, por 90 dias, sem o nome do paciente. O administrador lista e revoga os links |
| **Relatório** | REL-05 (M12): agendados, atendidos, faltas, cancelados, remarcados e a taxa de falta, por dia e por unidade |
| **Celular** | O sistema web se ajusta à tela (conferido em 375, 768 e 1440 px). Não há aplicativo |
| **Segurança e LGPD** | RLS por rede. A auditoria não guarda nome nem vacina. A mensagem leva só o primeiro nome, a unidade, a data e a hora |
| **Ainda não feito** | O M07b, a vacinação em domicílio, que espera a conferência do RT. O paciente marcar sozinho (M11 modo C) |

## 4. Comparação recurso por recurso

| Recurso | eAgenda | Saúde Livre hoje | Lacuna → melhoria |
|---|---|---|---|
| **Paciente marca sozinho** | Sim: link, QR Code e o site | Não: só a recepção marca. Estava previsto no M11 modo C, pelo chatbot | **Grande** → C1 |
| **Confirmação e lembretes** | Regras configuráveis em três canais. A confirmação é por link. Pago por mensagem | WhatsApp com botões, só na véspera, **desligado no ar**. A confirmação manual é feita pelo contato | **Grande** → A1, B1, B2, B3 |
| **Lista de espera** | Sim, com repasse automático da vaga | Não | **Média** → A3 |
| **Encaixe** | Sim | Sim, com motivo e auditoria | Nenhuma |
| **Bloqueios e feriados** | Em lote, por faixa de horas, feriados automáticos, horários extras com vagas | Uma exceção por data e por unidade: dia fechado ou horário especial | **Média** → A4, A6 |
| **Várias agendas, profissionais e salas** | Agenda por profissional, sala como agenda ligada | Grade por unidade, com vagas por horário (AG1). Multiunidade com CNPJ | Nenhuma para a vacinação (decisão AG1) |
| **Recorrência** | Semanal ou a cada N semanas | Próxima dose pelos intervalos reais do esquema e pacotes com saldo, mas **uma dose por vez** | **Média** → A2 (melhor que a recorrência semanal) |
| **Família ou acompanhantes** | Acompanhantes e vários serviços num horário | Várias doses num horário, mas **uma pessoa por agendamento**. A família só aparece como motivo de encaixe | **Média** → A8 |
| **Pagamento antecipado** | Sim, por um intermediador, a 2% mais a taxa dele | Não. A venda é na chegada. No domicílio (M07b), a venda paga antes da visita, à mão | **Pequena hoje** → C2, junto com o M07b |
| **Relatório de faltas** | Presença, ocupação e lista exportável | REL-05 com a taxa de falta. Faltam a ocupação, a taxa de confirmação, a origem e o histórico da pessoa | **Média** → A5 |
| **Google Agenda** | Nos dois sentidos, por profissional | `.ics` só leitura, sem o nome do paciente, também para o iCloud | Nenhuma relevante. A mão dupla não é recomendada → C4 |
| **Celular** | Web responsiva, sem app nas lojas | Web responsiva, conferida em três larguras | **Pequena** → A7 (instalar como app) |
| **Formulários e satisfação** | No agendamento, antes do atendimento e de satisfação | A triagem é feita pelo profissional na sala (M08). Não há pesquisa de satisfação | **Média** → B4. A triagem antes não é recomendada → C3 |
| **Limites por paciente** | Agendamentos e faltas por período, lista de acesso | Só a antecedência mínima e máxima, que valem para a recepção | Só importa com o C1 (contra abuso) |
| **API, webhooks e IA** | Sim | A API é interna, sem webhooks para terceiros | Ninguém pediu. Fica de fora |
| **Estoque, lote e doses** | Não | Reserva por lote, venda na chegada, cartão, DataSUS | **Vantagem nossa** |

## 5. Um achado no nosso código: a confirmação parada no ar

Pela leitura do código (não conferido na tela do ccasaude.com):
- o job da agenda põe a confirmação da véspera na fila **mesmo com o WhatsApp desligado** (`appointments-job.service.ts`,
  passo 3);
- com o canal desligado, a fila não roda e a mensagem fica "na fila" para sempre;
- a lista de pendências só mostra três casos (`followUpReasons`, em `appointment-rules.ts`):
  - quem **recebeu** a mensagem e não respondeu;
  - quem teve falha no envio;
  - quem não tem WhatsApp.

  A mensagem parada não entra em nenhum deles. Nem quem não tem WhatsApp aparece, porque essa conferência só acontece
  na hora do envio.

**Efeito:** hoje, no ar, ninguém é lembrado de confirmar os horários de amanhã. A mensagem não sai, e a recepção não vê
a lista para ligar. A correção é a melhoria **A1** da seção 6, a mais barata e a primeira recomendada.

## 6. Melhorias, em ordem de prioridade

**Esforço** (Claude e Codex juntos, com testes e revisão):
- **P:** até 2 dias;
- **M:** de 3 a 5 dias;
- **G:** de 2 a 3 semanas.

**Valor** é medido para a rede de vacinação: menos falta, mais dose aplicada e menos trabalho na recepção.

Nenhuma melhoria começa sem o OK do proprietário. As do grupo C são módulos novos ou mudam decisões já tomadas.

### Grupo A: sem serviço pago, dentro do M07

| # | Melhoria | Valor | Esforço | Riscos e dependências |
|---|---|---|---|---|
| **A1** | **Confirmar por telefone enquanto o WhatsApp não chega.** Com o canal desligado, a lista de pendências passa a mostrar os horários de amanhã ainda não confirmados, como "Confirmar por telefone". A recepção liga e registra "confirmado", o que já existe | **Alto.** Corrige o achado da seção 5, e o horário confirmado tem menos falta | P | Sem serviço pago e sem dado novo. Muda só a regra da lista, com um motivo novo |
| **A2** | **Agendar o esquema inteiro de uma vez.** Ao marcar a 1ª dose de um esquema ou de um pacote, o sistema propõe as datas das seguintes pelos intervalos que a situação vacinal já calcula. Cada data cai no próximo dia aberto da grade, e todas são marcadas juntas | **Alto.** As 2ª e 3ª doses (HPV, hepatite B, meningo B, pacotes) são as que mais se perdem | M | O RT confere os intervalos. A reserva continua a 7 dias de cada data, então marcar cedo não prende estoque. A dose a vender é vendida na chegada de cada data (AG2) |
| **A5** | **Faltas e ocupação à vista.** Ao agendar, a tela mostra "faltou N vezes nos últimos 12 meses". No dia seguinte à falta, a pessoa entra nas pendências como "Faltou ontem: remarcar". O Dashboard e o REL-05 ganham a ocupação da grade (vagas usadas sobre vagas oferecidas), a taxa de confirmação e a origem do agendamento | **Médio.** A falta vira um contato em vez de uma dose esquecida | P a M | Sem bloqueio nem multa (AG5). A contagem não vai para mensagem nem para o calendário |
| **A3** | **Lista de espera.** (a) **Por vacina em falta:** "avisar quando chegar", por vacina e unidade. A entrada no estoque já tenta as reservas e passa também a pôr quem espera na lista da recepção. (b) **Por dia lotado:** quem quer vaga num dia cheio entra na fila e é chamado se alguém cancelar | **Alto** na falta de vacina e nas campanhas. A fila (a) também mostra a demanda para a sugestão de compra (M14) | M | Sem canal, não há envio automático: a recepção liga. A lista guarda só a pessoa, a vacina e a unidade |
| **A8** | **A família no mesmo horário.** Agendar várias pessoas (a mãe e os filhos, por exemplo) num passo só, em horários seguidos ou no mesmo horário, cada uma com as suas doses | **Médio-alto.** É comum na vacinação infantil e combina com as mães como responsáveis (ADR-0040) | M | Cada pessoa continua com o próprio agendamento e ocupa uma vaga. Hoje sairia uma confirmação por pessoa para o mesmo responsável. Juntar numa mensagem só pede outro modelo aprovado pela Meta |
| **A4** | **Feriados e bloqueios em lote.** Os feriados nacionais do ano entram sozinhos, calculados pelo próprio sistema, sem serviço de fora. A mesma exceção pode valer para várias unidades de uma vez. Dá para bloquear só um trecho do dia | **Médio.** Hoje é uma data por vez, por unidade, e o dia ou fecha inteiro ou troca o horário inteiro | P a M | Os feriados estaduais e municipais continuam à mão, mas são criados uma vez para várias unidades. Os horários já marcados no trecho bloqueado vão para a lista de pendências, como hoje |
| **A6** | **Vagas por período e dias de campanha.** As vagas por horário passam a mudar por dia da semana ou período (sábado com 1, terça de manhã com 3). Um dia de campanha, mesmo com a unidade fechada, abre com vagas próprias | **Médio** nas campanhas (gripe) | P a M | Muda a grade, com uma migração pequena. A tela da grade é do Codex |
| **A7** | **Celular.** O sistema pode ser instalado como aplicativo pela tela inicial (PWA: ícone e tela cheia, sem loja). A lista do dia do aplicador é revista para o uso com uma mão, já pensando no domicílio (M07b) | **Médio** | P a M | Nenhum dado de paciente fica guardado no aparelho: o modo sem internet fica de fora. Mexe no `next.config.ts` e no cabeçalho de segurança (Claude) |

### Grupo B: com canal de mensagens (tem custo)

| # | Melhoria | Valor | Esforço | Custo e riscos |
|---|---|---|---|---|
| **B1** | **Ligar o WhatsApp oficial**, que já está pronto (AG4). Falta a verificação da empresa na Meta, a aprovação dos três modelos e o contrato de operador | **Muito alto.** É o canal que o paciente usa, e o nosso tem botões na conversa | P do nosso lado (configuração e homologação). O prazo depende da Meta | **Pago:** a Meta cobra por mensagem de modelo entregue. O preço muda pela categoria e pelo país; a de utilidade, que é a nossa, custa menos que a de marketing. Como referência, o eAgenda revende cada WhatsApp por cerca de R$ 0,23. Dependências: as decisões C1 e C8 do M11 e o contrato de operador (LGPD) |
| **B2** | **E-mail como segundo canal da confirmação**, com "Confirmar" e "Preciso remarcar" por link. Usa o envio de e-mail que já existe para a redefinição de senha (ADR-0035) e o e-mail dos Contatos (T-0069) | **Alto** enquanto o WhatsApp não chega, e como reserva depois | M | **Custo baixo:** um provedor de SMTP. Escolher e contratar é do proprietário. Como referência, o eAgenda revende o e-mail por cerca de R$ 0,02, um décimo do WhatsApp. **LGPD:** o link leva só um código de uso único, sem nome nem CPF. O e-mail diz o mesmo que o WhatsApp (primeiro nome, unidade, data e hora) e tem o "não quero receber". **Técnico:** o domínio precisa de SPF e DKIM para não cair no spam |
| **B3** | **Mais momentos de mensagem:** lembrete no próprio dia, convite para remarcar a quem faltou, aviso de dose seguinte liberada (CRM) e um convite de calendário no e-mail de confirmação | **Médio** | P cada | Depende de B1 ou B2. Continuam modelos fixos, sem texto livre (ADR-0019), e cada modelo novo do WhatsApp passa pela Meta. O aviso de dose é comunicação do CRM e pede o consentimento `vaccination_reminders` |
| **B4** | **Pesquisa de satisfação** depois do atendimento: uma nota de 0 a 10 e um comentário opcional | **Médio** | M | Depende do canal e faz parte do M11 modo B. O comentário é texto livre, então não pode pedir dado de saúde |

**SMS: não recomendado.** Custa por mensagem (no eAgenda, mais que o WhatsApp), não tem botões, e o WhatsApp com o e-mail
cobrem quase todos os pacientes.

### Grupo C: módulos novos ou mudança de decisão

| # | Melhoria | Valor | Esforço | Riscos e dependências |
|---|---|---|---|---|
| **C1** | **Agendamento on-line pelo próprio paciente.** Um link público por unidade, com QR Code para o balcão e para o site, o Instagram e o Google. A pessoa escolhe a vacina, o dia e um horário livre, se identifica (nome, celular ou e-mail, data de nascimento) e confirma com um código. O horário entra com a origem "on-line" e a dose "a vender na chegada" (AG2). Pelo mesmo link, ela cancela ou remarca até um prazo | **Muito alto.** Marca fora do horário da recepção e nas campanhas (gripe, viagem) | G | **Módulo novo.** Era o M11 modo C, pelo chatbot; o link é um caminho mais simples, sem IA. **LGPD:** a vacina escolhida já é dado de saúde. O formulário não pode revelar se a pessoa tem cadastro, e o cadastro novo entra como "a conferir" na chegada. **Abuso:** reservas falsas prenderiam estoque. Por isso, a reserva só vem depois do código e a 7 dias, com limite de agendamentos e de faltas por telefone e por período. **Canal:** o código precisa do e-mail (B2) ou do WhatsApp (B1). **Menor de idade:** o responsável agenda |
| **C2** | **Pagamento antecipado:** Pix ou cartão ao agendar, sobretudo no domicílio (AG8 já exige a venda paga antes da visita) e nas vacinas caras | **Médio.** Alto só no domicílio | M (Pix sem banco) a G (com intermediador) | **Opção sem custo:** o QR Code do Pix gerado pelo próprio sistema, pelo padrão público do Banco Central, com a conferência do extrato à mão. **Opção paga:** um intermediador de pagamento cobra por transação (no eAgenda, 2% mais a taxa dele) e exige contrato de operador. As duas mexem no financeiro (M06), no reembolso do cancelamento e na NFS-e |
| **C3** | **Triagem antes da vacina:** o paciente responde às perguntas da triagem (febre, alergia, gestação…) antes de chegar | **Médio.** Adianta a fila | M | **Não recomendado agora.** É dado de saúde enviado pela internet, e a triagem do M08 é feita pelo profissional. Precisa do RT e do jurídico |
| **C4** | **Google Agenda nos dois sentidos:** o que se marca lá bloqueia o horário aqui | **Baixo** | M | **Não recomendado.** A nossa agenda é da unidade, não de cada profissional (AG1). O link `.ics` já leva a agenda ao celular, e os dois sentidos mandariam dado de saúde ao Google |

**O que não vale trazer:**
- **A agenda por profissional ou por sala (AG1):** na vacinação, o gargalo é a vaga da sala, e as vagas por horário já
  cobrem isso.
- **A multa ou o bloqueio por falta (AG5).**
- **O pagamento obrigatório para marcar (AG2):** quem ainda não pagou também precisa conseguir agendar.

### Ordem recomendada

1. **A1**, que corrige o achado da seção 5 (cerca de 1 dia).
2. **A2** e **A5**: aumentam a dose aplicada sem custo.
3. A decisão do canal: **B1** (WhatsApp) e, enquanto ele não sai, **B2** (e-mail).
4. **A3**, **A8** e **A4**.
5. **C1** com a Fase A própria logo, e o código depois de um canal ligado, porque o código de confirmação precisa dele.
6. Quando couber: **A6**, **A7**, **B3** e **B4**. Não agora: **C2** (volta com o M07b), **C3** e **C4**.

## 7. Perguntas para o proprietário

| # | Pergunta | Opções | Recomendação |
|---|---|---|---|
| **E1** | Corrijo já a confirmação parada (A1)? | Sim · Não | **Sim:** cerca de 1 dia, sem custo |
| **E2** | Quais melhorias sem custo entram, e em que ordem? | A2 esquema inteiro · A3 lista de espera · A4 feriados e bloqueios · A5 faltas e ocupação · A6 vagas por período · A7 celular · A8 família | **A2 e A5 primeiro**; depois A3, A8 e A4 |
| **E3** | Qual canal de mensagens? | WhatsApp oficial (B1) · e-mail (B2) · os dois · nenhum por enquanto | **Os dois:** contratar o WhatsApp e, enquanto ele não sai, usar o e-mail |
| **E4** | O paciente marcar sozinho pelo link (C1) entra como módulo? | Fase A agora · depois do canal ligado · não | **Fase A agora, código depois do canal** |
| **E5** | Pagamento antecipado (C2)? | Não agora · Pix gerado pelo sistema, só no domicílio · estudar um intermediador | **Não agora:** volta com o M07b |
| **E6** | Pesquisa de satisfação (B4)? | Sim, com o canal · Não | **Sim, com o canal**, dentro do M11 modo B |

Se o proprietário tiver conta no eAgenda e quiser que alguma tela interna seja olhada, por exemplo as regras de envio ou a
lista de espera, ele mesmo entra no navegador e só se olha a tela, sem mexer em dados.

## 8. Fontes (páginas públicas, lidas em 05/12/2026)

A central de ajuda e as notas de atualização só abrem com `www`.
- **Site:** `https://www.eagenda.com.br/`, com as páginas `funcionalidades/`, `planos/`, `planos/detalhes/`, `faq/`,
  `saude-e-assistencia-medica/`, `agende-online/`, `integracoes/` (Google Calendar, Mercado Pago, webhooks e
  assistentes de IA), `casos-de-uso/agendamento-com-pagamento/`, `confianca/` e `politica-de-privacidade/` (só o trecho
  do aplicativo).
- **Central de ajuda:** `https://www.eagenda.com.br/docs/`.
  - **Primeiros passos:** a primeira agenda, a lista de agendamentos, as regras de envio, o painel inicial e o link de
    agendamento.
  - **Tutoriais:** lista de espera, encaixe, recorrência, limites de agendamento, WhatsApp, regras de envio,
    confirmação, créditos, Mercado Pago, serviços, a tela de agendamento, bloqueios, feriados, horários eventuais,
    equipe, pesquisa de satisfação e formulários.
  - **Outros:** unidades de atendimento, Google Meet, Teams e Outlook, e o guia do agendamento pelo cliente.
- **Notas de atualização:** `https://www.eagenda.com.br/atualizacoes/`, de 07/2025 a 11/2026.
- **Blog:** os textos sobre vacinação, venda de pacotes, cupons e LGPD.
- **Vídeos:** só os títulos do canal do fabricante no YouTube, que repetem os tutoriais.
- **Painel:** `https://eagenda.com.br/painel/` leva ao login, sem conteúdo público.

**Não deu para confirmar:**
- se o WhatsApp deles tem botões dentro da conversa;
- se o calendário do Google entra sozinho e com que frequência;
- se o app do paciente já está nas lojas;
- o conteúdo do menu de relatórios.
