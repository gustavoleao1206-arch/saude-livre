# T-0048 — Telas do emissor nacional da NFS-e (certificado A1 e configuração por CNPJ)

## 0. Leitura obrigatória antes de começar

- `AGENTS.md` e `apps/web/AGENTS.md` (regras do Codex, `requireSession` e `SessionSync` nas páginas).
- As telas fiscais atuais, da T-0024: `apps/web/src/features/fiscal/*.tsx`, `apps/web/src/app/(app)/fiscal/**`, o mock `apps/web/src/mocks/fiscal/data.ts` e os testes `apps/web/tests/fiscal/**`.
- A fachada `apps/web/src/features/fiscal/data.ts` (do Claude: importe, não edite).
- Os contratos em `packages/contracts/src/fiscal.ts` e os problemas `fiscal.*` em `packages/contracts/src/problems.ts` (somente leitura).

## 1. Identificação

- **Tarefa:** T-0048. **Branch:** `feature/codex-T-0048-telas-emissor-nacional`. **Worktree:** `../codex-T-0048`.
- **Base:** `feature/claude-nfse-b` (o develop com o C-21b e o C-21c, ainda fora do develop).
- **Escopo:** `.ai/scope/T-0048.json`. **Revisor:** Claude.
- Sem commits, sem rede e sem dependências novas. Textos em português claro.

## 2. Objetivo

O proprietário pediu em 27/11: "no setor fiscal use o manual para construção e integração com o NFSe e ao fazer a venda já sai a nota fiscal". A API já monta, assina e envia a NFS-e ao emissor nacional (ADR-0020). Faltam as telas para:
1. enviar, ver, trocar e remover o **certificado digital A1** de cada CNPJ;
2. configurar o **emissor nacional** de cada CNPJ (ambiente, NBS, série e número da DPS, tributos aproximados, IBS e CBS);
3. escolher o **motivo do cancelamento** no padrão nacional e ver a recusa da Sefin.

## 3. Contexto do módulo

- O CNPJ com o emissor nacional **desligado** continua como hoje (emissor simulado fora de produção).
- **Produção Restrita** (`homologation`) é o ambiente oficial de testes da Receita: a nota **não tem valor fiscal**. A **produção** só é liberada no servidor depois da homologação do proprietário; até lá a API recusa com `fiscal.national_production_locked`.
- Ligar o emissor nacional exige o **certificado A1 ativo** do CNPJ (`fiscal.national_certificate_required`).
- Os códigos fiscais (NBS, CST, classificação tributária, indicador da operação, percentuais aproximados) vêm do **contador**: as telas explicam cada campo em uma linha, sem sugerir valores, exceto o indicador da operação.

## 4. Telas e componentes

### 4.1 Certificado A1 (em `/fiscal/configuracao`, no cartão de cada CNPJ)

- **Estado** (`certificate(legalEntityId)`, lido quando o cartão aparece):
  - sem certificado: "Nenhum certificado enviado. Necessário para o emissor nacional.";
  - em uso: titular, emissora, CNPJ do certificado (formatado), número de série, validade (`notBefore` a `notAfter`, dd/mm/aaaa) e quem enviou e quando (`uploaded`);
  - aviso quando faltar `FISCAL_CERTIFICATE_EXPIRING_DAYS` (30) dias ou menos (`expiresInDays`), e destaque de **vencido** quando `expiresInDays < 0`.
- **Enviar certificado** (ou **Trocar certificado**, se já houver): um diálogo com
  - o arquivo, `accept=".pfx,.p12"`, até `FISCAL_CERTIFICATE_MAX_BYTES` (64 KB; recuse antes de enviar, com mensagem);
  - a senha, `type="password"` e `autoComplete="new-password"`, sem aparar espaços;
  - o texto: "O arquivo e a senha são guardados cifrados e nunca são mostrados de novo.";
  - envio por `uploadCertificate(legalEntityId, { pfxBase64, password })`, com o arquivo lido no navegador e convertido em Base64 (sem o prefixo `data:`).
- **Segurança (obrigatório):**
  - o arquivo e a senha ficam só no estado do diálogo e são apagados ao enviar, ao fechar e ao dar erro de senha;
  - nunca em `localStorage`, `sessionStorage`, URL, `console` ou mensagens de erro;
  - nada do conteúdo do arquivo aparece na tela.
- **Recusas** (mostre no campo indicado pelo problema, `field`):
  - `fiscal.certificate_invalid` (arquivo ou senha), `fiscal.certificate_expired`, `fiscal.certificate_without_cnpj`, `fiscal.certificate_cnpj_mismatch`.
- **Remover certificado:** confirmação ("O emissor nacional deste CNPJ para de emitir até um novo certificado ser enviado."), `removeCertificate(legalEntityId)`.
- Depois de enviar ou remover, recarregue o estado do certificado e a lista da configuração (`certificateConfigured` e `certificateExpiresAt`).

### 4.2 Emissor nacional (no formulário de cada CNPJ, nova seção "Emissor nacional da NFS-e")

O formulário envia o grupo `national` junto com o restante (`updateSettings`). Campos, com os rótulos dos contratos:

| Campo | Contrato | Explicação curta na tela |
|---|---|---|
| Ambiente | `national.environment`, `FISCAL_NATIONAL_ENVIRONMENT_LABELS` | Produção Restrita = testes, sem valor fiscal |
| Código NBS | `national.nbsCode` (9 dígitos) | Nomenclatura Brasileira de Serviços, do contador |
| Regime especial | `national.specialTaxRegime`, `FISCAL_SPECIAL_TAX_REGIME_LABELS` | "Nenhum" na maioria dos casos |
| Série da DPS | `national.dpsSeries` (1 a 5 dígitos) | do aplicativo próprio, confirmada no primeiro envio |
| Próximo número da DPS | `national.dpsNextNumber` | "Só avança. Use para continuar a numeração de outro emissor." |
| Informar a alíquota do ISS na DPS | `national.sendIssRate` | "Só quando o convênio do município com o emissor nacional não está ativo." |
| Tributos aproximados (%) federal, estadual e municipal | `national.approximateTaxes` | Lei 12.741 (transparência) |
| CST do IBS e da CBS | `national.ibsCbs.cst` (3 dígitos) | do contador |
| Classificação tributária | `national.ibsCbs.classCode` (6 dígitos, começa pelo CST) | do contador |
| Indicador da operação | `national.ibsCbs.operationIndicator` (6 dígitos, opcional) | botão "Usar o sugerido (030101)" com `FISCAL_SUGGESTED_OPERATION_INDICATOR`; vazio quando a classificação não tem IBS/CBS a declarar |

- Com o ambiente **Desligado**, os campos ficam visíveis e opcionais; fora dele, a API exige NBS, série, tributos aproximados, CST e classificação (erros por campo com o caminho `national.…`).
- Ao escolher **Produção**, mostre um aviso: "Nota com valor fiscal. Só depois da homologação na Produção Restrita." A API pode recusar com `fiscal.national_production_locked`.
- Sem certificado, ao tentar ligar: mostre `fiscal.national_certificate_required` perto do campo Ambiente, com um atalho para o envio do certificado.
- Os erros de validação vêm com `path` (por exemplo `national.ibsCbs.classCode`); ligue cada um ao seu campo, como a T-0024 faz com os demais.
- A resposta pode vir **sem** `national` (cliente antigo): use os padrões do contrato (`environment: "disabled"`, `specialTaxRegime: "0"`, `dpsNextNumber: 1`, o resto vazio).
- **Situação no cartão:** além da emissão automática, um selo do emissor nacional: "Emissor nacional: desligado", "Produção Restrita (testes)" ou "Produção".

### 4.3 Notas e cancelamento

- **Selo** da nota com `environment === "homologation"`: "Produção Restrita — sem valor fiscal", como o selo da simulação.
- **Diálogo de cancelamento:** acrescente o **motivo no padrão nacional** (`reasonCode`, `FISCAL_CANCEL_REASON_LABELS`: Erro na emissão, Serviço não prestado, Outros; padrão "Outros").
- **`fiscal.cancel_rejected`:** mostre a mensagem e o `detail` (código e texto da Sefin, por exemplo "E0822: …") no diálogo, sem fechar.
- A mensagem de rejeição da nota pode ter até 1000 caracteres: quebre as linhas, sem estourar a largura.

## 5. Referências visuais

As mesmas das telas fiscais e da configuração atuais (cartões, diálogos e selos já usados). Nada de componente novo em `components/ui/**`.

## 6. Componentes reutilizáveis

Use os componentes de `components/ui` e os padrões de formulário, diálogo, selo e erro por campo já usados em `features/fiscal/settings.tsx` e nas telas de cadastro.

## 7. Contratos e tipos (somente leitura, `@sl/contracts`)

`FiscalSettings` (com `national?: FiscalNationalSettings`), `FiscalSettingsUpdateRequest` (com `national?: FiscalNationalSettingsUpdate`), `FiscalCertificate`, `FiscalCertificateState`, `FiscalCertificateUploadRequest`, `FiscalDocumentCancelRequest` (com `reasonCode`), `FISCAL_NATIONAL_ENVIRONMENT_LABELS`, `FISCAL_SPECIAL_TAX_REGIME_LABELS`, `FISCAL_CANCEL_REASON_LABELS`, `FISCAL_SUGGESTED_OPERATION_INDICATOR`, `FISCAL_CERTIFICATE_EXPIRING_DAYS`, `FISCAL_CERTIFICATE_MAX_BYTES`, `FISCAL_ENVIRONMENT_LABELS`, `FISCAL_CERTIFICATE_STATUS_LABELS`.

Fachada `features/fiscal/data.ts`, operações novas: `certificate(legalEntityId)`, `uploadCertificate(legalEntityId, input)` e `removeCertificate(legalEntityId)`.

## 8. Estados

Carregando, vazio, erro e sucesso no estado do certificado e no envio; botões desabilitados enquanto envia; mensagem de sucesso ao enviar, trocar e remover.

## 9. Permissões

Tudo da configuração (certificado e emissor nacional) só com `fiscal.settings.manage` em `session.networkPermissions`, como a configuração atual. O cancelamento segue `fiscal.write`.

## 10. Validação no navegador

Só o que evita um envio inútil: tamanho do arquivo, dígitos dos códigos (`maxLength` e `inputMode="numeric"`), senha obrigatória. A regra final é da API.

## 11. Arquivos PERMITIDOS

O escopo `.ai/scope/T-0048.json`: `apps/web/src/app/(app)/fiscal/**`, `apps/web/src/features/fiscal/**` (menos `data.ts`), `apps/web/src/mocks/fiscal/**`, `apps/web/tests/fiscal/**` e o relatório `.ai/handoffs/T-0048-codex.md`.

## 12. PROIBIDO

`apps/web/src/features/*/data.ts`, `apps/web/src/lib/**`, `apps/web/src/test/**`, `apps/web/src/components/ui/**`, `apps/web/e2e/**`, `packages/**`, dependências novas, rede, commits, e qualquer certificado real nos testes (use bytes fictícios; o mock não abre o arquivo).

## 13. Mock (`mocks/fiscal/data.ts`)

O Claude deixou stubs provisórios de `certificate`, `uploadCertificate` e `removeCertificate`: troque pela implementação com as regras da API:
- certificado por CNPJ em memória (só metadados fictícios); enviar troca o anterior; remover sem certificado → `resource.not_found`;
- uma senha de teste aceita (por exemplo `"senha-de-teste"`), as demais → `fiscal.certificate_invalid`; arquivo vazio → `fiscal.certificate_invalid`;
- `updateSettings` com `national`: as mesmas exigências da API fora do `disabled`, `fiscal.national_certificate_required` sem certificado, `fiscal.national_production_locked` para `production`, o próximo número que só avança na mesma série, e `national` ausente mantendo o gravado;
- `cancel` com `reasonCode`; uma forma de teste de simular a recusa da Sefin (`fiscal.cancel_rejected` com `detail`).

## 14. Testes obrigatórios

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

Testes de componente (com `vi.mock("@/features/fiscal/data", …)`, como os atuais):
- certificado: sem certificado; em uso com os metadados; aviso de vencimento e vencido; envio com sucesso; senha errada mostrada no campo; arquivo acima de 64 KB recusado antes de enviar; o campo de senha limpo depois do envio e ao fechar; remover com confirmação;
- emissor nacional: ligar a Produção Restrita com os campos; erros por campo `national.…`; `fiscal.national_certificate_required`; aviso e recusa da produção; o botão do indicador sugerido; resposta sem `national` com os padrões;
- selo da Produção Restrita na lista;
- cancelamento com o motivo nacional e a recusa `fiscal.cancel_rejected` com o `detail`;
- nada da configuração sem `fiscal.settings.manage`.

Os E2E são do Claude: não crie E2E.

## 15. Relatório (`.ai/handoffs/T-0048-codex.md`)

O que foi feito por tela, os arquivos alterados, a saída dos quatro comandos e o que ficou de fora ou em dúvida.

## Critérios de aceite

- O administrador da rede envia, troca e remove o A1 de cada CNPJ, sem que o arquivo ou a senha fiquem no navegador depois.
- O emissor nacional de cada CNPJ é configurado com os erros da API nos campos certos.
- O cancelamento envia o motivo nacional e mostra a recusa da Sefin.
- Telas acessíveis, utilizáveis em 768 px, em português; lint, tipos, testes e prettier verdes; nenhum arquivo fora do escopo.
