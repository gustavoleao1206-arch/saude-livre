# Sala de vacinação: ligar, homologar e voltar

A sala por atendimento e a Visão geral da gestão (T-0111, [ADR-0074](../../../.ai/decisions/ADR-0074-sala-de-vacinacao-por-atendimento.md), contratos 0.97.0). Entra **desligada**.
A Central de antes e a tela Aplicações continuam no ar com os mesmos dados. A comparação função a função está em [`PARIDADE.md`](./PARIDADE.md), e os doze cenários do
pedido, em [`CENARIOS.md`](./CENARIOS.md).

## O que muda para a equipe

- **A sala mostra pessoas, não doses.** Uma linha por atendimento, com a hora da chegada, a espera, as vacinas previstas e o próximo passo.
- **Quatro números clicáveis:** Na fila, Em atendimento, A chegar e Doses aplicadas. Cada um abre a lista que ele conta.
- **"Ver próximo"** abre a conferência de quem está há mais tempo na fila. Não inicia nem registra nada sozinho.
- **O atendimento abre ao lado da fila**, em quatro etapas: identidade, conferir a dose, registrar e concluir. Cada dose tem a sua confirmação.
- **Se a internet cair na hora de gravar**, a tela confere o que aconteceu antes de deixar repetir, e avisa para não aplicar outra dose.
- **A gestão** ganha período, vacina, profissional, espera média, produtividade e o faturamento das doses aplicadas, com as unidades lado a lado.

## Antes e depois

Imagens com pessoas, vendas e lotes fictícios, em [`capturas/`](./capturas). As de tablet têm 768 × 1024; as de celular, 390 × 844;
`sala-1366`, `visao-geral-1366`, `todas-as-unidades` e `recepcao`, 1366 × 768; as outras, 1073 × 817 com o menu aberto.

| | Antes | Depois |
|---|---|---|
| A primeira tela | [`antes-central.png`](./capturas/antes-central.png): uma linha por dose; não diz quem chegou nem há quanto tempo espera | [`sala-1073.png`](./capturas/sala-1073.png): uma linha por pessoa, com a chegada, a espera e o próximo passo |
| Quem atender agora | Procurar na lista | "Ver próximo" abre a conferência de quem espera há mais tempo |
| Duas doses da mesma pessoa | Duas linhas, duas conferências soltas | Um atendimento, com cada dose confirmada à parte: [`atendimento-2-doses.png`](./capturas/atendimento-2-doses.png) |
| Chegada, início e saída | Só na agenda | Também na sala, pela mesma operação da agenda |
| A lista envelhecida | Recarregar a página | Atualiza sozinha e mostra a hora: [`sem-conexao.png`](./capturas/sem-conexao.png) |
| A resposta que não chegou | Aviso e nova tentativa | O sistema confere antes: [`gravacao-sem-resposta.png`](./capturas/gravacao-sem-resposta.png) |
| Gestão | Números de hoje | Período, vacina, profissional, espera, produtividade e faturamento: [`visao-geral-1366.png`](./capturas/visao-geral-1366.png) |

As outras imagens:

- **O atendimento, passo a passo:** `atendimento-1-identidade`, `atendimento-2-doses`, `atendimento-3-lote`, `atendimento-3-resumo`, `atendimento-4-concluir` e `atendimento-celular`.
- **As listas:** `em-atendimento`, `compras-fora-da-fila`, `todas-as-unidades`, `recepcao` (sem registrar dose), `sala-tablet`, `sala-celular` e `sala-escuro`.
- **Os estados:** `sala-vazia`, `falha` (traço, e não zero), `sem-conexao`, `gravacao-sem-resposta` e `gravacao-conferida`.
- **Quem está com o atendimento e como ele termina:** `atendimento-de-outra-pessoa` e `encerrar-com-doses`.

## Antes de ligar

1. Publicar com cópia de segurança. A entrega tem uma migração, `20261228090000_m08_transferencia_do_atendimento`: cria uma tabela vazia e não toca em nenhuma linha.
2. Tirar o retrato de antes e de depois, numa cópia restaurada ou direto no servidor, sem trazer o arquivo para o repositório:

   ```bash
   psql -At -f docs/central-vacinacao/conferencia.sql > antes.txt
   ```

   Depois da migração, repetir em `depois.txt`. O `diff` dos dois não pode mostrar nada (fora o que a equipe lançar no meio-tempo).
3. Conferir se a unidade tem a grade da agenda aberta em Agendamentos › Configuração. Com o dia fechado, a chegada de quem não tem horário é recusada; a conferência direta da
   dose continua valendo.
4. Conferir quem tem o papel "Aplicador (enfermagem)" com o registro profissional preenchido: só essas pessoas iniciam e aplicam pela sala.

## Ligar

No Coolify, `VACCINATION_ROOM_REDESIGN_UNITS` recebe o id da unidade (vários, separados por vírgula). A unidade também precisa estar em `VACCINATION_CENTER_UNITS`, como já
está. Reiniciar o site. Sugestão: uma unidade primeiro, a outra depois da homologação.

## Homologar (cerca de 20 minutos, com o proprietário ou a gerência)

1. Abrir `/aplicacoes`: os quatro números batem com a fila do dia em Agendamentos.
2. Recepção: registrar a chegada de alguém com horário. A pessoa sai de "A chegar" e entra em "Na fila" uma vez só.
3. Enfermagem: "Ver próximo", conferir a pessoa, "Iniciar atendimento", conferir a dose, registrar depois de aplicar.
4. Conferir na ficha do lote que saiu uma dose, e no pacote que as outras continuam em aberto.
5. Emitir o comprovante duas vezes: o estoque não muda.
6. Numa segunda sessão, abrir o mesmo atendimento: a tela diz com quem ele está. Assumir com um motivo e ver o registro em "Quem já atendeu".
7. Gestão: Visão geral, últimos 7 dias. Abrir "Aplicadas no período" e o faturamento, e comparar com Relatórios › Doses aplicadas.
8. No fim da página, "Usar a Central anterior": o que foi feito aparece lá. Voltar para a sala nova.

## Voltar atrás

1. **Por pessoa:** "Usar a Central anterior" ou "Usar a tela anterior de Aplicações", no fim da página. Vale só naquela aba.
2. **Por unidade:** tirar o id de `VACCINATION_ROOM_REDESIGN_UNITS` e reiniciar o site. Não precisa mexer no banco: as chegadas, os inícios, as aplicações e as correções feitas na
   sala nova estão nas tabelas de sempre, e as duas telas anteriores as leem.
3. **A versão anterior do sistema:** funciona com a migração aplicada. A tabela nova fica parada, com o histórico de quem assumiu cada atendimento.
4. **Não apagar a tabela.** Ela só tem o histórico de transferências e não atrapalha nada. Restaurar uma cópia antiga apagaria os atendimentos feitos depois dela: só em desastre, e nunca
   como forma de voltar a tela.

## O que continua desligado ou pendente

- **Envio ao DATASUS:** esta entrega não liga nem simula. Desligado, a sala escreve "Envio desligado", e as doses ficam guardadas na fila de `/aplicacoes/envios`.
- **Regras do calendário:** sem responsável técnico, todo retorno calculado continua "para revisão", e a data é definida por quem aplica.
- **Quem pode assumir o atendimento de outra pessoa:** construído para qualquer pessoa que já atende e aplica na unidade, com motivo e auditoria. Falta o proprietário confirmar.
