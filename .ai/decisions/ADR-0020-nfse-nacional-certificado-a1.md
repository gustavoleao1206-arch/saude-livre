# ADR-0020 — NFS-e nacional: certificado A1 cifrado e emissor da Sefin Nacional

- **Data:** 28/11/2026
- **Estado:** aceita (Claude), com as decisões do proprietário de 22/11 (F2, F3) e 27–28/11
- **Contexto:** M13 Fiscal. O ADR-0015 criou a fila da NFS-e e o emissor por adaptador (simulado ou desligado). Falta o emissor real.

## Pedido e decisões do proprietário

- 27/11: "no setor fiscal use o manual para construção e integração com o NFSe e ao fazer a venda já sai a nota fiscal".
- **Ambiente:** primeiro a **Produção Restrita**, o ambiente oficial de testes, em que a nota não tem valor fiscal. A produção é ligada CNPJ por CNPJ, depois da homologação do proprietário.
- **Momento:** a nota sai quando a venda fica paga (F4, sem mudança). No balcão, isso é na hora da venda.
- **Certificado:** os CNPJs já têm o A1. O administrador da rede envia o arquivo e a senha por uma tela; o sistema guarda cifrado e nunca mostra de volta (F3, 22/11).
- **Bibliotecas** (28/11): `node-forge`, para ler o `.pfx`, e `xml-crypto`, para assinar a DPS.

## Fontes oficiais

Estão em `~/Desktop/NFSE-DOC`, baixadas em 27/11 de gov.br/nfse:
- manual da API do Emissor Público, v1.0;
- guia das APIs do ADN, v1.1;
- Anexo I (leiaute e regras da DPS) e Anexo II (eventos), da Produção Restrita, v1.01;
- os XSD da Produção Restrita, de 24/11/2026;
- a NT 009, v1.01.

## Decisão

### 1. Certificado A1 (`fiscal_certificates`)

- Há um certificado ativo por CNPJ da rede, num índice único parcial. Trocar o certificado encerra o anterior (`replaced`), e remover o encerra como `removed`. Nada é excluído.
- O arquivo `.pfx` e a senha ficam cifrados com AES-256-GCM, numa subchave HKDF própria (`sl:fiscal-cert:v1`) derivada de `DATA_ENCRYPTION_KEY`. Os dados associados prendem o segredo à rede, ao CNPJ e ao certificado.
- O banco guarda só o cifrado. A API nunca devolve o arquivo nem a senha, e a auditoria registra só os metadados.
- Conferências no envio, com recusa sem gravar:
  - o arquivo abre com a senha;
  - há uma chave privada com o certificado correspondente;
  - o certificado está na validade;
  - existe a extensão ICP-Brasil do CNPJ (OtherName 2.16.76.1.3.3);
  - a raiz do CNPJ (8 dígitos) é a mesma do CNPJ configurado. A regra de representação da Sefin aceita matriz e filial.
- A cadeia ICP-Brasil e a LCR são conferidas pela Sefin (E1205 a E1208), não aqui.
- O `sl_readonly` não tem acesso à tabela, como nas demais tabelas de negócio.
- Rotas, com `fiscal.settings.manage` de rede:
  - `GET /fiscal/settings/:legalEntityId/certificate`;
  - `POST`, que troca;
  - `DELETE`, que remove.

### 2. Emissor nacional (próximo passo, C-21b e C-21c)

- O adaptador `national` implementa o `FiscalProvider`. O ambiente vem da configuração do CNPJ: `disabled`, depois `homologation` (Produção Restrita) e, por fim, `production`.
- A DPS é montada pelo leiaute v1.01 e validada contra os XSD nos testes. É assinada em XML-DSig, de forma envelopada sobre `infDPS`, com a chave do A1. Depois é compactada (GZip), codificada em Base64 e enviada em `POST /nfse` à Sefin Nacional, com TLS mútuo feito com o próprio A1.
- O cancelamento é um pedido de evento assinado, em `POST /nfse/{chave}/eventos`.
- O número da DPS é sequencial por CNPJ e série, e o identificador segue o manual. Assim, o reenvio depois de uma falha de rede consulta `/dps/{id}` antes de emitir de novo, sem nota duplicada.
- A produção só liga com o proprietário. O simulado continua fora de produção, e o emissor desligado é o padrão.

### 3. A DPS (C-21b, 29/11/2026, contratos 0.24.0)

- **Configuração** (`fiscal_settings`, grupo `national` do contrato): ambiente (`disabled`, `homologation`, `production`), NBS, regime especial, série e próximo número da DPS, alíquota na DPS (só sem convênio ativo, E0617 e E0619), tributos aproximados (pTotTrib) e o IBS/CBS (CST, cClassTrib e cIndOp, sugerido `030101`). Ligar exige o A1 ativo; a produção exige ainda `NFSE_PRODUCTION_ENABLED=true` no servidor. Na mesma série, o próximo número só avança.
- **Montagem** (`modules/fiscal/national/dps.ts`): a clínica como prestadora (tpEmit 1), não optante (Lucro Real, F7), serviço tributável no município do CNPJ, sem retenção. O prestador vai só com o CNPJ, a inscrição e o regime (E0218); o tomador, com o CPF ou o CNPJ e o nome, sem endereço. O grupo IBS/CBS vai sempre (obrigatório desde a competência 01/10/2026, E0855). Fora da v1: Simples Nacional, retenções, descontos, PIS/COFINS, substituição e intermediário.
- **Assinatura** (`xml-signer.ts`): XML-DSig envelopada sobre `infDPS`, C14N 1.0, certificado em `X509Data`, sem prefixo de namespace (E1228). O algoritmo fica em `NFSE_SIGNATURE_ALGORITHM` (`rsa-sha256`, padrão, ou `rsa-sha1`): a documentação aberta não o fixa, e o primeiro envio confirma (E0714).
- **Testes:** a DPS, antes e depois de assinar, passa no XSD oficial v1.01 (`apps/api/test/fixtures/nfse-xsd-1.01`, validado com o `xmllint`), e a assinatura confere com o A1 sintético. Qualquer mudança depois de assinar a invalida.
- **A confirmar com o contador** antes da Produção Restrita: o cTribNac e o NBS da vacinação, o CST e o cClassTrib do IBS/CBS, o cIndOp, os percentuais aproximados, a série da faixa do aplicativo próprio (E0010) e se o convênio de Maceió está ativo (decide a alíquota na DPS).

## Consequências

- Duas dependências novas de produção, aprovadas e conferidas pela política do pnpm.
- `DATA_ENCRYPTION_KEY` passa a proteger também os certificados. Perder a chave obriga a enviar os certificados de novo.
- O teste real na Produção Restrita precisa do A1 enviado pela tela e da autorização do proprietário para o primeiro envio.
- Os nomes dos campos JSON da API vêm da documentação Swagger, que só abre com o certificado. O adaptador concentra esses nomes num só arquivo, e o primeiro envio à Produção Restrita confirma cada um.
