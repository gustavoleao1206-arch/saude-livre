# Envio ao DATASUS: mapa de campos do RIA-R

Do cadastro do CRM ao documento oficial. Perfis do pacote `br.gov.saude.ria.fhir` 1.0.0. O código que monta é
`apps/api/src/modules/official-records/ria-bundle.ts`; o que confere, `ria-profile.ts`.

**Regra geral:** sem correspondência exata, o campo fica pendente e a tela diz o que falta. O sistema nunca escolhe um código parecido.

## 1. Pacote (`Bundle`)

| Dado no CRM | Caminho FHIR | Tipo | Obrigatório | Regra |
|---|---|---|---|---|
| Identificador do solicitante da unidade | `Bundle.identifier.system` | URI | Sim | `…/NamingSystem/BRRNDS-` seguido do identificador dado no credenciamento |
| Id da aplicação | `Bundle.identifier.value` | Texto | Sim | O mesmo no registro, na retificação e na consulta. Na correção feita na Central, é o da aplicação original. É o que impede a dose dupla |
| (fixo) | `Bundle.type` | Código | Sim | `document` |
| Hora em que o documento foi montado | `Bundle.timestamp`, `Bundle.meta.lastUpdated` | Data e hora | Sim | Com a diferença do fuso da unidade |
| (fixo) | `Bundle.entry` | Lista | Sim | `Composition` e `Immunization`, nesta ordem |

## 2. Documento (`Composition`, perfil BRRegistroImunobiologicoAdministradoRotina-2.0)

| Dado no CRM | Caminho FHIR | Tipo | Obrigatório | Terminologia | Regra | Se faltar |
|---|---|---|---|---|---|---|
| (fixo) | `status` | Código | Sim | | `final` | |
| (fixo) | `type` | Código | Sim | BRTipoDocumento | `RIA` | |
| CPF do paciente ou, sem ele, CNS | `subject.identifier` | Identificador | Sim | BRIndividuo-1.0 | De quem recebeu a dose, nunca do responsável. Dígitos conferidos. CPF primeiro, como a RNDS pede | "Falta o CPF ou o CNS do paciente" abre a ficha |
| Hora do registro no CRM | `date` | Data e hora | Sim | | Não é a data da aplicação. Na retificação, a hora da decisão | |
| CNES da unidade que aplicou | `author.identifier` | Identificador | Sim | BREstabelecimentoSaude-1.0 | Sete dígitos; igual ao CNES autorizado na credencial. Nunca o da unidade que vendeu | "Falta o CNES da unidade" abre a unidade |
| (fixo) | `title` | Texto | Sim | | `Registro de Imunobiologico Administrado na Rotina`, sem acento, como no perfil | |
| Id do documento aceito | `relatesTo.targetReference` | Referência | Só na retificação | | `code: replaces`; uma vez por documento | |
| (fixo) | `section.entry` | Referência | Sim | | Aponta para a `Immunization` | |

## 3. Aplicação (`Immunization`, perfil BRImunobiologicoAdministrado-3.0)

| Dado no CRM | Caminho FHIR | Tipo | Obrigatório | Terminologia | Regra | Se faltar |
|---|---|---|---|---|---|---|
| Grupo de atendimento | `extension(BRGrupoAtendimento)` | Código | Sim | BRGrupoAtendimento | Escolhido no registro da aplicação | Abre o contexto do registro |
| Condição maternal | `extension(BRCondicaoMaternal)` | Código | Sim | BRCondicaoMaternal | Escolhida no registro da aplicação | Abre o contexto do registro |
| Contato com hanseníase | `extension(BRContatoHanseniase)` | Sim ou não | Só na BCG (15) | | Pergunta à parte; nunca presumida | Abre o contexto do registro |
| (fixo) | `status` | Código | Sim | | `completed` | |
| Código da vacina, ou o da apresentação | `vaccineCode` | Código | Sim | BRImunobiologico | O da apresentação vence quando existe. Inativo não passa | "A vacina está sem um código ativo do SI-PNI" abre o catálogo, no código |
| CPF ou CNS do paciente | `patient.identifier` | Identificador | Sim | BRIndividuo-1.0 | O mesmo do documento | |
| Data da aplicação | `occurrenceDateTime` | Data | Sim | | O dia no fuso da unidade; nunca futura | |
| (proibido) | `recorded` | | Não vai | | Máximo 0 no perfil | |
| (fixo) | `primarySource` | Sim ou não | Sim | | Verdadeiro: a clínica aplicou | |
| Fabricante da apresentação | `manufacturer.identifier` | Identificador | Sim | BRFabricantePNI | Código, não nome | "Falta o código do fabricante" abre o catálogo |
| Lote usado | `lotNumber` | Texto | Sim no CRM | | O lote que saiu do estoque na aplicação | Vem sempre preenchido |
| Validade do lote | `expirationDate` | Data | Não | | Do cadastro do lote | |
| Local da aplicação | `site` | Código | Sim | BRLocalAplicacao | Só os locais que o CRM oferece | |
| Via | `route` | Código | Sim | BRViaAdministracao | Só as vias que o CRM oferece | |
| CNS de quem aplicou | `performer.actor` | Referência | Sim | | `Practitioner/` e o CNS. Vai também no cabeçalho `Authorization` | "Falta o CNS do aplicador" abre o registro profissional |
| (fixo) | `protocolApplied.extension(BREstrategiaVacinacao-1.0)` | Código | Sim | BREstrategiaVacinacao | `8`, Serviço Privado | |
| Dose | `protocolApplied.doseNumberString` | Código | Sim | BRDose | Mesmo significado **e** admitida pelo PNI para aquela vacina no Serviço Privado | "A tabela do PNI não tem um código para esta dose": o responsável técnico confere |

## 4. O que o CRM não envia, e por quê

| Campo oficial | Motivo |
|---|---|
| `Condition` (diagnóstico) e CBO do prescritor | Obrigatórios só na estratégia Especial, que o serviço privado não usa |
| `reportOrigin` e país | Só na transcrição de caderneta. Dose de outro serviço nunca é enviada como se fosse da clínica |
| Pesquisa clínica (número do protocolo na Anvisa) | A clínica não aplica dose de pesquisa |
| Reação adversa, observações | Não fazem parte do RIA-R. Ficam no CRM |

## 5. Cabeçalhos e respostas

| Chamada | Cabeçalho ou resposta | Regra |
|---|---|---|
| `GET /api/token` | Certificado A1 do CNPJ da unidade | O token é reaproveitado até perto de vencer e nunca é gravado |
| Todas as outras | `X-Authorization-Server: Bearer …`, `Authorization: <CNS>` | O CNS é o de quem aplicou a dose. O teste de conexão usa só o token e lê a descrição do serviço (`metadata`) |
| `POST /api/fhir/r4/Bundle` | 201 e `Location` | O fim do `Location` é o identificador oficial. Sem ele, "Em conferência" |
| `GET …/identifier?system=…&value=…&docType=RIA` | Lista de documentos | `final` único confirma; vazia duas vezes, com 10 minutos entre elas, autoriza nova tentativa; mais de um pede uma pessoa. Usa o identificador do solicitante com que a dose saiu |
| `DELETE …/Bundle/{id}` | 204, ou 410 se já foi excluído | Só depois da decisão de uma pessoa |
| Qualquer envio | 429 | Nada foi gravado: a unidade inteira espera o `Retry-After` |
| Qualquer envio | 5xx, 408, 409, queda ou tempo esgotado | "Em conferência": consulta antes de repetir |

## 6. Doses do CRM e códigos oficiais

| No CRM | BRDose |
|---|---|
| 1ª a 5ª dose | 1 a 5 |
| Reforço | 38 ("Reforço") ou 6 ("1º Reforço"), o que o PNI admitir para a vacina |
| 2º reforço | 7 |
| Dose única | 9 |
| Dose anual e anticorpo monoclonal | **Sem código igual: decisão do responsável técnico** (`PENDENCIAS.md`) |

A lista de doses admitidas por vacina está em `packages/contracts/src/rnds-private-doses.ts`.
