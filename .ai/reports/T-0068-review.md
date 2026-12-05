# T-0068 — Revisão do Claude

## Rodada 1 (05/12/2026)

**Parecer:** aprovada, com um ajuste de texto do Claude na integração.

A base é a `feature/claude-maes-responsaveis` (contratos 0.43.0, ADR-0040). O commit do Codex é o 097ff3b, integrado
no b893030.

### Escopo

`scope-guard --base feature/claude-maes-responsaveis`: 10 arquivos, todos no escopo de `.ai/scope/T-0068.json`.
- **Novos:**
  - `features/admin/imports/mother-links-card.tsx`;
  - `features/patients/mother-suggestion.tsx`;
  - `tests/admin/imports/mother-links.test.tsx`;
  - `tests/patients/mother-suggestion.test.tsx`;
  - o relatório do Codex.
- **Alterados:**
  - `imports-page.tsx` (o cartão depois das planilhas);
  - `detail.tsx` (a sugestão e os valores iniciais do vincular);
  - `applications/flow.tsx` (o atalho para o cadastro);
  - dois testes de tela.

### O cartão do administrador

- **A prévia só sob demanda:** "Conferir" chama a prévia. Ao abrir a página, nada é procurado.
- **Só contagens:** as sete contagens com `Intl.NumberFormat("pt-BR")` e a hora no fuso da unidade ativa. Nenhum nome,
  CPF ou telefone.
- **"Ligar N mães":**
  - abre a confirmação;
  - a chave de idempotência é gerada uma vez por confirmação e reusada em "Tentar de novo";
  - `sending` impede o clique duplo.
- **No `patient.mother_links_changed`:** a mensagem do catálogo e a prévia recarregada. Nada foi ligado.
- **No sucesso:** a prévia passa a ser a da resposta. Acima de 1.000, o botão volta com o número que falta.

### A sugestão no cadastro do menor

- Só com `patients.write` e com `motherSuggestion` não nulo. A API já devolve nulo para adulto, inativo, menor com
  responsável legal ou sem o nome da mãe.
- **`linkable`:**
  - o nome, a idade e o CPF mascarado (`cpfHint`) da mãe;
  - a confirmação antes de `linkGuardian`;
  - o recarregamento pelo `done` de sempre.
- **`mother_missing_birth_date`:** o texto e o link para o cadastro da mãe.
- **`mother_not_found`:** o `LinkGuardianForm` em "Cadastrar responsável aqui" (o modo padrão do `GuardianFields`).
  Vem com o nome civil = `motherName`, o parentesco "Mãe" e os vínculos legal e financeiro marcados. A conferência de
  duplicidade continua a mesma.
- **`ambiguous`:**
  - o `LinkGuardianForm` ganhou um modo de busca com o nome já preenchido;
  - usa o `POST /patients/search` (o nome vai no corpo, nunca na URL), a `PersonList` e os `RelationshipFields`;
  - o próprio menor sai da lista.
  - Sem `initial`, o formulário continua exatamente como antes.
- **`not_eligible`:** o texto e o "Vincular responsável" de sempre. Fica um segundo botão com o mesmo nome na seção,
  como o prompt pedia; aceitável.

### O atalho na aplicação

"Abrir o cadastro para vincular o responsável" vai para `/pacientes/{personId}`, só com o id na URL.

### Segurança e LGPD

- **Nada em console, storage ou URL** além do id do cadastro nos links.
- **A busca das homônimas** vai pelo corpo do `POST`.
- **Permissões:**
  - o cartão fica dentro de `ImportsContent`, que já exige `admin.data.import` de rede;
  - a API exige ainda `patients.write` na unidade ativa;
  - a sugestão exige `patients.write`.
- **Nada é ligado sem a confirmação da pessoa,** nem no cartão nem na sugestão.

### O ajuste do Claude na integração

O singular com 1. Antes aparecia "Ligar 1 mães" e "1 mães ligadas."; agora:
- "Ligar 1 mãe" e "1 mãe ligada.";
- "1 pulada porque o cadastro mudou.";
- a confirmação "Ligar 1 mãe como responsável legal e financeira?".

Mudaram `mother-links-card.tsx` (a função `mothers`) e as expectativas de `tests/admin/imports/mother-links.test.tsx`.

### Verificação

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado |
| `pnpm --filter @sl/web typecheck` | Aprovado |
| `pnpm --filter @sl/web test` | Aprovado: 178 arquivos, 3.129 testes |
| `prettier --check` nos arquivos alterados | Aprovado |
| `vitest run tests/admin/imports`, depois do ajuste do singular | Aprovado: 3 arquivos, 43 testes |
| Revisão visual (Playwright, API fictícia, cópia temporária da massa) | Aprovada, detalhes abaixo |
| Fila de ponta a ponta (`E2E_FULLSTACK=1`, banco `sl_integ_test`), com o novo teste do cartão | Resultado no histórico da tarefa |

**A revisão visual,** fora do Git:
- **A cópia temporária da massa:** um menor sem vínculo e com a mãe cadastrada. Ela foi desfeita depois.
- **A sugestão e a confirmação:**
  - a 375, 768 e 1440 px, nos temas claro e escuro;
  - o axe (WCAG 2.2 AA) sem violações e nenhuma rolagem lateral;
  - o vínculo criado e a sugestão sumindo.
- **O cartão a 375 px, claro e escuro:** a prévia, a confirmação e "Nenhuma mãe a ligar agora." depois de ligar, com
  o axe sem violações.

**O E2E do cartão:** o teste novo está em `e2e/imports-real.spec.ts`, contra a API real.
- "Conferir" mostra as sete contagens iguais às de `GET /patients/mother-links/preview`.
- Confere o estado do botão e passa o axe e as larguras.
- A massa do `bootstrap --demo` só cria menores pela API, que exige o responsável legal. Por isso, o "Ligar" e o 409
  ficam com o teste da API (`apps/api/test/patients/mother-links.e2e.test.ts`) e com os testes de tela.
