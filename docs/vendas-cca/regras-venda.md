# Nova venda, agenda e estoque

## O que muda para o atendimento

A confirmação da venda cria direitos de dose. A saída física continua na aplicação registrada pela equipe autorizada. Se a agenda já separou a vacina, a confirmação aproveita a reserva do compromisso. O financeiro, o documento fiscal e a transmissão à RNDS seguem seus fluxos próprios.

| Ação | Resultado comercial | Resultado no estoque |
| --- | --- | --- |
| Selecionar uma pessoa | Mostra direitos válidos, compromissos e rascunhos permitidos | Consulta os lotes da unidade |
| Salvar ou retomar rascunho | Conserva os itens, descontos, versão e a origem na agenda | Nenhum movimento |
| Aguardar alçada | Mantém o pedido para decisão independente | Nenhuma separação adicional |
| Confirmar para agora sem horário | Cria o direito e conta a demanda imediata do dia | O saldo físico fica igual. A demanda aparece separada das reservas |
| Confirmar pelo item da agenda | Vincula o direito àquela dose | Reutiliza a reserva existente, quando houver |
| Comprar para agendar | Cria o direito futuro | A agenda mantém sua janela de reserva de sete dias |
| Cancelar antes da aplicação | Encerra os direitos pertinentes ao cancelamento | Libera apenas as reservas vinculadas |
| Confirmar a aplicação | Registra o fato clínico, consome o direito e alimenta a fila oficial | Uma saída pelo lote real, com tratamento da reserva |
| Devolver valor depois da aplicação | Segue o fluxo financeiro com autorização | A devolução do dinheiro não repõe a vacina |

## Regras e controles do servidor

### Atendimento e acesso

- `POST /api/v1/sales/context` recebe `unitId` e, opcionalmente, `personId` no corpo. A consulta exige `sales.write`, sessão, unidade efetiva compatível e ativação local. A consulta individual também exige `patients.read` e `sales.read`. A agenda e as reservas da pessoa exigem `appointments.read`.
- O contexto geral retorna as vacinas ativas, apresentações e GTIN registrados, inclusive vacinas sem preço. Omite custos, lote, validade e dados pessoais. A conferência do lote e a justificativa da troca continuam na sala.
- A consulta individual contém até 100 direitos em aberto, 30 compromissos e 10 rascunhos. O indicador `truncated` sinaliza resultado parcial. O servidor considera os históricos dos cadastros unificados na busca de direitos e rascunhos. A agenda precisa identificar exatamente o paciente do item.
- Direitos vendidos em outra unidade seguem a regra existente de CNPJ, autorização entre empresas e unidades admitidas pela versão do pacote. Se forem utilizáveis, o contexto mostra a dose, sem número da venda, link comercial, situação de pagamento ou valores de origem. A consulta comercial entre unidades continua auditada pelo caixa.
- O pagador pode ser diferente do beneficiário de cada dose. A regra fiscal vigente resolve o tomador pelo pagador da venda a pessoa ou pela empresa contratante. A identidade do vacinado continua vinculada ao registro clínico.

### Preços, duplicidade e alçada

- O servidor escolhe a tabela vigente da unidade ou da rede, ou o contrato válido da empresa. Um item sem preço não vira cortesia. O desconto do item incide sobre o bruto. O desconto geral incide sobre o subtotal e é rateado pelo maior resto em centavos. A alçada compara valores inteiros sem arredondar o percentual antes da decisão.
- Confirmação e aprovação conferem versão, pessoas, preço, contrato, composição, termo, direitos, origem de agenda e disponibilidade imediata. Quem criou, editou ou solicitou continua impedido de aprovar o próprio pedido. Uma falha na confirmação desfaz os efeitos da transação, inclusive numeração, direitos, vínculos e eventual decisão de aprovação.
- A origem explícita exige uma dose por item importado, do mesmo paciente, unidade e vacina, ainda em aberto e sem direito vinculado. Para uso imediato, a chegada ou atendimento deve ser de hoje. Uma remarcação, venda concorrente ou alteração incompatível exige nova conferência. O bloqueio transacional da agenda e do item protege inclusive pedidos de desconto.
- O servidor recusa revender um pacote igual ainda em aberto, vender para uso imediato quando já existe direito válido da vacina ou cobrar uma dose da agenda com direito pendente aplicável. Uma dose avulsa futura pode ser um reforço distinto. A interface destaca direitos e pede conferência adicional antes de prosseguir nesse caso.

### Disponibilidade e concorrência

A leitura agrupa os lotes por apresentação e vacina em uma transação com retrato consistente. O físico inclui os registros pendentes de cadastro. Itens em trânsito só aparecem como previsão de entrada. A separação entre disponível, reservado, bloqueado, quarentena e vencido reutiliza `splitDoses` da Central de Estoque. O recálculo inclui sobras vencidas de frascos abertos e recolhimentos ativos por vacina ou fabricante. Uma dose aparece em uma única parcela do físico.

A quantidade que pode ser prometida agora é `max(0, disponível − compromissos imediatos sem reserva) + reservas elegíveis do próprio atendimento`. A reserva própria já está incluída no total reservado. A aplicação, o cancelamento, a reserva efetiva e a remarcação para um dia futuro retiram aquela dose do cálculo de compromissos imediatos. O dia segue o fuso da unidade.

A trava transacional de numeração da unidade serializa as confirmações e também protege a validação de uma troca para uso imediato. A confirmação confere o estoque novamente após o vínculo com a agenda, descontando os compromissos anteriores. Uma reserva vinculada com lote vencido ou recolhido exige conferência. A busca de encaixes automáticos usa um conjunto de pares de paciente e vacina por venda, inclusive quando um pacote produz vários direitos.

A previsão sem agendamento não separa lote e expira na virada do dia. A agenda e a sala continuam responsáveis pela reserva e pela conferência física. Alterações sanitárias posteriores podem tornar um lote indisponível. A equipe deve usar a agenda e os processos de reconciliação, bloqueio, inventário ou retificação quando necessário. A venda não pode criar uma entrada fictícia para permitir uma baixa.

## Implantação reversível

A migração `20261217130000_m05_venda_por_agendamento` acrescenta `sale_items.source_appointment_item_id` opcional, chave estrangeira na mesma rede, restrição de dose unitária identificada e índice parcial. Nenhuma venda anterior é preenchida ou renumerada. A ligação efetiva continua em `appointment_items.entitlement_id`. O encerramento da rede considera o ciclo de chaves entre itens de agenda, aplicações, direitos e itens de venda.

1. Aplicar a migração em ambiente isolado e conferir saldos e vínculos com a versão anterior. Manter `SALES_DESK_UNITS` vazio na API e na web enquanto não houver liberação.
2. Habilitar as mesmas unidades por UUID separado por vírgula nos dois serviços. O valor `*` habilita todas. A chave de ativação não concede permissões.
3. Para voltar à tela anterior, retirar a unidade nos dois serviços e manter as migrações. Rascunhos importados continuam podendo preservar o vínculo existente. A confirmação segue conferindo origens já gravadas. Operações confirmadas ficam disponíveis para consulta, pagamento e continuidade clínica.
4. Manter os registros novos e comparar o razão, reservas, direitos, recebimentos, faturas, documentos e eventos oficiais. Nunca apagar a coluna para desativar a interface.

A exportação de encerramento conserva a origem da venda, o prazo da RNDS, a decisão fiscal e o contexto clínico no lacre. A hora da última tentativa de envio é transitória. O contexto cifrado somente é aberto para o arquivo AES da rede após conferir o paciente e o identificador da aplicação.

## Evidência automatizada

| Arquivo | Cenários |
| --- | --- |
| `apps/api/src/modules/sales/sale-availability.test.ts` | Ativação, virada do ano em Maceió, identidade do item de agenda e 936 combinações de saldo físico |
| `apps/api/test/commerce/sale-context.e2e.test.ts` | Perfil e unidade, rascunho, concorrência na última dose, cancelamento, idempotência, reserva própria, agenda futura, reversão, aprovação com saldo alterado, pacote, outra unidade e 12 doses físicas pendentes |
| `apps/api/test/commerce/sale-family.e2e.test.ts` | Dois dependentes e dois lotes, devolução de um reforço após aplicações, retificação clínica independente e cancelamento sem afetar outra reserva |
| `apps/api/test/appointments/appointments.e2e.test.ts` | Fluxo de chegada, FEFO, reserva, remarcação, liberação e aplicação |
| `apps/api/src/scripts/platform/tenant-export/export-catalog.test.ts` | Recusa de abertura de contexto clínico associado a outra rede, paciente ou aplicação |
| `apps/api/test/platform/tenant-purge.e2e.test.ts` | Cobertura das migrações, ordem de chaves e proteção do lacre |

Os testes usam dados sintéticos. Os resultados integrados e os limites de homologação pertencem ao relatório da entrega.

## Conferência sintética da família

O teste integrou a recepção, o caixa, a sala e os emissores simulados com um responsável, dois dependentes e três doses de R$ 150,00. O lote mais próximo do vencimento tinha uma dose. O outro tinha vinte, das quais onze já estavam bloqueadas.

| Etapa | Saldo do caixa | Físico do lote mais próximo | Físico do outro lote | Registros |
| --- | --- | --- | --- | --- |
| Pagamento integral | R$ 450,00 | 1 | 20 | Uma obrigação fiscal para o pagador, nenhuma aplicação |
| Uma aplicação por dependente | R$ 450,00 | 0 | 19 | Duas saídas e dois registros de vacinação simulados |
| Devolução do reforço futuro | R$ 300,00 | 0 | 19 | Duas aplicações preservadas, direito futuro cancelado |
| Retificação clínica com descarte | R$ 300,00 | 0 | 19 | Uma aplicação ativa, uma retificada e cancelamento oficial em fila de teste |

A nota simulada autorizada preservou o identificador e o retrato fiscal. Uma diferença posterior entre a obrigação documentada e a venda ajustada demanda revisão fiscal. A devolução não autoriza emitir outra nota automaticamente.

O segundo teste de família confirmou que cancelar uma venda reservada antes do uso mantém a reserva de outro atendimento. O físico permaneceu em 20 doses e as reservas passaram de duas para uma. Os dois testes conferiram as consultas de divergência do estoque, das reservas e do financeiro.
