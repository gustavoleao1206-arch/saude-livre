# T-0042 — Revisão (Claude)

- **Tarefa:** o cartão CNPJ no cadastro do CNPJ, com "Atualizar pela Receita", e o endereço no cadastro da unidade. ADR-0022, pedido do proprietário de 28/11/2026.
- **Branch:** `feature/codex-T-0042-cartao-cnpj-e-endereco`, a partir da `feature/claude-m12-relatorios` (`ab128c5`).
- **Parecer:** **aprovada na rodada 1.** Codex `3d34ed7`; os E2E do Claude em `1eaa8bd`; merge `a095377`.

## Revisado

| Item | Resultado |
|---|---|
| Escopo | 7 arquivos, todos em `.ai/scope/T-0042.json` |
| **Seção do cartão** | O endereço (com `formatCep`), o CNAE principal e os secundários (`formatCnae`), a situação e a data, a abertura, a natureza, o porte, "Consultado em…" e a fonte (`CNPJ_LOOKUP_SOURCE_LABELS`). Sem consulta: "Ainda não consultado na Receita." |
| **Simulada** | O aviso em texto "Consulta simulada: sem valor oficial." |
| **Botão** | Só com `admin.units.manage` de rede. Fica desabilitado enquanto consulta, com o aviso em `aria-live`. A consulta é separada do Salvar e não sobrescreve o formulário |
| **Erros** | A mensagem do catálogo. "Tentar de novo" só no indisponível, e o cartão anterior continua visível |
| **Nomes diferentes** | "Na Receita: …" junto ao campo; o cadastro não muda |
| **Endereço da unidade** | Cinco campos opcionais, com os erros de campo da API. "Usar o endereço do CNPJ" preenche só ao clicar e completa a cidade e a UF apenas se estiverem vazias. Resumo na lista e no detalhe; "Endereço não informado" quando falta |
| **LGPD** | Nenhum dado de sócio, telefone ou e-mail. O contrato não traz esses dados |
| **Mock** | As regras do provedor simulado da API (`99…` indisponível, `00…` não encontrado), a permissão de rede e o evento na auditoria |

## Ajustes do Claude
- A rota `POST legal-entities/:id/receita-refresh` na API fictícia dos E2E (`fake-admin-api.ts`).
- `e2e/organization-receita.spec.ts`:
  - o cartão com axe e largura a 375 e 1440 px, nos dois temas;
  - o endereço na unidade nova.
  - Os casos rodam em paralelo sobre a mesma massa do administrador. Por isso o teste não supõe o CNPJ ainda sem consulta.
- Fora da tarefa, mas pelo mesmo motivo: a CI e o `test:e2e:fullstack` com `CI=1` sobem a API com `CNPJ_LOOKUP_PROVIDER=disabled` (`08d4f7e`). Nenhum teste chama a BrasilAPI.

## Testes (executados pelo Claude)
- **Web:** lint e tipos limpos; **2.244 de 2.244**, com os 22 novos do Codex.
- **E2E com mocks no build de produção** (`CI=1`):
  - **265 passaram.** Os 3 que falharam eram do spec novo do Claude, que supunha o CNPJ ainda sem consulta;
  - depois da correção, o spec novo, o do admin e o dos relatórios: **56 de 56**.
- **Ponta a ponta no build de produção** (`pnpm test:e2e:fullstack`, no `sl_m12_test`, com `CNPJ_LOOKUP_PROVIDER=disabled`): **63 de 63**.

## Ambiente
Durante a tarefa, a pasta principal foi renomeada de `saude-livre-crm` para `CRM SAUDE LIVRE`. Os ponteiros `.git` das worktrees desta sessão (`claude-m12` e `codex-T-0040` a `codex-T-0042`) foram reescritos para o caminho novo. A sessão principal foi avisada das outras worktrees.
