# T-0089 — Revisão (Claude): a consulta de CPF preenche também o sexo e o e-mail

- **Parecer:** aprovada em 15/12/2026, sem ajustes.
- **Base:** ADR-0048, contratos 0.59.0. Branch `feature/codex-T-0089-cpf-sexo-email` (47f66559), integrada em
  `feature/claude-cpf-assertiva` (2482e4ed).
- **Escopo:** `node scripts/scope-guard.mjs --base c2ff9d24 --branch feature/codex-T-0089-cpf-sexo-email`: 3 arquivos,
  todos no escopo de T-0089 (`cpf-lookup.tsx`, `tests/patients/cpf-lookup.test.tsx` e o relatório).

## O que foi revisado

- **Sexo:**
  - entra na lista dos campos da consulta, entre a data e a mãe;
  - vazio preenche; diferente, inclusive "Não informado", vira conflito com os rótulos de `PATIENT_SEX_LABELS`;
  - "Usar" troca;
  - preenchido para qualquer idade.
- **E-mail:**
  - `mergePhones` virou `mergeContacts`, sem duplicar a regra;
  - comparação sem espaços nas pontas e sem maiúsculas;
  - vazio preenche; diferente vira conflito;
  - segue o mesmo adiamento dos telefones (`contactsDeferred`) quando a data está em disputa e uma das datas é de
    menor;
  - menor não recebe o e-mail, e o que foi digitado não é apagado.
- **Mensagens:**
  - ajuda, lista ("nome, data de nascimento, sexo, nome da mãe, telefone, WhatsApp, e-mail e endereço") e segunda
    frase com o e-mail;
  - para menor com contatos, "Os telefones e o e-mail do menor ficam com os responsáveis."
- **Segurança e LGPD:** nada novo em `console`, storage ou URL. O E2E confere que nenhum e-mail (`exemplo.test`)
  aparece em URL. A consulta continua mandando só `{ cpf }`.

## Verificação

| Comando | Resultado |
|---|---|
| `pnpm --filter @sl/web lint` e `typecheck` (worktree do Codex) | sem erros |
| `vitest run tests/patients tests/appointments` | 14 arquivos, 416 testes, verdes |
| `cpf-lookup.test.tsx` (Codex) | 65 cenários, verdes |
| `playwright test e2e/cpf-lookup.spec.ts` (mocks, com axe; 375 e 1440 px) | 4/4 |
| Conferência visual a 375 px: diálogo com "Não informado" e um e-mail de 70 caracteres; mensagem | sem rolagem lateral; o e-mail quebra a linha |

O E2E (`e2e/cpf-lookup.spec.ts`, do Claude) passou a conferir:
- o sexo ("Masculino") e o e-mail preenchidos;
- a mensagem nova;
- no diálogo, o sexo e o e-mail digitados diferentes;
- "Manter" com o digitado;
- "Usar" com o da consulta.
