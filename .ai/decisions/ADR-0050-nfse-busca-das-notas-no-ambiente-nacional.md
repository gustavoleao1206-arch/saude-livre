# ADR-0050 — NFS-e: busca das notas emitidas e recebidas no Ambiente Nacional (ADN)

- **Situação:** aceita (18/12/2026).
- **Amplia:** ADR-0020 (certificado A1 e APIs nacionais) e ADR-0049 (canal de emissão por CNPJ). Não muda a emissão.
- **Pedido do proprietário (18/12/2026):** "Faça a integração com o NFSe da saude livre serraria buscando as notas
  emitidas e recebidas".

## 1. Decisão

O CRM busca as notas na **API de distribuição do ADN para contribuintes** (`GET /contribuintes/DFe/{NSU}`), com o
certificado A1 do CNPJ que já fica cifrado no sistema. A mesma fila traz as notas em que o CNPJ é **prestador**
(emitidas), **tomador** (recebidas) ou intermediário, e os eventos delas (cancelamento, substituição, confirmação).

É só leitura: nada é emitido, cancelado, confirmado ou rejeitado.

### Por que não o GISS Online

| Canal | Emitidas | Recebidas | Situação |
|---|---|---|---|
| ADN (nacional) | Sim | Sim | Uma API, com o A1 que o CRM já guarda |
| GISS Online (Maceió) | Sim (`ConsultarNfseServicoPrestado`) | **Não há consulta**, só importação de XML | Manual de Serviços Prestados V1.8 e de Serviços Tomados V2.5 |

O GISS fica como complemento possível, se a conferência mostrar nota de Maceió que não chega ao ADN.

## 2. O contrato da API

Fontes: Manual dos Contribuintes das APIs do ADN v1.1 (03/11/2026, oficial) e o OpenAPI "API NFS-e - ADN Contribuinte"
v1. A Swagger oficial só abre com certificado ICP-Brasil: os nomes dos campos vêm de cópias públicas dela, iguais em
quatro bibliotecas abertas. **A primeira busca real confirma.** Tudo o que depende desses nomes fica em
`national/adn-distribution.ts`.

- O NSU informado **não entra** no lote: pede-se sempre a partir do último recebido, sem somar 1. Até 50 por lote.
- A distribuição começa no NSU 1: a primeira busca traz todo o histórico que o ADN tem do CNPJ.
- Fim da fila é **HTTP 404** com `NENHUM_DOCUMENTO_LOCALIZADO` (`E2220`), não é falha.
- A recusa é decidida pelo HTTP e pela lista `Erros`, não só pelo `StatusProcessamento`.
- `cnpjConsulta` vai sempre, com o CNPJ inteiro do estabelecimento. Com a mesma raiz do certificado não precisa de
  procuração.
- O manual não publica intervalo mínimo entre consultas. Regra nossa: uma busca por hora com a fila vazia, espera
  crescente nas falhas (5, 15 e 60 minutos) e respeito ao `Retry-After`.

## 3. Como funciona

- **Ligada por CNPJ**, desligada por padrão. Liga quem configura o fiscal (`fiscal.settings.manage`).
- **Ambiente:** vem de `DATA_ENVIRONMENT`, não da tela. Com dados reais, Produção; em demonstração e desenvolvimento,
  Produção Restrita. Assim, um ambiente de teste nunca traz nota real. O ADN diz na resposta qual é o ambiente dele: se
  não for o esperado, a busca para. Não depende de `NFSE_PRODUCTION_ENABLED`, que continua travando a **emissão**.
- **Duas tabelas**, com RLS forçada: `fiscal_distribution_syncs` (por CNPJ e ambiente: ligada, último NSU, próxima
  busca, falhas) e `fiscal_distribution_documents` (uma linha por NSU: nota, evento ou documento que não pôde ser lido).
- **O último NSU só avança**, na mesma transação que grava o lote. Se a API cair no meio, recomeça do lote que faltou,
  sem repetir nem pular nota.
- **Uma busca por vez** em cada CNPJ, com reserva no banco e prazo. Vale com mais de uma API no ar.
- **Documento ilegível** não trava a fila: fica guardado cifrado, contado na tela, e a fila segue.
- **Chave da v1.02** (21/12/2026, NT 009 v1.02, item 2.17): o fim da chave traz a série da DPS e 4 caracteres com letras. Antes, a nota
  com letras na chave virava documento ilegível. Mudaram juntos o leitor e a regra do banco (`20261221160000_m13_chave_da_nfse_v1_02`).
  Um documento já guardado como ilegível continua assim: a tabela é só de inclusão.
- **Cancelada ou substituída:** vem dos eventos 101101, 105102, 105104 e 305101, mesmo que cheguem antes da nota.
- **Nota emitida pelo CRM:** reconhecida pela chave de acesso, com o atalho para a nota da venda. Nada é mudado nela.

## 4. Dados pessoais (LGPD)

- O tomador das notas emitidas é, em geral, o paciente. O XML traz o CPF, e a descrição pode dizer a vacina.
- O **XML fica cifrado** (AES-256-GCM, subchave `sl:fiscal-doc:v1`, dados associados próprios `fiscal_distribution`).
- No banco e na tela, o **CPF fica mascarado**; o nome segue a regra que já existe em `fiscal_documents`.
- A **descrição do serviço** só aparece no detalhe quando a outra parte é empresa. Com pessoa física, só no XML.
- O download do XML exige CSRF na leitura, sai com `no-store` e é auditado sem o conteúdo.
- A tela filtra por papel, situação, período e número da nota. **Não há busca por nome** na URL.
- Logs e mensagens de erro levam só códigos: o texto devolvido pelo ADN pode ter CNPJ ou CPF e não é guardado.

## 5. Permissões

| Ação | Permissão |
|---|---|
| Ver a lista, o resumo, o detalhe e baixar o XML | `fiscal.read` num vínculo de **rede** |
| Buscar agora | `fiscal.read` num vínculo de **rede** |
| Ligar ou desligar a busca do CNPJ | `fiscal.settings.manage` |

É de rede porque a nota é do CNPJ, não da unidade, e as recebidas mostram as despesas da empresa.

## 6. Riscos e limites

- **As notas de Maceió podem não estar todas no ADN.** A LC 214/2025, art. 62, obriga o município a compartilhar desde
  01/01/2026, mas não foi achada confirmação oficial do GISS de Maceió. A conferência é comparar um mês com o GISS.
- Notas anteriores à adesão do município podem não existir no ADN.
- **Primeira busca real (18/12/2026, 14h51, matriz):** a API respondeu como o contrato acima, sem documento ilegível. Vieram
  13 notas recebidas, de março a dezembro de 2026 (uma cancelada), e **nenhuma emitida**. Falta o proprietário confirmar se a
  matriz emitiu no GISS neste período. Se emitiu, as notas de Maceió não chegam ao ADN, e a consulta
  `ConsultarNfseServicoPrestado` do GISS passa a ser necessária para as emitidas.
- O PDF (DANFSe) das notas buscadas não entra: a API oficial do PDF foi desativada em 03/08/2026.
- As recebidas ainda não viram conta a pagar. É uma etapa futura, com decisão do proprietário.
