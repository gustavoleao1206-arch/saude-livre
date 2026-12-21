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

## Não verificado

- O envio à Produção Restrita de verdade: falta o tributo aproximado na Serraria e o A1 na Ponta Verde.
- Varredura HawkScan: a máquina não tem a chave (`HAWK_API_KEY`).
