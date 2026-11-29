# T-0042 — O cartão CNPJ no cadastro do CNPJ e o endereço no cadastro da unidade

## Contexto

O proprietário pediu, em 28/11/2026, os dados do cartão CNPJ por **consulta automática na Receita** e escolheu a **BrasilAPI**, gratuita. A rede tem duas unidades no mesmo CNPJ, em endereços diferentes; por isso cada unidade tem o seu endereço.

A API está pronta: ADR-0022, `.ai/architecture/M12-relatorios.md` (seção 17) e `.ai/contracts/CHANGELOG.md` (0.21.0). O relatório "Cadastro das empresas e unidades" já aparece em Gestão › Relatórios pela tela genérica. Não mexa nele.

Escopo: `.ai/scope/T-0042.json`. Sem commits, sem rede e sem dependências novas.

**A fachada `features/admin/data.ts`** (do Claude; importe, não edite):
- **nova:** `refreshLegalEntityFromReceita(id)` (`POST /legal-entities/:id/receita-refresh`, `admin.units.manage` de rede, sem corpo), que devolve o `LegalEntity` atualizado;
- `createUnit` e `updateUnit` já aceitam os campos do endereço;
- o tipo `AdminData` vem do mock (`mocks/admin/data.ts`), então o mock precisa do método novo.

**Contratos** (somente leitura):
- **`LegalEntity.receita`** (`LegalEntityReceita`, ou nulo antes da primeira consulta):
  - `address` (`postalCode`, `street`, `number`, `complement`, `district`, `city`, `uf`);
  - `mainCnae` e `secondaryCnaes` (`{ code, description }`; use **`formatCnae`** para `8630-5/06`);
  - `status` e `statusDate` (a situação na Receita), `openedOn` (abertura), `legalNature`, `size` (porte);
  - `corporateName` e `tradeName` **na Receita**;
  - `checkedAt` e `source` (`simulated` ou `brasilapi`, com `CNPJ_LOOKUP_SOURCE_LABELS`).
- **`Unit.address`:** `postalCode`, `street`, `number`, `complement` e `district`. A cidade e a UF continuam nos campos de sempre.
- **Na entrada** (`CreateUnitRequest` e `UpdateUnitRequest`): `postalCode`, `street`, `number`, `complement` e `district`, planos. Vazio vira nulo; o CEP aceita `57073-470`. Use `formatCep` para mostrar.

**Problemas** (a mensagem do catálogo, mais a orientação):

| Problema | Quando | Na tela |
|---|---|---|
| `legal_entity.receita_unavailable` (503) | BrasilAPI fora do ar, limite de uso, CNPJ alfanumérico ou tempo esgotado | aviso com "Tentar de novo"; o cadastro não mudou |
| `legal_entity.receita_not_found` (422) | a Receita não tem o CNPJ | o aviso, sem tentar de novo |

## 1. O cartão CNPJ (`features/admin/organization.tsx`, onde o CNPJ é aberto ou editado)

- **Uma seção "Cartão CNPJ (Receita Federal)"** no CNPJ:
  - **Sem consulta** (`receita === null`): "Ainda não consultado na Receita." e o botão **"Atualizar pela Receita"**.
  - **Com consulta:**
    - o endereço numa linha, com `formatCep`;
    - a atividade principal (`formatCnae` · descrição) e as secundárias em lista;
    - a situação na Receita e a data, a abertura, a natureza jurídica e o porte;
    - "Consultado em dd/mm/aaaa hh:mm", com a fonte (`CNPJ_LOOKUP_SOURCE_LABELS`) e o botão **"Atualizar pela Receita"**.
  - **Fonte `simulated`:** um aviso visível, e não só uma cor: "Consulta simulada: sem valor oficial."
  - **Razão social ou nome fantasia diferente na Receita:** mostre "Na Receita: …" ao lado, sem trocar o cadastro. Quem administra decide se edita.
  - **O botão:**
    - aparece só para quem tem `admin.units.manage` de rede (`session.networkPermissions`), como as outras ações do CNPJ;
    - fica desabilitado enquanto consulta, com "Consultando a Receita…" em `aria-live`;
    - ao terminar, "Cartão atualizado pela Receita." e a seção atualizada.
- **Nada de sócios, telefone ou e-mail** do cartão. O contrato não traz esses dados.

## 2. O endereço da unidade (criação e edição da unidade)

- **Campos:** CEP, Logradouro, Número, Complemento e Bairro, com a cidade e a UF de sempre.
- **Todos opcionais**, com os erros de campo da API (`validation_failed` em `postalCode` e outros).
- **"Usar o endereço do CNPJ":** visível quando o CNPJ escolhido tem `receita.address`. Preenche os cinco campos e, se a cidade e a UF estiverem vazias, também elas. A pessoa confere e pode mudar.
- **Na lista e no detalhe da unidade,** o endereço numa linha. Sem endereço: "Endereço não informado".
- **Na auditoria** (`audit-changes.ts`), se ela lista os campos alterados da unidade: rótulos para `street`, `number`, `complement`, `district` e `postalCode`.

## 3. O mock e os testes

- **Em `mocks/admin/data.ts`**, `refreshLegalEntityFromReceita(id)`, com as regras do provedor simulado da API (`apps/api/src/modules/organization/cnpj-lookup.provider.ts`):
  - CNPJ que começa com `99`: `legal_entity.receita_unavailable`;
  - CNPJ que começa com `00`: `legal_entity.receita_not_found`;
  - o resto: um cartão fictício, com os textos "SIMULADA", CNAE `8630506`, situação ATIVA e `source: "simulated"`.
  - Confere `admin.units.manage` de rede, como as outras ações do CNPJ, e grava `legal_entity.receita_refreshed` na auditoria do mock.
- **O endereço da unidade no mock** já entra e sai (o Claude ajustou `createUnit` e `updateUnit`). Ponha endereço em uma das unidades da massa, para a lista ter os dois casos.
- **`tests/admin/**`:**
  - a seção sem consulta e com consulta (inclusive a simulada);
  - o botão com permissão e sem ela;
  - os dois problemas, com o "Tentar de novo" só no indisponível;
  - "Na Receita: …" quando a razão social difere;
  - os campos do endereço na criação e na edição, com o CEP com hífen;
  - "Usar o endereço do CNPJ";
  - axe sem violações nas telas mexidas.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
```

Os E2E (`e2e/**`) são do Claude.

**Relatório:** `.ai/handoffs/T-0042-codex.md`, com:
- os arquivos;
- as decisões de interface;
- "Solicitações ao Claude", se houver.
