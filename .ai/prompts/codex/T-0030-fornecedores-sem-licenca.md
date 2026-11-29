# T-0030 — Fornecedores sem AFE e sem licença sanitária

## Contexto

O proprietário pediu em 23/11: "No cadastro de fornecedores pode excluir: Número da AFE, Número da licença sanitária e a validade da licença". A API e os contratos já mudaram (`@sl/contracts` 0.12.1; veja `.ai/contracts/CHANGELOG.md`).

**Saiu dos contratos:**
- `Supplier`, `SupplierListItem`, `SupplierCreateRequest` e `SupplierUpdateRequest`: `afeNumber`, `licenseNumber`, `licenseValidUntil` e `licenseStatus`;
- o filtro `licenseStatus` de `SupplierListQuery`;
- `SUPPLIER_LICENSE_STATUSES`, `SupplierLicenseStatus`, `SUPPLIER_LICENSE_STATUS_LABELS`, `SUPPLIER_LICENSE_EXPIRING_DAYS`, `supplierLicenseStatus()` e `isSupplierLicenseBlocking()`;
- `StockReceiptOptions.supplier.licenseStatus` e `.licenseValidUntil`;
- os alertas `supplier_license_expiring` e `supplier_license_expired`;
- o problema `supplier.license_expired`.

**O que muda na prática:** a licença não recusa mais pedido de compra e não põe o recebimento em quarentena. O fornecedor só é recusado quando está **inativo** (`supplier.inactive`).

**Continua, como histórico:**
- `StockReceipt.quarantine` e a origem de bloqueio `quarantine` continuam nos contratos, para os recebimentos e bloqueios antigos;
- os recebimentos novos vêm com `quarantine: false`;
- o selo "Quarentena" da lista de recebimentos continua aparecendo quando `quarantine` é `true`.

**Regras gerais:**
- escopo `.ai/scope/T-0030.json`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro;
- acessibilidade como nas telas anteriores;
- tablet de 768 px.

**Relatório:** `.ai/handoffs/T-0030-codex.md`.

## 1. Fornecedores (`features/suppliers/**`)

- **Formulário (novo e edição):** tire os campos "Número da AFE", "Número da licença sanitária" e "Validade da licença", e os valores iniciais deles.
- **Lista:**
  - tire o filtro "Licença sanitária" e o selo da licença de cada linha;
  - os outros filtros (situação e busca) continuam.
- **Detalhe:** tire o selo da licença e as linhas "AFE", "Número da licença" e "Validade da licença".
- **`LicenseBadge`:** apague o componente e os usos dele.

## 2. Pedido de compra (`features/purchases/form.tsx` e `detail.tsx`)

- Tire o `LicenseBadge` e a regra que travava o pedido pela licença (`isSupplierLicenseBlocking`).
- O pedido continua travado para fornecedor **inativo**, com o aviso que já existe.
- Tire o texto "Atualize a licença do fornecedor antes de criar ou enviar o pedido." e qualquer outro que fale de licença.

## 3. Recebimento (`features/stock/receipt-form.tsx`; `receipts.tsx` só se precisar)

- Tire o aviso "Fornecedor com licença vencida ou sem validade: a entrada vai para a quarentena."
- Na lista, mantenha o selo "Quarentena" dos recebimentos antigos.

## 4. Mock e testes

- **`mocks/supplies/**`:** acompanhe a API:
  - fornecedor sem os três campos;
  - pedido sem a recusa `supplier.license_expired`;
  - recebimento sempre com `quarantine: false` e sem bloqueio de origem `quarantine`;
  - opções do recebimento sem a licença;
  - alertas sem os dois tipos de licença.
- **`tests/supplies/**` e `tests/stock/**`:**
  - tire ou ajuste o que testava a licença;
  - acrescente testes de que o formulário do fornecedor não mostra mais os três campos, a lista não tem o filtro da licença e um pedido de fornecedor ativo segue sem trava;
  - mantenha o teste do fornecedor inativo.
- **O teste instável `tests/supplies/round2-screens.test.tsx`:** se ele falhar de vez em quando, diga no relatório em que caso.
- **Os E2E (`e2e/**`) são do Claude:** não mexa neles.
- **Comandos:**

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

## 5. Critérios de aceite

- Nenhuma tela de fornecedor, pedido ou recebimento fala mais de AFE ou de licença sanitária.
- O pedido de compra só trava para fornecedor inativo.
- O selo "Quarentena" dos recebimentos antigos continua.
- O código não usa mais nenhum dos nomes que saíram dos contratos (procure por `license`, `afeNumber` e `LicenseBadge`).
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.
