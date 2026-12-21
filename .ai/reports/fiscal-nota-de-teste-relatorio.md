# Nota de teste na Produção Restrita, por CNPJ — relatório (21/12/2026)

ADR-0049 §4.11, contratos 0.80.0, sem migração.

## O que mudou

- API: `POST /fiscal/settings/:legalEntityId/national-test`. Monta, assina e envia uma DPS fictícia de R$ 1,00, sem tomador, à Produção Restrita.
- Tela: "Nota de teste" na aba Integrações da Configuração fiscal, com confirmação, a resposta do governo e o XML para baixar.
- Documentos: respostas do proprietário no ADR-0049 §7 e o modelo do pedido à prefeitura.
- Testes que dependiam da data (não eram do fiscal, mas travavam a CI): leitura de conta a pagar (data fixa de 20/12/2026) e catálogo (dia em UTC,
  que falhava depois das 21h de Maceió).

## Revisão de segurança

- Só `fiscal.settings.manage` num vínculo de rede; o CNPJ de outra rede responde como inexistente (matriz de isolamento: 18 de 18).
- O endereço de produção da Sefin não é lido por este serviço. O teste da API aponta a produção para uma porta fechada.
- Nenhum dado de paciente: sem tomador. O A1, a senha e a chave privada não saem do serviço nem entram em resposta, log ou auditoria.
- A descrição do erro da Sefin aparece na tela só neste teste, em uma linha, com até 500 caracteres e as sequências de 11 dígitos mascaradas.
- `Idempotency-Key` obrigatória: o mesmo pedido repetido não envia de novo.

## Testes executados

- API nova (`fiscal-national-test.e2e.test.ts`): 6 de 6, contra a Sefin falsa com TLS mútuo, XSD oficial v1.01 e assinatura conferidos.
- Tela: 5 de 5. E2E com axe em 375 e 1280 px, claro e escuro: 4 de 4.
- Suíte inteira: contratos 667 de 667; site 4.239 de 4.239; API 2.418 de 2.419, com a única falha na data fixa citada acima. Corrigida, os dois
  arquivos passaram (22 de 22).

## Primeiro envio real e o leiaute v1.02 (21/12/2026, à tarde)

- Serraria, 15h21, DPS 10001/1: recusada com E1235, porque o ambiente de testes só aceita a versão 1.02. O certificado e o pedido foram aceitos.
- Correção: DPS e cancelamento na v1.02; chave de acesso com letras (NT 009 v1.02, item 2.17) aceita na emissão, no cancelamento e na busca do ADN;
  regra do banco alargada pela migração `20261221160000_m13_chave_da_nfse_v1_02`.
- Testes: os novos falharam no código antigo com o mesmo erro do governo. Depois da correção, 86 de 86 nos testes de unidade do fiscal e 45 de 45 nos
  de ponta a ponta do emissor, da nota de teste, da busca e das contas a pagar (`sl_test`), com os XSD oficiais de 08/12/2026.
- A CI da develop parou uma vez no teste das redes encerradas, que exige contar cada migração nova (101 → 102; a nova não grava dados). Corrigido em
  `0b7af6bd`: 22 de 22 nesse arquivo no `sl_test`, CI 50877929550 verde. Publicação 141 às 17h33 (producao `40d98390`), migração aplicada.
- Serraria, 18h24, DPS 10001/2, com a v1.02 no ar: passou pela conferência do leiaute e foi recusada com E0037 (Maceió, 2704302, fora do cadastro
  de convênio municipal do sistema nacional, na Produção Restrita). O código do município na configuração está certo.

## Não verificado

- A nota de teste aceita: depende de Maceió entrar no convênio do sistema nacional (E0037), com ele ativo (E0038), e liberar o emissor (E0039).
  Os campos da nota autorizada continuam não confirmados. Na Ponta Verde faltam o A1, o token do IBPT e a série.
- Varredura HawkScan: a máquina não tem a chave (`HAWK_API_KEY`).
