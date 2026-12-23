# ADR-0075 — Envio ao DATASUS: a tela da matriz

- **Situação:** construída a pedido do proprietário e junta na `develop` em 23/12/2026, com o OK dele. Entra **desligada**. Publicação autorizada em 23/12 ("Pode publicar"); ligar é outro OK.
- **Apoia-se em:** ADR-0066 (envio por unidade e tela da T-0103), ADR-0068 (Central de Vacinação), ADR-0072 (correção como retificação e prazo no sino).
- **Contratos e migração:** nenhum. Só a interface muda.
- **Nada foi transmitido à RNDS**, nem à homologação, e o envio continua desligado em produção.

## 1. O pedido

Uma tela mais clara para o Envio ao DATASUS, com a operação centralizada na matriz e a filial exatamente como está. A especificação proíbe mexer em banco, API,
fila, transmissão, autorização, confirmação, retificação, exclusão e reenvio.

## 2. O que "centralizar na matriz" quer dizer

**O envio técnico é por unidade, e continua assim.** Cada unidade tem o próprio CNES, a própria credencial e o próprio certificado A1 (`rnds_unit_settings`, ADR-0066),
e cada dose sai pela unidade que a aplicou. Não existe hoje uma credencial da matriz que envie doses da filial.

Por isso a centralização aqui é **de apresentação**: a matriz aparece como responsável pela operação, com a fila, o diagnóstico e a configuração dela. A tela não simula o
que não existe: na configuração, está escrito que a credencial vale só para as doses daquela unidade.

**O que falta decidir, se a ideia for centralizar de verdade:** se uma credencial da matriz pode enviar doses aplicadas na filial. Depende do DATASUS (credencial por CNPJ
ou com a filial como "filho"), do responsável técnico e do proprietário, e pede mudança na API. A recomendação registrada em `PENDENCIAS.md` continua: uma por CNPJ.

## 3. Quem vê a tela

- **Chave própria:** `OFFICIAL_RECORDS_MATRIX_UNITS` (ids separados por vírgula, ou `*`), vazia por padrão. A `OFFICIAL_RECORDS_REDESIGN_UNITS` já está ligada nas duas
  unidades e não podia servir de chave.
- **Duas condições juntas:** a unidade ativa está na chave **e** é matriz. A segunda usa `cnpjEstablishment` sobre o CNPJ da unidade, a mesma função do selo "Matriz" do menu.
  Com `*`, a filial continua na tela dela. Nunca vale o nome nem a posição na lista.
- **Decidido no servidor,** a partir da sessão. Ao navegador vão só os ids. Sem unidade ativa, ou com uma que o servidor não reconheceu, vale a tela de sempre.
- **É só apresentação.** A chave não toca em `RNDS_PROVIDER`, `RNDS_ENVIRONMENT` nem `RNDS_PRODUCTION_ENABLED`, e não é barreira de segurança: a autorização é da API, como antes.
- **A tela anterior fica a um clique,** nesta aba, para a pessoa e a unidade.

**Limite conhecido:** o sistema não guarda um campo "matriz"; ele deduz do CNPJ (`0001`). Uma rede com duas empresas teria duas matrizes. Por isso a chave por id é a que
vale na prática, e o `*` serve para testes.

## 4. O que a tela pode afirmar

| Afirmação | Só aparece quando |
|---|---|
| "Envio ativo" | Ambiente de produção, canal pronto **e** uma confirmação oficial recebida |
| "Envio ligado, ainda sem confirmação oficial" | Produção e canal pronto, sem nenhuma confirmação |
| "Última confirmação oficial" | O ambiente é a produção. Na homologação, "Último aceite de teste" |
| "Ver confirmação" e o identificador da RNDS | A dose está confirmada em produção |
| "Falha na conexão" | Houve um teste e ele falhou. Sem teste, "Ainda não testada" |
| Um número nos cartões | Ele foi lido. Carregando, o lugar fica reservado; na falha, "—" ou o número anterior marcado como desatualizado |

- **A hora da leitura nunca é apresentada como hora de aceite.**
- **Uma falha de leitura fica à vista até uma leitura dar certo.** Os dados anteriores continuam, com a hora deles. Quem perdeu o acesso não continua vendo o que já tinha lido.
- **Pendência de configuração não é dose.** Sete apresentações sem código oficial aparecem no diagnóstico, e os cartões continuam em zero.
- **O diagnóstico separa** o que a equipe resolve do que depende do servidor. O texto do motivo é o que veio da API.

## 5. A origem da aplicação

"Origem da aplicação › Todas as unidades" é um filtro secundário, para quem já tem `applications.read` na rede. Muda as linhas e os totais. Não muda a unidade ativa, a
situação do envio (que continua sendo a da matriz, numa segunda consulta), a credencial, o destino nem as permissões. Com ela ligada, as ações em lote somem, e o atalho para a
configuração não aparece nas doses da filial, porque a configuração desta tela é a da matriz.

## 6. O que foi reaproveitado

- **A fachada, o painel, as ações, os diálogos e a credencial** são os da T-0103. As mesmas travas, o mesmo motivo, a mesma confirmação, a mesma proteção contra o clique duplo.
- **Dois arquivos da T-0103 ganharam uma abertura,** sem mudar para quem não a usa: o painel aceita um texto extra (`explain`), e a área da credencial virou um componente que
  aceita os motivos junto do controle.
- **Os filtros usam os mesmos nomes no endereço.** O sino, a Central e os atalhos salvos continuam valendo. No endereço só vão códigos e ids: o texto da busca fica na memória
  da página.
- **O CSS da tabela não mudou.** Entre 44 e 62 rem de área útil (o menu aberto em 1.070 px), o prazo desce para baixo da situação, num estilo local.

## 7. Limitações

1. **A lista não traz a última tentativa,** só o prazo e a próxima. A última aparece no painel. Trazê-la pede mudança no contrato.
2. **O atalho do catálogo é próximo, não igual, ao diagnóstico.** O diagnóstico conta o saldo físico e os códigos antigos; o filtro do catálogo, as doses liberadas. A tela avisa.
3. **Sem ambiente liberado, a API não diz de onde veio o último aceite guardado.** A tela mostra "sem ambiente informado", em vez de chamá-lo de oficial.

## 8. Alternativas descartadas

- **Reusar `OFFICIAL_RECORDS_REDESIGN_UNITS`:** mudaria a filial no dia da publicação.
- **Acrescentar condições dentro da tela da T-0103:** a filial passaria a depender de código novo. Telas separadas permitem provar que a dela não mudou.
- **Mostrar a fila da filial como se fosse da matriz:** esconderia quem responde pela dose e com qual CNES ela sai.
- **Botão "Enviar agora":** o envio é automático. O botão sugeriria que dá para vencer um bloqueio insistindo.
