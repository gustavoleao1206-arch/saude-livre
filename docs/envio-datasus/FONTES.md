# Envio ao DATASUS: fontes oficiais lidas

Tudo foi baixado e lido em 22/12/2026, entre 22h10 e 23h50 (Maceió), sem senha, sem certificado e sem enviar nada. Os arquivos ficaram fora do
repositório. Nenhum programa oficial foi executado. O guia RIA e o guia base são CC0-1.0; do pacote RIA, o CRM guarda só um recorte dos perfis e das
tabelas (`ria-profile.data.ts` e `rnds-terminology.ts`).

## 1. O que vale quando duas fontes divergem

1. O guia novo (`fhir.saude.gov.br`, pacotes 1.0.0 de dezembro de 2026).
2. As notas técnicas e a portaria.
3. O portal de serviços e o manual RIA-R 1.9, para o que o guia novo não diz: endereços por estado, credenciamento, limite de substituição.
4. O guia antigo (`rnds-guia`) e o Simplifier, só para conferir.

| Divergência achada | Valeu |
|---|---|
| Endereço de homologação: `ehr-services.hmg…` (guia antigo) e `ehr-services-hmg…` (guia novo e aviso de 09/07/2024) | `ehr-services-hmg.saude.gov.br` |
| Validade do token: "30 minutos" no texto e `expires_in: 1800000` na resposta | Milissegundos, com limite de 30 minutos |
| `Immunization.recorded` aparece em exemplos antigos; no perfil 3.0 é proibido (máximo 0) | Não vai no documento |
| Lote: opcional no perfil e obrigatório no modelo de informação | Obrigatório |
| CNS do profissional: opcional no modelo antigo; exigido no `Authorization` e na NT 115/2024 | Obrigatório |

## 2. Guia do RIA (o principal)

Pacote `br.gov.saude.ria.fhir` **1.0.0**, gerado em 15/12/2026, versão inicial de 10/06/2026, FHIR 4.0.1.

| Fonte | O que foi lido | Regras aplicadas |
|---|---|---|
| <https://fhir.saude.gov.br/ria/pt-BR/index.html> | Inteira | RIA-C descontinuado: só o RIA-R |
| <https://fhir.saude.gov.br/ria/pt-BR/downloads.html> | Página e os sete arquivos | Ver a lista abaixo |
| <https://fhir.saude.gov.br/ria/pt-BR/credenciamento.html> | Inteira | Credencial por estado e por CNES autorizado |
| <https://fhir.saude.gov.br/ria/pt-BR/integracao.html> | Inteira e o PDF anexo de erros | Token, envio, consulta, exclusão, cabeçalhos |
| <https://fhir.saude.gov.br/ria/pt-BR/miRiar.html> | Inteira | Obrigatoriedade e regras de negócio de cada campo |
| <https://fhir.saude.gov.br/ria/pt-BR/mcRiar.html> | Inteira | Caminho FHIR de cada campo |
| <https://fhir.saude.gov.br/ria/pt-BR/artifacts.html> | Índice e os perfis, extensões e tabelas do pacote | Recorte dos perfis e versões das tabelas |
| <https://fhir.saude.gov.br/ria/pt-BR/exemplos.html> | Todos os exemplos | Comparados, campo a campo, com o documento que o CRM monta |

Arquivos (SHA-256):

- `package.tgz`: `38c8762ecf496e7208654a8f8f4248180d01ee80063786997ae9b011913eb5e0`
- `definitions.json.zip`: `33051270d34774fbf2c1579e0951b8b0589ce07e9019d882b6c1ba36d9350391`
- `definitions.xml.zip`: `3974ed1523c4a5c714a79efce6a6e804b4d04ab1a87a2d0d755861f71d754a6d`
- `definitions.ttl.zip`: `9a021565e217a8163b7370219c1ddec5dfe439a915cbea6cc4a02b82e221f6ce`
- `examples.json.zip`: `acd33c459ca236e11039f3609255f9d8c2311a4232a543e17f60a548f64f729b`
- `examples.xml.zip`: `53f63ddc0f1e4cb259e3ac5eb5a50b00c6c0ded27fad86cc20ee302b32d32159`
- `examples.ttl.zip`: `b8a6f3774d0a609442421ad64da624822d2f1bbf83769198348830df73473729`

Os formatos XML e TTL trazem o mesmo conteúdo do JSON: foram abertos e comparados pela lista de artefatos, e a leitura campo a campo foi a do JSON.

## 3. Guia base da RNDS

<https://fhir.saude.gov.br/pt-BR/index.html>, pacote `br.gov.saude.rnds.fhir` **1.0.0**, 17/12/2026
(`package.tgz`: `9ecfb5e74f206b269e923b1e1c8fa482fc7d957812d02b6a8cf4b992dbc69b8c`). Regras: descrição dos serviços (`CapabilityStatement`) e a tabela
oficial de erros `RNDSErros` 1.0.0, com 251 códigos, traduzida em `rnds-errors.ts`.

## 4. Portal de Serviços do DATASUS

<https://servicos-datasus.saude.gov.br/> e a página do RIA, <https://servicos-datasus.saude.gov.br/detalhe/urB3hXWTee>, abertas no navegador, sem login: texto,
perguntas frequentes, avisos e todos os anexos.

| Anexo | Versão | Lido | SHA-256 (início) |
|---|---|---|---|
| [Manual RIA-R](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/5d805cb4e448abf2c77b3b8d83d99a5f_7lxm4h2lj.pdf) | 1.9, 51 páginas | Inteiro | `852de74ee3b56214` |
| [NT 9/2021-CGISD/DATASUS](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/41b584dd20ffe3983ae66a30739d1202_ihesme7ne.pdf) | 19/04/2021 | Inteira | `42546b86027e87e6` |
| [Manual de credenciais](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/7ea3d3ee17db6f10ed3b65e7ff3d23a9_9zm7vvlqr.pdf) | sem versão, 46 páginas | Inteiro | `8e7d82999229c6f2` |
| [Manual do token (Postman)](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/e6dd6fd5d89dc61adf01914c1c2f8b86_gzw18xmcf.pdf) | 1.0 | Objetivo, certificado, segurança e erros | `97dbd8cbe409583c` |
| [Mensagens de erro](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/fcb00110e9ddb2819d3f331296ee7417_yohh3azid.pdf) | v3 | Inteiro | `7a868b683722ee3c` |
| [Modelo de informação](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/cca904834070a24236ee2f4e4a826004_60v10uc4y.xlsx) | sem versão | Inteiro | `1d67d8ad99ae94d3` |
| [Exemplo RIA-R](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/3ac3e50d635776aa020b0c1d10b13df1_ed2xp3zmk.json) e [RIA-C](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/b55c771bc26c5c7993558b1e8ea25c11_o4t510pph.json) | sem versão | Inteiros; o RIA-C só para comparar | `0ef5cec4f965ec10` |
| [Coleção Postman do RIA-R](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/2d46c12018b2aca4244549a55f6b9cf1_52be5pk6q.json) e [do RIA-C](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/40199f35a548dbeccd36f945021eff99_jp5jwtnxw) | sem versão | Chamadas do RIA-R; a do RIA-C, só a lista | `9bbedc5ded8dc4df` |
| [Planilha de CNES filhos](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/abad4e9f034f1ff57115e4e483bbcf4a_0spipu0fy.xlsx) | sem versão | Inteira | `a17d1a9f9c9b248d` |
| [Projeto do token](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/cd7bd28141176c74bb45f52c5a828059_i14j03ibb.zip) | sem versão | Só a lista de arquivos; não executado | `652d5699d67f4580` |
| [Definições do validador local](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/1a93f1f1c87e9b51d4e7421d6987a144_0wbhq9tu8) | 13/05/2025 | Comparadas com o pacote 1.0.0 | `b251c790eb0f1a00` |
| [Validador local](https://servicos-datasus.saude.gov.br/assets/data/SOA-RNDS_ValidadorLocal_Aplicativo.zip) | sem versão | Só a lista de arquivos; é um programa em Java 8, para o integrador rodar na homologação | `c39777b051ca459d` |

Avisos do portal que viraram regra: 09/07/2024 (endereço de homologação), 11/09/2024, 18/07/2025 (Especialidade do Prescritor, só na estratégia
Especial), 02/02/2026 (dose "0"/"00" e imunobiológico inativo só em transcrição de caderneta) e "CPF como identificador prioritário nos registros da RNDS".

## 5. Regras do PNI

<https://www.gov.br/saude/pt-br/composicao/svsa/pni/regras-para-registros-vacinais> e as três páginas ligadas. Edições de 27/11/2026:

- Regras de entrada, edição 5: `73d2d7ce5cf87bd2ec60af155a4c2a98b5edfa482185a55a1f005d20fefe4ec7`
- Regras de nomenclatura, edição 4: `247f7eed3bb79a1620067a15251bceca358e1822524e8c6cdeddb39ae7ca4372`
- Atualização das regras, edição 5: `04d9f27f3924007257e5bbd146ee538f3f2982f538d28a9fd6c74728b22be183`

As edições anteriores (entrada 1 a 4, nomenclatura 1 a 3, atualização 2 a 4) foram baixadas para ver o que mudou. Regras aplicadas: estratégia 8 (Serviço
Privado) só para estabelecimento fora da administração pública, e as doses que ela admite para cada um dos 39 imunobiológicos (`rnds-private-doses.ts`).
A planilha de cobertura vacinal também foi baixada; é de indicador, e não muda o envio.

## 6. Normas

| Fonte | Regra aplicada |
|---|---|
| [Portaria GM/MS 5.663/2024](https://bvsms.saude.gov.br/bvs/saudelegis/gm/2024/prt5663_04_11_2024.html), art. 312-A | Guardar o retorno, o identificador e a situação; 24 horas com conectividade e 15 dias sem |
| Nota Técnica 115/2024-DPNI | Só a RNDS recebe a dose; conferir CPF ou CNS do paciente e o CNS do vacinador; guardar o histórico da integração |
| [Nota Técnica 26/2025-DPNI](https://www.gov.br/saude/pt-br/centrais-de-conteudo/publicacoes/notas-tecnicas/2025/nota-tecnica-no-26-2025-dpni-svsa-ms.pdf) (mpox) | Lida só no que toca o registro; não muda o serviço privado |

Uma busca na internet não achou portaria federal de 2025 ou 2026 que mude os prazos do serviço privado. Isso não prova que não exista: o responsável
técnico deve confirmar antes de ligar em produção.

## 7. Os PDFs do pedido e os outros portais

| Fonte | Uso |
|---|---|
| [Manual da API do e-SUS Notifica](https://datasus.saude.gov.br/wp-content/uploads/2022/02/Manual-de-Utilizacao-da-API-e-Sus-Notifica.pdf) e [dicionário](https://datasus.saude.gov.br/wp-content/uploads/2021/10/Dicionario-de-dados_API-E-SUS-Notifica_08_10_21-1-1.pdf) | É de notificação de casos. Serviu para separar os fluxos: nenhuma dose vai para lá |
| [Manual do barramento de Minas Gerais](https://www.saude.mg.gov.br/wp-content/uploads/2025/11/RNDS-Manual-Integracao-Barramento_vSite.pdf) | Vale só para Minas. As duas unidades ficam em Alagoas |
| [Manual RIA-C](https://mobileapps-prd.saude.gov.br/portal-servicos/files/f3bd659c8c8ae3ee966e575fde27eb58/3f5295a547248795b5ee7fc3361f0b15_uf6mvk0j6.pdf) | Descontinuado. Só para comparar |
| [Catálogo de interoperabilidade](https://datasus.saude.gov.br/interoperabilidade-catalogo-de-servicos/) | Nada novo para vacina |
| [Guia antigo da RNDS](https://rnds-guia.saude.gov.br/) | 18 páginas: gestor, certificado, identificador do solicitante, autenticação, erros, homologação, ambientes e RIA-R |
| [Projeto da RNDS no Simplifier](https://simplifier.net/redenacionaldedadosemsaude) | A página abre. Baixar o pacote pede cadastro: não usado, porque o guia oficial novo traz os mesmos perfis |

## 8. O que não abriu ou não pôde ser lido

- `definitions.json.zip` e `examples.json.zip` do guia **base**: o servidor devolve a página de "não encontrado" (erro 404). O `package.tgz` do mesmo guia
  abriu e traz as definições.
- Algumas páginas soltas do guia base recusam leitura automática. Não houve tentativa de contornar; o conteúdo veio do pacote.
- "Como checar se os dados do RIA constam", no portal: o título aparece e o texto não carregou.
- "Colocar em produção", no guia antigo: a página existe e está vazia.
- A área logada do portal (gov.br): não acessada. É do gestor.
