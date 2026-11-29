# T-0024 — Telas do fiscal (M13)

## Contexto

O M13 emite a NFS-e de serviço da venda **no pagamento** (ADR-0015, contratos 0.11.0):
- quando a venda fica paga, a nota entra sozinha na fila, se o CNPJ tiver a emissão ligada;
- a API emite pelo emissor configurado. Hoje é um **emissor simulado**, que autoriza com número e chave fictícia ("sem valor fiscal"). O emissor nacional real chega com o certificado digital, que é uma decisão pendente do proprietário.

**Fachada `features/fiscal/data.ts`** (do Claude; importe, não edite):

| Operação | Rota | Permissão |
|---|---|---|
| `settings()` | `GET /fiscal/settings` | `fiscal.settings.manage`, de rede: todos os CNPJs, com a configuração |
| `updateSettings(legalEntityId, input)` | `PUT` | a mesma. `version` 0 cria; depois, a versão atual |
| `documents({ unitId, status?, saleId?, cursor?, limit? })` | `GET /fiscal/documents` | `fiscal.read` na unidade |
| `document(id)` | `GET /fiscal/documents/:id` | `fiscal.read` |
| `enqueue({ saleId })` | `POST /fiscal/documents` | `fiscal.write`: põe na fila a nota de uma venda paga sem nota válida |
| `retry(id)` | `POST /fiscal/documents/:id/retry` | `fiscal.write`: a rejeitada volta à fila com a configuração atual |
| `cancel(id, { reason })` | `POST /fiscal/documents/:id/cancel` | `fiscal.write`: só a autorizada, com motivo de 15 a 255 caracteres |

**Contratos** (importe de `@sl/contracts`): `FiscalSettings`, `FiscalDocument`, `FISCAL_DOCUMENT_STATUS_LABELS`, `FISCAL_TAX_REGIME_LABELS`, `FISCAL_ENVIRONMENT_LABELS` e os problemas `fiscal.*`:

| Problema | Quando |
|---|---|
| `fiscal.not_configured` | o CNPJ está com a emissão desligada |
| `fiscal.sale_not_paid` | a venda não está paga |
| `fiscal.document_exists` | a venda já tem nota válida |
| `fiscal.invalid_status` | a situação da nota não permite a ação |
| `fiscal.provider_unavailable` | o emissor não está disponível |

**Regras gerais:**
- escopo `.ai/scope/T-0024.json`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro;
- acessibilidade como nas telas anteriores;
- tablet de 768 px sem rolagem horizontal da página;
- toda `page.tsx` do grupo `(app)` segue a regra de `apps/web/AGENTS.md` (`requireSession` e `SessionSync`).

**Relatório:** `.ai/handoffs/T-0024-codex.md`.

## 1. Notas fiscais da unidade (`/fiscal`)

- **Menu:** em `config/navigation.ts`, o item **Fiscal** deixa de ser "Em breve", para quem tem `fiscal.read`.
- **A página:** "Notas fiscais", a lista da unidade ativa (`documents`, com cursor e **Carregar mais**). Filtros por situação: Todas, Na fila, Emitindo, Autorizada, Rejeitada e Cancelada.
- **Cada linha:** número, número da venda, tomador, valor, situação (selo) e data de emissão.
  - A nota `environment === "simulated"` leva o selo **Simulação — sem valor fiscal**.
- **O detalhe** (painel ou página):
  - CNPJ e unidade;
  - tomador;
  - valor e os tributos (ISS, CBS e IBS, com as alíquotas);
  - código do serviço;
  - chave de acesso;
  - tentativas;
  - rejeição (código e mensagem);
  - cancelamento (quem, quando e o motivo).
- **Ações**, só com `fiscal.write`:
  - **Reenviar**, na rejeitada, com a explicação: "A nota volta para a fila com a configuração fiscal atual do CNPJ";
  - **Cancelar nota**, na autorizada: um diálogo com o motivo, que tem de 15 a 255 caracteres e um contador;
  - **Atualizar**, para ver a fila andar.

## 2. Configuração fiscal (`/fiscal/configuracao`)

- Só para quem tem `fiscal.settings.manage` em `session.networkPermissions`. Fica num link ou numa aba a partir de `/fiscal`.
- **Um cartão por CNPJ:** razão social, CNPJ formatado e a situação, que é uma destas:
  - "Emissão ligada desde dd/mm/aaaa";
  - "Desligada";
  - "Não configurado".
- **O formulário de cada CNPJ:**
  - **Emitir nota automaticamente quando a venda for paga**: uma chave;
  - inscrição municipal;
  - código IBGE do município (7 dígitos);
  - regime tributário (`FISCAL_TAX_REGIME_LABELS`);
  - código de tributação nacional do serviço (6 dígitos);
  - descrição do serviço (texto de várias linhas);
  - ISS (%), CBS (%) e IBS (%), com a nota "Alíquotas de teste de 2026 para CBS e IBS, a confirmar com o contador".
- **Erros:** com a chave ligada, a API exige inscrição, município, código e descrição. Mostre o `detail` de cada campo. Na versão desatualizada (`resource.version_conflict`), recarregue.
- **Certificado digital:** "Não configurado. Necessário para emitir pelo emissor nacional; a forma de envio está em definição." É só um texto, sem envio de arquivo.

## 3. A nota na venda (`features/sales/detail.tsx`)

- **Uma seção "Nota fiscal"** nos detalhes da venda, só para quem tem `fiscal.read`. Ela lê `documents({ unitId, saleId })` quando a seção aparece e mostra a nota válida: situação, número, data e o link para o detalhe em `/fiscal`.
- **Sem nota válida e com a venda paga:** o botão **Emitir nota** (`fiscal.write`) chama `enqueue`. Os problemas vão para o topo da seção; `fiscal.not_configured` diz "A emissão está desligada para o CNPJ desta venda".
- **Canceladas:** ficam numa linha menor, como histórico.

## 4. Auditoria e mock

- **`features/admin/audit-changes.ts`:** rótulos dos campos de `fiscal.settings_updated` (`enabled`, `taxRegime`, `municipalityCode`, `serviceCode`, `issRate`, `cbsRate` e `ibsRate`) e de `fiscal.document_queued` (`amount`). Os rótulos das ações vêm de `AUDIT_ACTION_LABELS`.
- **`mocks/fiscal/data.ts`:** `createFiscalMock(session)` com as mesmas regras da API:
  - emissão ligada exige os campos;
  - versão;
  - uma nota válida por venda;
  - reenviar só a rejeitada, cancelar só a autorizada, com o motivo;
  - uma função de teste que "processa a fila": o código `999999` é rejeitado e os outros são autorizados com o número em sequência e a chave `SIM…`.
- **Nos testes**, troque a fachada no próprio arquivo de teste, como as aplicações fazem: `vi.mock("@/features/fiscal/data", …)`.

## 5. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Testes de componente:**
- a lista com filtros e o selo de simulação;
- o detalhe com os tributos;
- o reenvio da rejeitada;
- o cancelamento com o motivo curto recusado;
- a configuração ligando a emissão com erro nos campos;
- a seção da venda com "Emitir nota" e `fiscal.not_configured`;
- nada de ações sem `fiscal.write`;
- o menu Fiscal ativo.

Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 6. Critérios de aceite

- `/fiscal` lista as notas da unidade e permite reenviar e cancelar com as regras da API.
- `/fiscal/configuracao` configura os CNPJs, só para a rede.
- A venda mostra a nota e permite emitir.
- Telas acessíveis, utilizáveis em 768 px e em português.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.
