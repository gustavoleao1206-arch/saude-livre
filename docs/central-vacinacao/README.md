# Central de Vacinação: como ligar, conferir e voltar atrás (ADR-0068, T-0105)

Ela ocupa o lugar da tela **Aplicações**, no mesmo endereço (`/aplicacoes`) e com os mesmos dados. Entra **desligada**.

- O que já existia e o que mudou: [MATRIZ.md](MATRIZ.md)
- Os 10 cenários, com o esperado e o obtido: [CENARIOS.md](CENARIOS.md)
- Telas, com dados fictícios: [capturas](capturas/)

## O que muda na rotina

**Uma fila só.** Cada dose contratada aparece uma vez, com o horário ou a previsão, a pessoa, a vacina, a situação, a origem e um botão com o próximo passo.
Quem espera vem primeiro. A busca procura em todas as datas: nome (com ou sem acento), código, número da venda ou CPF completo.

**Cinco números que abrem a lista que contam:** Aguardando agora, Aplicadas hoje, Pagas sem aplicação, Retornos em atraso e Pendências DataSUS.

**Sete áreas:** Visão geral, Sala de vacinação, Aprazamentos, Carteira digital, Doses pendentes, Reações e intercorrências e Histórico.

**O atendimento em quatro etapas**, num painel ao lado (no celular, na tela inteira): paciente, dose e lote, aplicação e confirmação. Abrir, avançar, imprimir ou sair no
meio não registra nada. Só "Confirmar aplicação" registra e baixa uma dose. Várias doses da mesma pessoa vão uma de cada vez. Com algo preenchido,
"Fechar", o "voltar" do navegador e o recarregar perguntam antes. Se a internet cair na hora de confirmar, a tela não afirma que não registrou: ela
manda conferir.

**Depois de registrar:** comprovante, etiqueta, carteira, programar o retorno ou voltar à fila.

**Corrigir não é estornar.** "Corrigir registro" é para a dose que foi aplicada e ficou com lote, dose, local ou hora errados: o original fica guardado. "Estornar" é para o
registro que não vale, e pergunta o que houve com a dose. A dose usada nunca volta ao disponível. Quem aplicou não corrige nem estorna o próprio registro.

**Retornos.** O profissional define a data ou valida uma sugestão. Uma data não reserva horário: "Agendar retorno" abre a agenda preenchida.

**Reações.** Relato, acompanhamento e encerramento ligados à dose e ao lote. O relato só é lido por quem aplica ou corrige. A notificação no e-SUS Notifica continua sendo
feita fora, e aqui só se anota.

## Quem vê o quê

| Perfil | O que vê |
|---|---|
| Administrador | Tudo, nas unidades dele, e a visão "Todas as unidades" |
| Gerente | Tudo da própria unidade, com correção e estorno |
| Aplicador | Sala, carteira, reações e histórico; sem pagamento |
| Recepção | Fila, doses pendentes e retornos, com o pagamento; **sem dado clínico e sem registrar aplicação** |
| Caixa | Não entra na Central |

Nenhuma permissão mudou. **A Recepção passa a ter o item no menu**, porque a fila e os retornos ajudam a agendar.

Em "Todas as unidades" só se consulta. Para registrar, a tela pede a troca para a unidade certa.

## Antes de publicar

1. **Juntar depois do Envio ao DATASUS (T-0103).** As duas entregas mexem na mesma pasta.
2. **Backup.** Há migração (`20261224100000_m08_central_de_vacinacao`): quatro colunas vazias, quatro tabelas novas e cinco funções do banco atualizadas e duas restrições ampliadas. Nenhuma linha
   existente muda.
3. Publicar com a variável vazia. A tela Aplicações continua como hoje.

## Como ligar

Com o OK do proprietário, no Coolify, a variável do site `VACCINATION_CENTER_UNITS` (sem segredo), e reiniciar:

- os ids das unidades separados por vírgulas, para ligar só nelas (sugestão: começar pela Serraria);
- `*`, para todas;
- vazia ou ausente, para continuar com a tela Aplicações.

O menu, o título e a navegação acompanham a unidade ativa: "Central de Vacinação" nas ligadas, "Aplicações" nas outras.

### O que conferir depois de ligar (10 minutos, sem gravar)

1. O menu Atendimento mostra "Central de Vacinação", e a tela abre em "Sala de vacinação" com a unidade e a data de hoje.
2. Tocar em cada um dos cinco números: a lista abre com a mesma quantidade.
3. Buscar uma pessoa que tenha dose para outro dia: ela aparece.
4. "Conferir dose" numa dose qualquer: conferir nome, nascimento, venda e lote, e **sair sem registrar**. A dose continua na fila.
5. Histórico: uma aplicação antiga abre com lote, profissional e unidade certos.
6. "Pendências DataSUS" abre a mesma tela de Envios de sempre.
7. No celular: a fila aparece em blocos, sem rolar para o lado.
8. Entrar como Recepção: não há "Conferir dose", carteira, reações nem histórico.

### Antes da primeira aplicação de verdade

- Cada pessoa que aplica precisa do **registro profissional** gravado por outro administrador em Usuários. É a mesma regra de hoje.
- **Regras do calendário:** até o responsável técnico aprovar, em Aprazamentos › Regras do calendário, toda data calculada fica "para revisão". Isso não impede aplicar nem
  definir a data à mão.

## Como voltar atrás

**Na hora:** esvaziar `VACCINATION_CENTER_UNITS` e reiniciar o site. Volta a tela Aplicações. Nada se perde: retornos e reações ficam guardados e reaparecem ao religar. Cada
pessoa também pode usar "Usar a tela anterior de Aplicações", no fim da página.

**A versão inteira:** a versão anterior do sistema funciona com a migração aplicada. Não é preciso mexer no banco.

**O esquema do banco:** só se for mesmo necessário, com backup conferido e a API parada, como `sl_owner`: [reversao.sql](reversao.sql). O arquivo devolve o esquema ao que era
e **se recusa a rodar se a Central já gravou algo**, porque reação, retorno e correção são registros de saúde. Foi ensaiado numa cópia de teste.

**Voltar quando:** um número não bater com a lista; uma dose sumir da fila; um lote baixar duas vezes; ou alguém vir o que não devia.

## Limites conhecidos

- **Hora anterior:** até 15 minutos atrás é ajuste normal. Mais que isso, até 7 dias, pede motivo e a permissão de corrigir (Gerente ou administrador).
- **Lote que venceu depois da aplicação:** registrar atrasado nesse lote, ou corrigir para ele, é recusado. O caso vai para a contagem do estoque, com
  o responsável técnico. Corrigir outro dado sem trocar o lote continua possível.
- **Frasco aberto que já venceu:** se o resto do lote estava nele, o lote aparece só para registrar a dose aplicada antes do vencimento, com a hora dela. Depois
  dessa hora, é recusado.
- **Pacote fora do prazo:** o prazo é conferido no dia do registro. A dose aplicada no prazo e registrada depois dele é recusada.
- **Limite de buscas:** procurar pessoas em outras unidades gasta o mesmo limite por hora da lista de pacientes. No limite, a tela avisa, e a fila da
  unidade continua funcionando.
- **Corrigir a pessoa, a vacina ou quem aplicou** não é correção: é estorno e novo registro.
- **Lembrete:** só o do horário marcado, pela integração que já existe, se estiver ligada. Não há mensagem nova de retorno.
- **Etiqueta:** 60 × 40 mm, pela janela de impressão do navegador. Falta conferir na impressora da clínica.
