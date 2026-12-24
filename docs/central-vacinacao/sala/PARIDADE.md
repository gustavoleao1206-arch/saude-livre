# Sala de vacinação por atendimento: matriz de paridade

O que a Central de antes faz (T-0105, ADR-0068), onde está no código, para onde foi na sala nova (T-0111, ADR-0074) e o teste que segura cada item. O levantamento
da tela Aplicações, mais antiga, continua em [`MATRIZ.md`](../MATRIZ.md). Situação em 23/12/2026, na branch `feature/claude-central-premium`.

Siglas dos testes: **comp** = `apps/web/tests/vaccination-center/room.test.tsx`; **comp-ant** = `center.test.tsx` (a Central anterior, que continua valendo);
**comp-pend** = `pending.test.tsx` (as Doses pendentes, T-0113);
**nav** = `apps/web/e2e/sala-vacinacao.spec.ts` (Chrome e Firefox, API fictícia); **real** = `apps/web/e2e/sala-vacinacao-real.spec.ts` (API e PostgreSQL);
**api** = `apps/api/test/vaccination-center/room.e2e.test.ts`. O número entre colchetes é o critério de aceite.

## Entrada, navegação e volta

| Função atual | Origem no código | Destino na sala nova | Teste de regressão |
|---|---|---|---|
| `/aplicacoes`, item "Central de Vacinação" do menu | `app/(app)/aplicacoes/page.tsx` | A mesma rota e o mesmo item | nav [01] |
| Sete áreas por `?aba=` | `center/areas.ts` | As mesmas sete e os mesmos nomes de área; abas com ícone, "Mais" no meio e lista no celular (`room/frame.tsx`) | nav [01], [02] |
| Link salvo `?entitlementId=` (venda, PDV, pacote, agenda) | `center/room.tsx` | Abre a conferência da dose; se a pessoa está na sala, abre no atendimento dela | nav [01], comp |
| Links com `?situacao=`, `?periodo=` e `?foco=` | `center/url.ts`, `center/room.tsx` | Abrem a consulta de doses por data, igual à anterior, em "Mais filtros › Hoje, dose a dose" | nav [01], comp "links salvos" |
| Voltar e avançar do navegador | `center/url.ts` | Iguais, inclusive com o painel aberto | nav [01], comp-ant |
| Consolidado e outra unidade, só consulta; registrar pede a unidade | `center/switch-unit.tsx` | Seletor no cabeçalho; a mesma pergunta antes de trocar | nav [09], comp-ant |
| "Usar a tela anterior de Aplicações" | `center/rollout.tsx` | Continua no fim da página, ao lado de "Usar a Central anterior" | nav [12], real |
| O que cada papel vê | `center/areas.ts`, API | As mesmas permissões; o modo de visualização não acrescenta nenhuma | nav [01], comp, api "cada perfil recebe só o que pode ver" |

## Sala e fila

| Função atual | Origem no código | Destino na sala nova | Teste de regressão |
|---|---|---|---|
| Cinco indicadores (aguardando, aplicadas, pagas sem aplicação, retornos em atraso, envio) | `center/indicators.tsx` | Sala: Na fila, Em atendimento, A chegar e Doses aplicadas. Os outros três ficam na Visão geral, com o mesmo critério | comp "mesmo número", api "a Visão geral soma o mesmo que as listas" |
| Fila de doses por período e situação, com contagem | `center/room.tsx` | "Doses pendentes", com desenho próprio desde a T-0113 (a mesma consulta, os mesmos endereços e as mesmas permissões), e na sala por "Mais filtros" | comp "consulta de doses por data", comp-pend "os recortes" |
| Busca por nome, código, CPF completo e número da venda | `center/url.ts`, API | A mesma, sempre visível; acha quem está fora da primeira página e diz em que etapa a pessoa está | nav [03], comp, api "a busca diz em que etapa" |
| Filtros: vacina, lote, origem, pagamento, profissional | `center/filters.tsx` | "Mais filtros", com cada filtro removível | nav [02], comp |
| Uma linha por dose | `center/room.tsx` | Uma linha por atendimento, com "+N doses" que abre a lista | nav [02], [05], comp |
| "Marcar em atendimento" | `center/room.tsx` → `POST /appointments/:id/start` | "Iniciar atendimento", depois de conferir quem é; a mesma operação da agenda | nav [04], real, api "duas sessões iniciam" |
| Registrar chegada, saída e encerrar (estavam só na agenda) | `features/appointments` | Também na sala, pela mesma API; a fila da agenda continua igual | nav [04], [10], real |
| Conferir uma dose comprada hoje, sem chegada | `center/room.tsx` | "Compras fora da fila": registrar a chegada ou conferir direto. Quem já tem atendimento hoje abre por ele, e a compra é conferida à parte | nav [05], comp "a compra nova de quem está na sala", api "a compra de hoje sem chegada" e "a compra nova" |
| Ver carteira, abrir o agendamento, abrir o cadastro | `center/room.tsx` | No menu de cada linha | nav [02] |
| Agendar; definir ou rever a data do retorno | `center/room.tsx` | No fim do atendimento e em "Doses pendentes", como próximo passo da dose ou no menu dela | nav [10], [T-0113], comp-pend "próximo passo" |
| Atualizar | Recarregar a página | Sozinha, a cada 20 segundos (o ritmo da agenda), sem perder busca, foco, rolagem ou painel; com a hora da última resposta | nav [03], [04], comp |

## Conferência e registro

| Função atual | Origem no código | Destino na sala nova | Teste de regressão |
|---|---|---|---|
| Quatro etapas com triagem, lote, dados e resumo | `center/dose-panel.tsx` | O mesmo formulário, dentro do painel do atendimento | nav [07], comp-ant (todas de "a conferência") |
| Leitor e foto do código do frasco; menor validade primeiro; outro lote pede motivo | `center/dose-panel.tsx` | Sem mudança | comp-ant, api `dose.e2e` cenário 05 |
| Responsável do menor, alertas, BCG, registro atrasado, frasco multidose | `center/dose-panel.tsx`, `center/ria.tsx` | Sem mudança | comp-ant, api `dose.e2e` e `effects.e2e` |
| Pergunta antes de perder o que foi preenchido | `center/guard.tsx` | Sem mudança | nav [04], comp-ant |
| Gravação sem resposta: aviso e repetição | `center/dose-panel.tsx` | O sistema é consultado antes; a dúvida sobrevive ao recarregar; a repetição guarda a hora do primeiro envio; se outra pessoa registrou, a tela avisa | nav [07], [08], real, comp |
| Comprovante, etiqueta, carteira e retorno depois de aplicar | `center/documents.tsx`, `forecast-dialog.tsx` | Sem mudança, no fim de cada dose | nav [12] |

## Outras áreas

| Função atual | Origem no código | Destino na sala nova | Teste de regressão |
|---|---|---|---|
| Visão geral: indicadores e comparação entre unidades | `center/overview-view.tsx` | Quem é da gestão ganha período, vacina, profissional, produtividade, espera média e faturamento; os demais veem a de antes | nav [01], [02], comp "a Visão geral da gestão" |
| Aprazamentos: atrasados, próximos, para revisão, com horário; validar, cancelar, conferir agora, agendar | `center/returns-view.tsx` | A mesma tela, com o cabeçalho novo | nav [10], `central-vacinacao.spec.ts` |
| Regras do calendário e aprovação pelo responsável técnico | `center/returns-view.tsx` | Sem mudança | api `returns.e2e` |
| Carteira: confirmadas, de fora, retornos e contratadas; PDF, impressão e reimpressão | `center/card-view.tsx` | Sem mudança | nav [05], [06], comp-ant |
| Reações: registrar, acompanhar, corrigir, encerrar, reabrir | `center/reactions-view.tsx` | Sem mudança | nav [12], comp-ant |
| Histórico: por pessoa, período, vacina, lote e unidade; corrigir e estornar | `center/history-view.tsx`, `record-dialogs.tsx` | Sem mudança, com o filtro por profissional a mais | nav [12], comp-ant |
| Relatório de doses aplicadas e exportação | `/relatorios/doses-aplicadas` | O mesmo atalho no Histórico | nav [01] |
| Envio ao DATASUS | `/aplicacoes/envios` | A mesma rota e a mesma fila; desligado, a sala escreve "Envio desligado" | nav [07], [11] |

## O que muda de comportamento

1. **Iniciar pela sala exige também poder aplicar.** Na Central, "Conferir", "Ver próximo" e "Iniciar atendimento" aparecem para quem atende e registra doses. A recepção vê a
   fila, registra a chegada e a saída, e continua podendo chamar e marcar "em atendimento" na agenda, como hoje.
2. **"Marcar em atendimento" direto na linha saiu da sala:** agora a pessoa é conferida antes. A ação de uma vez só continua na fila da agenda e na Central anterior.
3. **Encaixe por chegada:** segue as regras da agenda. Com a agenda da unidade fechada ou sem horários configurados, a chegada é recusada com o motivo, e a conferência
   direta da dose continua disponível.

Nenhuma função da Central anterior ficou sem destino. Mesmo assim, as duas voltas ("Usar a Central anterior" e "Usar a tela anterior de Aplicações") ficam: retirar a última é
decisão do proprietário, depois da homologação.
