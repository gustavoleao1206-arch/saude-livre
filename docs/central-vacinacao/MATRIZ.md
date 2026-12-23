# Central de Vacinação: o que já existe, o que se reaproveita e o que falta

Levantamento de 22/12/2026 sobre a `develop` em `a6cde45c` (contratos 0.87.1), antes de mudar qualquer código. Pedido do proprietário; decisões no
[ADR-0068](../../.ai/decisions/ADR-0068-central-de-vacinacao.md).

## Como uma dose anda hoje

1. **Nasce** na confirmação da venda: uma linha em `dose_entitlements` por dose, avulsa ou de pacote. Aplicar, agendar ou remarcar nunca cria outra.
2. **Reserva** o estoque só com horário marcado: a 7 dias ou menos, na chegada, na rotina de hora em hora e na entrada de estoque.
3. **Baixa** na confirmação da aplicação. Numa transação só: trava da venda, consumo do lote, registro clínico, pendência do DataSUS, dose aplicada,
   horário atendido, acerto entre CNPJs e auditoria. O banco recusa a segunda aplicação da mesma dose.
4. **Vira receita e custo** no dia da aplicação (ADR-0055) e **vai ao DataSUS** por uma fila separada (`rnds_outbox`).

## Matriz

| Função pedida | Onde está | O que se reaproveita | Lacuna a corrigir |
|---|---|---|---|
| Entrada e nome | `/aplicacoes`, item "Aplicações" do menu | A rota, os atalhos `?entitlementId=` e as permissões | Nome "Central de Vacinação", ligado por unidade |
| Fila de doses | `features/applications/queue.tsx`, `GET /dose-entitlements` | O direito de dose e a regra de onde ele vale | Três blocos repetidos; busca só no que carregou; sem contagem, período, filtros, horário nem situação financeira |
| Indicadores | Não existe na sala | Vendas, agenda, aplicações e resumo do DataSUS | Cinco números clicáveis, com o mesmo critério da lista |
| Visão de várias unidades | Não existe | Os vínculos e as permissões por unidade | Visão consolidada; registrar só com a unidade certa ativa |
| Confirmar o paciente | Etapa 1 da janela atual: só o nome e o responsável do menor | Cadastro, vínculos e termo do pacote | Nascimento, idade, identificador, comprador, responsável financeiro, termo e alertas |
| Conferir a dose e o lote | Etapas 2 e 3: triagem, FEFO, reserva, frasco aberto, leitor de código | Tudo, inclusive as causas de não haver lote | Origem, venda, horário e histórico na mesma vista; bloqueio explicado antes |
| Registrar | Etapa 4: dose, via e local; a hora é a do servidor | As regras e a transação | Hora efetiva com motivo e permissão, observações e orientações |
| Depois de aplicar | Só "Concluir" | Carteira, agenda e impressão da carteira | Comprovante, etiqueta, retorno e a próxima dose da mesma pessoa |
| Duplicidade e concorrência | Chave de idempotência, travas e índice único no banco | Tudo | Nenhuma; cobrir pela Central |
| Venda em uma unidade e aplicação em outra | `doseUseAt`, chave entre CNPJs e Acerto entre CNPJs (ADR-0030) | Tudo | Mostrar o bloqueio na fila e na ficha, antes da confirmação |
| Corrigir o registro | Só estorno, por outra pessoa | O estorno e as travas | Corrigir lote, dose, via, local ou hora sem perder o original e sem segunda baixa |
| Estornar | Sem escolha, a dose volta ao disponível | Perda e bloqueio do estoque | Dizer o que houve com a dose: voltou, foi descartada ou fica bloqueada |
| Carteira digital | `VaccinationCard`, na ficha do paciente | O cartão, as doses externas, a situação vacinal e a impressão | Abrir pela Central, com previsões e doses contratadas separadas |
| Aprazamento | Previsão do pacote (calculada) e esquema inteiro na agenda (ADR-0042) | `packageDueDates`, `seriesNextDose` e a tela de agendar | Guardar a previsão, o fundamento, quem validou e o histórico; aprovar a versão das regras |
| Lembretes por WhatsApp | Véspera, remarcação e cancelamento (ADR-0019) | Tudo | Cancelar o lembrete também na aplicação e no cancelamento da venda (hoje só é barrado na hora do envio) |
| Reações | Não existe (previsto no M08, decisão D4) | Cifragem e auditoria das notas clínicas | Registro, acompanhamento e histórico |
| Histórico por lote, unidade, pessoa e período | Por pessoa e por lote; relatório só com totais | O registro, a ficha e a lista por lote | Consulta única com todos os filtros |
| Envios ao DataSUS | `/aplicacoes/envios` e a fila `rnds_outbox` | Tudo (é da sessão do DataSUS, ADR-0066) | Só mostrar a contagem e o atalho |

## Recursos que só aparecem com certos dados ou perfis

- **Aplicador** não lê cadastro, venda nem CRM: a fila dele mostra nome, vacina e situação, sem pagamento nem comprador.
- **Recepção** não tem acesso a Aplicações; vende e agenda.
- **Frasco multidose**, **lote reservado**, **menor de idade** e **pacote com prazo** mudam a janela de aplicação.
- **Venda entre CNPJs** depende da chave da rede, desligada por padrão. **WhatsApp** e **RNDS** dependem de integração ligada.
- As regras do calendário (`SBIm 2026/2027 · regras v1`) estão marcadas como "a validar pelo responsável técnico": ninguém as aprovou ainda.
