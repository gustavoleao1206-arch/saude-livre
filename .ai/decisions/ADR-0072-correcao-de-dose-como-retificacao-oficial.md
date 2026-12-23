# ADR-0072 — DATASUS: a correção de uma dose vai como retificação oficial, e o prazo aparece no sino

- **Situação:** construída em 23/12/2026, na branch `feature/claude-datasus-correcao`. Não integrada nem publicada. O envio continua **desligado** em
  produção, e nada foi transmitido à RNDS, nem à homologação.
- **Completa:** ADR-0066 (Envio ao DATASUS), ADR-0068 (Central de Vacinação) e ADR-0025 (central de avisos).
- **Contratos:** 0.95.0. **Migrações:** `20261227090000_m08_correcao_como_retificacao` e `20261227100000_m14c_avisos_prazo_datasus`, só de acréscimo.

## 1. O que faltava

1. "Corrigir registro", na Central, cria outra aplicação ligada à original (`rectifies_id`). Se a original já estava na RNDS, abria-se um pedido de exclusão
   para ela, e a nova ficava parada em "Espera o registro anterior", à espera de uma pessoa.
   O caminho oficial para lote, dose, via, local ou data errados é outro: a **substituição** (`Composition.relatesTo` com `replaces`), com o mesmo
   identificador local e o identificador anterior da RNDS. A exclusão é só para pessoa errada ou registro duplicado (NT 9/2021).
2. O prazo oficial só aparecia para quem abrisse a tela do envio.

## 2. A correção como retificação

- **Quem continua o registro.** A linha da aplicação corrigida na fila guarda `corrects_application_id`: a aplicação que criou o registro na RNDS e lhe deu o
  identificador local. A correção de uma correção aponta sempre para a original, nunca para a do meio.
- **O tipo da linha não muda** (`register`). O que ela substitui (`replaces_external_id`) é escolhido só na hora de sair, porque a original pode mudar de
  situação enquanto a correção espera. Saiu com resultado incerto: a escolha fica presa até a consulta responder.
- **Em que pé está o registro original**, numa expressão só, usada pela fila, pela lista e pela contagem:

  | Situação da original na RNDS | O que acontece com a correção |
  |---|---|
  | Aceita, nunca substituída | Sai como a retificação dela, uma vez |
  | Saindo agora, ou com resultado incerto | Espera a resposta. Só a consulta responde |
  | Já substituída uma vez | Não sai. Uma pessoa decide |
  | Não chegou, foi recusada ou foi excluída | É um registro novo, com o próprio identificador |

- **Cada caso da correção:**

  | A dose corrigida | Resultado |
  |---|---|
  | Ainda não enviada, ou recusada | A anterior sai da fila, e só a certa é enviada |
  | Confirmada | Uma retificação oficial, com o identificador original |
  | Em envio ou incerta | Espera a resposta da anterior, e então vira retificação ou registro novo |
  | Registrada por outra via, ou de antes do início do envio | Parada. Uma pessoa decide entre "já foi registrada" e "enviar mesmo assim" |
  | Já retificada uma vez | A versão que está na RNDS espera uma pessoa: excluir, com causa oficial, ou manter |
  | Corrigida só na hora, no mesmo dia | Nada é enviado: o registro oficial tem só a data. A única retificação da dose não é gasta |
  | Corrigida e recusada pela RNDS | "Tentar de novo" ou "Manter como está". A versão aceita continua valendo |
  | Corrigida e depois estornada | O pedido de exclusão abre sobre a versão que está na RNDS e espera uma pessoa |

- **Nenhuma exclusão remota é automática**, em nenhum desses casos.
- **Todas as versões ficam guardadas**, cada uma ligada à anterior, em `rnds_versions`. A tela mostra a sequência inteira a partir de qualquer um dos registros.
- **O banco confere as mesmas regras:** a correção só continua o registro de que nasceu; só substitui um registro aceito da mesma dose; e um índice único
  impede duas substituições do mesmo registro, também com duas filas ao mesmo tempo.
- **A dose corrigida na tela do envio** (retificar o cadastro) e a corrigida na Central gastam a mesma e única retificação. A primeira que sair vale; a outra para.
- **O prazo** da correção conta de quando ela foi feita, e não da aplicação.
- **A dose anterior ao início do envio, corrigida,** aparece como "Anterior ao início do envio" e entra na marcação em lote, como as outras de antes do início. Antes,
  ficava como "Espera o registro anterior", e o lote a pulava. Continuam uma a uma a que alguém já tinha marcado como registrada por outra via (o outro sistema
  ficou com o dado errado) e a que a correção levou para depois do início.
- **O que foi corrigido antes desta versão** não muda sozinho: continua à espera de uma pessoa.

## 3. Quem autoriza a retificação

**Decisão: a própria correção autoriza, e a tela avisa antes.** Não há segunda aprovação.

- Corrigir já exige `applications.reverse`, alguém diferente de quem aplicou, o motivo e a confirmação. É a mesma permissão de retificar na tela do envio.
- Um segundo passo deixaria o CRM certo e a RNDS errada até alguém lembrar, com o prazo correndo. Era o defeito desta entrega.
- Quem corrige precisa saber que muda também o registro nacional. A janela diz, **antes de gravar**, o que vai acontecer com o registro oficial
  (`officialEffect`), e o botão passa a "Gravar e retificar na RNDS" quando a dose já está lá.
- O autor, o motivo e a hora ficam no histórico do envio e na auditoria.

## 4. O prazo no sino

- Duas rotinas na central de avisos, ligadas por padrão: **envio fora do prazo** (crítico) e **envio perto do prazo** (atenção). O limite de "perto" é o da
  lista: 2 horas no prazo de 24 horas e 24 horas no de 15 dias.
- **Um aviso por unidade e por tipo**, com a contagem. Um por dose encheria o sino e diria de quem é.
- **Sem dado de pessoa:** nem nome, nem vacina, nem identificador de paciente ou aplicação, na mensagem, na chave ou no link.
- **Conta também a fila parada** (envio pausado, credencial vencida, acesso recusado, dado que falta) e diz "O envio da unidade está parado".
- **Não avisa** com o envio desligado na instalação ou na unidade. Pausar a unidade não esconde os prazos na tela do envio.
- **Permissão:** `applications.read` na unidade ativa. A contagem usa a mesma consulta da lista, então o número do aviso é o de linhas.
- **O link** abre a lista filtrada (`?prazo=atrasadas` ou `?prazo=perto`) e esquece a busca da visita anterior, que esconderia linhas.
- **O aviso visto volta** no dia seguinte, ou quando outra dose entra na contagem. O atraso não some do sino só porque alguém o abriu uma vez.

## 5. Alternativas descartadas

- **Gravar a retificação como linha `replace` da aplicação original:** a original está estornada no CRM, e a fila não envia dose estornada. O conteúdo certo é o
  da aplicação nova.
- **Escolher o registro substituído ao gravar a correção:** a resposta da original pode chegar entre a gravação e o envio, e o identificador estaria vencido.
- **Guardar os avisos numa tabela:** o ADR-0025 já descartou. O aviso é calculado na leitura e some quando a causa acaba.

## 6. Limites conhecidos

- A RNDS aceita uma substituição por documento. Da segunda correção em diante, a decisão é de uma pessoa, e a pergunta ao DATASUS continua aberta
  (`docs/envio-datasus/ROTEIRO-INTEGRADOR.md`, passo 3).
- Depois de "Manter como está" numa correção recusada, a tela do envio não oferece "Retificar" sobre ela. O caminho é corrigir de novo na Central.
- A tela anterior do envio não tem o filtro "perto do prazo": o aviso abre a lista inteira. O de atraso abre filtrado nas duas.
- Tudo foi provado com a RNDS de mentira dos testes. A substituição real só se confirma na homologação (casos 8, 9, 12, 14 e 15 do roteiro do integrador).
