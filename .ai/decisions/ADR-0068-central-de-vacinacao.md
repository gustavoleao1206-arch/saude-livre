# ADR-0068 — Central de Vacinação no lugar de Aplicações

- **Situação:** aceita, construída e na `develop` desde 23/12/2026, desligada. O proprietário pediu a reformulação do módulo Aplicações em 22/12/2026
  (`Prompt_Claude_Central_de_Vacinacao_CCA_Saude (1).txt`). Não publicada: nada vai para o ar sem novo OK dele.
- **Apoia-se em:** ADR-0013 (aplicação transacional), ADR-0014 (carteira e doses externas), ADR-0018 e 0041 (agenda e pendências), ADR-0019
  (WhatsApp), ADR-0030 (entre CNPJs), ADR-0038 (frasco aberto), ADR-0042 (esquema inteiro), ADR-0053 e 0055 (custo e receita), ADR-0060
  (ficha clínica e liberação por unidade).
- **Não muda:** a rota `/aplicacoes`, a transação da aplicação, o razão do estoque, a fila do DataSUS (ADR-0066), as permissões de cada papel, a agenda
  e as telas atuais enquanto a variável estiver vazia.
- **Antes de tudo:** a [matriz](../../docs/central-vacinacao/MATRIZ.md) do que existe e do que falta.

## 1. Liberação por unidade

`VACCINATION_CENTER_UNITS` no site, com ids separados por vírgula ou `*`. Vazia: a tela e o nome "Aplicações" de hoje. Ligada: "Central de Vacinação"
no menu, no título e na navegação, no mesmo endereço. As áreas são abas de `/aplicacoes?aba=`; não há segundo módulo nem rota nova.

## 2. A fila

1. **Uma dose, uma linha, uma unidade.** A dose aparece na unidade do horário marcado; sem horário, na unidade que vendeu. A soma das unidades é o
   total da rede, sem repetição. Ao buscar uma pessoa, as doses dela que estão em outra unidade aparecem à parte, com o motivo quando não valem ali.
2. **Quatro situações separadas**: clínica (em aberto, aplicada), agenda (horário e chegada), financeira e envio ao DataSUS.
3. **Atalhos**: "Agendadas" (com horário) mais "Pendentes" (sem horário) é igual a "Todas em aberto". "Reservadas" são as agendadas que já têm lote
   separado, por isso estão também em "Agendadas". A tela explica, e os números nunca são somados.
4. **A data de cada dose**, nesta ordem: horário marcado; previsão validada por profissional; falta não resolvida; intervalo contratado do pacote,
   contado da última dose aplicada. A 1ª dose do pacote não tem previsão: já pode ser aplicada. A dose que espera a anterior fica sem data, com esse aviso.
5. **Indicadores**, todos com a regra da lista que abrem:

| Indicador | Critério |
|---|---|
| Aguardando agora | Doses em aberto de quem chegou ou está em atendimento, ou comprou hoje para aplicar na hora |
| Aplicadas hoje | Aplicações valendo, pela hora da aplicação, no dia da unidade |
| Pagas sem aplicação | Doses em aberto de venda quitada. Só para quem lê vendas |
| Retornos em atraso | Doses sem horário com a data de cada dose (item 4) já passada |
| Pendências DataSUS | O resumo da própria tela de Envios |

6. **Busca no servidor**, no corpo do pedido: nome com ou sem acento, código do paciente, número da venda e CPF completo (só com `patients.read`).
   Procurar uma pessoa nas outras unidades conta no limite de buscas por hora de quem procura, como na lista de pacientes, e cada página da busca por
   CPF também conta. No limite, a fila da unidade continua respondendo, e a tela avisa que as outras não foram procuradas.
7. **Quem vê**: `applications.read`, `applications.write` ou, sem dado clínico, `sales.read` com `appointments.manage` (Recepção: Doses pendentes e
   Aprazamentos). O pagamento exige `sales.read`. A API confere tudo; a tela só acompanha.

## 3. O registro

1. **A confirmação continua no `POST /applications`**, com a mesma transação e as mesmas travas. Ficam opcionais: `appliedAt`, `backdateReason`, `notes` e
   `guidance` (textos cifrados).
2. **Hora efetiva**: até 15 minutos atrás, é ajuste normal. Antes disso, exige motivo e `applications.reverse` (a permissão de correção que já existe), até
   7 dias atrás, nunca antes da venda nem do nascimento e com o lote válido no dia. A hora da gravação fica à parte (`created_at`).
   O frasco multidose vale pela hora da aplicação: o registro atrasado não abre um frasco que já estaria vencido naquela hora. O lote cujo resto está num
   frasco aberto já vencido aparece à parte (`lateLots`), só para a dose aplicada antes do vencimento, e nunca é o sugerido. O prazo do pacote
   continua sendo conferido no dia do registro.
3. **Abrir, vender, reservar, imprimir ou agendar não registra nada.** Várias doses da mesma pessoa vão em sequência, cada uma com a sua conferência.

## 4. Corrigir não é estornar

- **Corrigir o registro** (`POST /applications/:id/rectification`): a dose foi aplicada, e o registro ficou errado (lote, dose, via, local ou hora). Outra
  pessoa, com `applications.reverse`, informa o certo e o motivo. Numa transação, o registro original é estornado e nasce outro, ligado a ele
  (`rectifies_id`), com o mesmo vacinador. O DataSUS seguia a regra do
  ADR-0066 para estorno e nova aplicação; desde o ADR-0072, a correção de uma dose já aceita vai como retificação oficial, e a tela avisa antes de gravar.
  - **Mesmo lote:** a dose devolvida pelo estorno sai de novo na mesma transação. A `stock_post` aceita essa saída mesmo com o lote já vencido, porque a
    dose foi usada quando valia; fora disso, o vencido continua sem sair.
  - **Outro lote:** o lote registrado por engano recebe a dose de volta, porque ela nunca saiu dele; o lote certo baixa uma. Lote sem saldo, vencido no dia
    da aplicação, bloqueado ou recolhido é recusado, com o caminho.
  - **Receita e custo** continuam no mês da aplicação original: as duas linhas da troca ficam no dia da correção e se anulam. No mesmo lote, a dose
    sai pelo mesmo custo com que voltou, e o acerto entre CNPJs repete a taxa combinada. Em outro lote, vale o custo médio do dia da correção.
    Se uma nota de entrada for estornada depois, o custo médio refeito segue a mesma regra: a dose corrigida sai pelo valor com que voltou.
  - **Frasco multidose:** a dose corrigida volta ao frasco de onde saiu, mesmo que ele já tenha vencido, e a dose que nunca saiu do frasco vai para o
    descarte certo. Mudar a hora de quem abriu o frasco muda a abertura e a validade dele; a dose que não cabe mais naquela validade sai do frasco.
    Frasco que só existia pelo lote errado é encerrado como "não foi aberto", sem descarte.
  - **Nota fiscal:** só pede conferência quando mudou a vacina, o lote ou o dia. A regra é uma só, na tela fiscal e na tela de vendas.
  - Trocar de pessoa, vacina ou vacinador não é correção: é estorno e novo registro.
- **Estornar** pergunta o que houve com a dose: não foi usada e voltou conservada (disponível); foi descartada (perda, com motivo); ou há dúvida, ou foi
  usada em outra pessoa (fica bloqueada para avaliação, nunca disponível). Sem a resposta, vale o comportamento de antes, da tela anterior.

## 5. Aprazamento

- Tabela `dose_forecasts`: pessoa, vacina, dose contratada (se houver), data, fundamento (`manual`, `package`, `schedule`), quem criou, quem validou com o
  registro profissional e por que terminou. Uma previsão viva por dose; mudar cria outra e encerra a anterior.
- **O sistema nunca prescreve.** O cálculo pelo calendário só pode ser validado se a versão das regras estiver aprovada
  (`vaccination_schedule_approvals`): `stock.clinical.publish` e registro profissional, como a ficha clínica (ADR-0060). Sem aprovação, sem data de
  nascimento ou sem linha do calendário, a previsão fica "para revisão". O intervalo do pacote aparece como o que é: um dado do contrato.
- A previsão não reserva horário nem estoque. "Agendar retorno" abre a agenda preenchida. Aplicar a dose encerra a previsão. A previsão que não é de
  uma dose contratada só se encerra com a mesma vacina e a mesma dose, e o estorno a devolve "para revisão". Corrigir a dose do esquema refaz a conta:
  a previsão que o registro errado encerrou volta "para revisão", e a da dose certa se encerra.
- Mudar ou encerrar uma previsão exige a permissão na unidade dela (`forecast.other_unit`).
- **Lembrete**: só o do horário, que já existe. Aplicar ou cancelar a venda passa a cancelar o lembrete que ainda estiver na fila.

## 6. Reações

`adverse_events` (o fato, imutável) e `adverse_event_entries` (relato, acompanhamento e correção, só inclusão). Registra quem tem
`applications.write`; o texto só é lido por quem aplica ou corrige na unidade; os demais com `applications.read` veem que existe, a data e a situação.
Gravidade: "Grave", "Não grave" ou "A classificar", sem regra automática. A notificação no e-SUS Notifica é feita fora e só anotada aqui (decisão D4 do M08).
Não mexe em estoque nem na aplicação.

## 7. O que ficou de fora

- Transmitir ao e-SUS Notifica ou criar mensagem nova de retorno: precisa de integração e modelo aprovados.
- Esquemas de resgate, gestantes e condições especiais: o ADR-0014 já os deixou fora das regras.
- Dose aplicada com data anterior em lote que venceu depois: a baixa é recusada, e o caso vai para a contagem do estoque com o responsável técnico.

## 8. Confirmado pelo proprietário (23/12/2026)

- Dose com data anterior: acima de 15 minutos, só Gerente ou administrador, com motivo e até 7 dias.
- A Recepção vê a fila e os retornos, sem dado clínico e sem registrar aplicação.
- São recusados a correção para um lote já vencido e o registro atrasado da dose de um pacote fora do prazo.

Continua em aberto quem é o responsável técnico que aprova as regras do calendário.

## 9. Voltar atrás

Esvaziar a variável e reiniciar o site volta à tela anterior na hora, sem perder dado. A migração só acrescenta colunas e tabelas; a API anterior continua
funcionando com ela aplicada.
