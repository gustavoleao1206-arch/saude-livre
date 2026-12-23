# Central de Vacinação: os 10 cenários, com o esperado e o obtido

Executados em 23/12/2026, na branch `feature/claude-central-vacinacao`, com pessoas, vendas e lotes fictícios. Nada foi ao DataSUS, ao WhatsApp, ao caixa ou
ao estoque de verdade.

**Onde cada prova está:**

- **Servidor:** `apps/api/test/vaccination-center/` (API com o PostgreSQL de teste).
- **Telas:** `apps/web/tests/vaccination-center/center.test.tsx` (componentes).
- **Navegador:** `apps/web/e2e/central-vacinacao.spec.ts` (Chrome e Firefox, com a API fictícia; computador, tablet e celular).
- **Caminho real:** `apps/web/e2e/central-vacinacao-real.spec.ts` (navegador, API e banco de teste, do pacote pago à reação).

| Nº | Esperado | Obtido | Provas |
|---|---|---|---|
| 01 | Fila vazia, busca sem resultado e falha têm mensagens e ações diferentes. A dose fora da 1ª página é achada pela busca | ✅ Vazia: "Nenhuma dose encontrada para estes filtros", com "Limpar filtros" e "Ver agenda". Busca sem resultado: diz o que foi procurado. Falha: "Recarregar", sem parecer fila vazia. Sem permissão: diz que falta acesso. Com 2 por página, a pessoa da última página é achada pelo nome sem acento, pelo código e pelo CPF completo; o CPF não volta na resposta nem fica na auditoria | servidor (`queue`), telas, navegador |
| 02 | Pacote de 3 doses processado duas vezes = 3 doses. Agendar a 1ª não cria a 4ª. Aplicar a 1ª deixa 2 e reduz o saldo uma vez | ✅ 3 doses únicas depois da repetição; continuam 3 com a 1ª agendada; aplicada a 1ª, ficam 2 em aberto, "1 de 3 aplicadas" e uma baixa no lote | servidor (`queue`), caminho real |
| 03 | A dose paga, reservada e agendada aparece uma vez e é achada em cada filtro. Histórico, contadores e relatórios coerentes | ✅ Uma linha em "Todas em aberto", "Reservadas", "Agendadas" e "Pagas"; nunca em "Pendentes". Agendadas + Pendentes = Todas em aberto. Depois de aplicada, sai da fila e entra no histórico e no relatório uma vez | servidor (`queue`), telas, navegador |
| 04 | Duas sessões confirmam a mesma dose: só uma conclui. Duas doses pela última do lote não deixam saldo negativo | ✅ Três confirmações ao mesmo tempo: uma registrada e duas recusadas com explicação; um movimento no lote, um registro no histórico, um envio na fila oficial. Última dose do lote: uma conclui, a outra é recusada e o saldo fica em zero. Clique duplo e repetição por queda da rede devolvem o mesmo registro | servidor (`dose`), telas (clique duplo), navegador (duas abas) |
| 05 | Lote vencido, bloqueado, em quarentena, incompatível ou de outra unidade é recusado. A troca autorizada é rastreável | ✅ Os cinco casos, mais o recolhido, são recusados sem mexer no saldo, e a ficha diz a causa antes de confirmar. Trocar o lote sugerido pede motivo, que fica no registro. O código do frasco diferente do lote é recusado | servidor (`dose`) |
| 06 | Venda em Ponta Verde e aplicação na Serraria seguem a configuração da rede, sem cobrar duas vezes nem usar o estoque errado | ✅ **Bloqueada** com a chave entre CNPJs desligada, com o motivo antes da confirmação. **Permitida** com a chave ligada: baixa no lote de quem aplicou, nenhuma venda, cobrança ou nota nova, e o acerto entre CNPJs registrado uma vez. O pacote que não vale naquela unidade é recusado lá | servidor (`dose`), telas |
| 07 | Aprazar, reagendar, faltar e cancelar preservam o histórico. O lembrete antigo não sai. Sem regra aprovada, a previsão fica para revisão | ✅ Nenhum dos quatro consome a dose, e cada passo continua no histórico. O lembrete do horário antigo é cancelado. A data calculada pelo calendário fica "para revisão" enquanto o responsável técnico não aprova as regras; o profissional pode definir a data dele, com o registro | servidor (`returns`), telas, navegador |
| 08 | DataSUS fora do ar deixa o envio pendente. Tentar de novo, reimprimir ou registrar reação não repete nada nem mexe no estoque | ✅ Queda: a aplicação vale, e o envio espera. Recusa: vira erro, com o motivo. Reprocessar confirma o mesmo envio uma vez. Em todos os passos, os mesmos registros, movimentos, saldos e envios. Quatro reimpressões e uma reação: nenhum movimento | servidor (`records`), com o DataSUS simulado; telas |
| 09 | Correção ou estorno repetido = uma alteração auditável. A dose usada não volta ao saldo | ✅ Duas pessoas corrigindo ao mesmo tempo e a mesma correção repetida: uma alteração, com o antes, o depois, o motivo e o original guardado. Receita, custo, frasco, acerto entre CNPJs, retorno e nota fecham depois da correção, também em outro dia, ao corrigir a hora de quem abriu o frasco e ao estornar depois a nota de entrada. Dose descartada vira perda; em dúvida, fica bloqueada; só volta ao disponível a que não foi usada | servidor (`records`, `effects`), telas |
| 10 | Recepção, enfermagem e gestão veem só o permitido. Computador, tablet e celular, filas vazias e cheias, nomes longos, homônimos e várias doses por pessoa | ✅ Recepção: fila e retornos, sem dado clínico e sem registrar. Quem aplica: sem pagamento. Caixa: sem acesso. Gerente: a própria unidade. Lista, contagem e busca respeitam o mesmo limite. As sete áreas em 1440, 768 e 375 px, cheias e vazias, sem rolagem lateral e sem falha de acessibilidade (axe, WCAG 2.2 AA); a tabela cabe no quadro de 1600 a 375 px. Homônimos separados por nascimento, idade e código | servidor (`queue`), telas, navegador |

## Totais antes e depois da mudança no banco

Numa cópia do banco de teste (66 pacientes, 110 doses, 49 vendas, 74 movimentos de estoque), a migração foi retirada e aplicada de novo. **Nenhum total mudou**,
por unidade e situação: doses contratadas, aplicações, saldo e movimentos do estoque, agendamentos, vendas, pagamentos, receita por dose, fatos contábeis, pacientes e
fila do DataSUS.

- O ensaio foi repetido com a versão final da migração, numa cópia menor (21 pacientes, 4 doses, 2 vendas, 3 movimentos): também nenhum total mudou.
- A migração levou 48 milésimos de segundo na cópia maior.
- Num banco com o esquema da `develop`, aplicar e desfazer deixa o esquema **idêntico** ao de antes, com permissões e comentários.
- Com registros da Central gravados, o arquivo de reversão **se recusa a rodar**, para não apagar registro de saúde.

## Velocidade

Unidade fictícia com 20 mil pacientes e 5 mil doses em aberto, no pior de cada 10 pedidos: indicadores 0,14 s; fila 0,15 s; busca por nome 0,22 s; retornos
0,15 s. A primeira medição da fila deu 3,8 s; a causa foi corrigida (o cadastro inteiro era lido para cada dose). A medição fica em
`apps/api/test/perf/vaccination-center.perf.test.ts`.

## O que estes testes não provam

- O envio de verdade ao DataSUS: o serviço é simulado. O credenciamento é outra entrega (T-0103).
- O WhatsApp de verdade: o canal é simulado e continua desligado.
- A impressora de etiquetas e o leitor de código da clínica: só a tela de impressão e a digitação do código.
- As regras do calendário vacinal: dependem da aprovação do responsável técnico.
