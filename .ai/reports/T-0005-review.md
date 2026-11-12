# T-0005 — Revisão do Claude (rodada 1)

Data: 12/11/2026 · Branch: `feature/codex-T-0005-pacientes` · Entrega: `.ai/handoffs/T-0005-codex.md`

**Parecer: correções necessárias (rodada 2).** A entrega é boa e cobre o escopo: busca e últimos abertos, cadastro e edição, detalhe, responsáveis, inativação e unificação, mostrar identificadores e busca global. O mock implementa toda a fachada com as regras de 3.1. Ficam correções de acessibilidade, uma ação destrutiva disparada pelo Enter e ajustes de fidelidade do mock à API real (C-06, já pronta).

## Verificações (executadas pelo Claude na worktree)

| Verificação | Resultado |
|---|---|
| Scope guard (`.ai/scope/T-0005.json`) | ✅ 21 arquivos, todos no escopo |
| `pnpm --filter @sl/web lint` e `typecheck` | ✅ |
| `pnpm --filter @sl/web test` | ✅ 40 arquivos, 507 testes |
| `WEB_PORT=3205 pnpm --filter @sl/web test:e2e` | ❌ 115 passaram, **3 falharam**: axe `color-contrast` (serious) no tema escuro em 375, 768 e 1440 px, elemento `.text-primary` |
| Revisão independente (só leitura) | 0 achados altos, 4 médios e vários baixos, conferidos pelo Claude (abaixo) |

## Pontos fortes

- Nenhum `fetch` direto. Nenhum termo de busca ou identificador vai para URL, storage, console ou `document.title`.
- Listas, busca global e candidatos mostram só o nome exibido.
- A edição não reenvia a máscara como identificador e usa a `version` atual.
- Os perfis `recepcao`, `gerente` e `auditor` seguem a seção 2.3.
- A ação rápida "Novo paciente" passou a exigir `patients.write`.

## Correções obrigatórias

1. **Contraste no tema escuro (bloqueante).**
   - **Problema:** os links usam `text-primary`, que continua azul-marinho sobre a superfície escura. Aparece em `shared.tsx:163` e `:250`, `fields.tsx:70` e `detail.tsx:425`, `:469` e `:491`.
   - **Correção:** usar o token `text-link`, que já existe e muda no tema escuro.
2. **Enter confirma ação destrutiva (bloqueante).**
   - **Problema:** no `PatientSearch`, só o campo principal trata o Enter. Os campos de nascimento e de documento estrangeiro, dentro do formulário de inativação ou de cadastro, enviam esse formulário: com um cadastro correto já escolhido, o Enter confirma "Marcar como duplicado".
   - **Correção:** tratar o Enter em todo o componente de busca, ou tirá-lo de dentro do `<form>`.
3. **Busca global gasta o limite da recepcionista.**
   - **Problema:** ela busca a cada pausa de 350 ms para qualquer termo válido, inclusive números parciais que passam como telefone. Cada busca conta nas 300 por hora.
   - **Correção:** busca automática só para nome. CPF, CNS e telefone só com Enter.
4. **Id da rota sem validação.**
   - **Problema:** `/pacientes/[id]` e `/pacientes/[id]/editar` passam o parâmetro direto para a fachada.
   - **Correção:** `UuidSchema.safeParse` e `notFound()`. A fachada da C-07 também vai validar.
5. **Fidelidade do mock à API real.** A API foi corrigida nesta revisão no primeiro item e já está assim nos outros.
   - **Último responsável legal:** a recusa `patient.last_legal_guardian` vale só quando a ação TIRA o último legal efetivo. Depois do óbito da mãe, o vínculo só financeiro da avó continua editável e encerrável.
   - **Responsável legal já cadastrado sem data de nascimento:** `patient.guardian_invalid` em `guardianId`, com a mensagem "Informe antes a data de nascimento deste responsável legal".
   - **Ordem dos erros no `updateGuardian`:** primeiro a validade do parentesco (`guardian_invalid`), depois o último legal.
   - **Reativar quem já está ativo:** devolve o cadastro sem subir a versão.
   - **"Vínculo de rede":** derivar do perfil (helper em `mocks/session.ts`), não do `roleLabel`. A listagem de rascunhos de termos exige `admin.settings.manage` **de rede**, como no contrato; isso está certo e fica.
   - **Unificação:** pode passar de 4 responsáveis no cadastro correto, como na API. Não bloquear.
   - **Latência:** aleatória, de 200 a 400 ms.
6. **Formulário.**
   - **Parentesco que deixa de valer:** quando a idade muda e o parentesco deixa de valer como legal, desmarcar o `isLegal` (hoje fica marcado e desabilitado).
   - **Edição de menor sem responsável legal efetivo:** exigir a seção de responsável **só quando a data de nascimento muda**. Fora isso, é pendência e não bloqueia outras alterações (2.4.2).
7. **Minimização.** O `duplicateCheck` envia só `fullName`, `socialName`, `birthDate`, `motherName`, `cpf`, `cns`, `foreignDocument` e `excludeId`. Também `autoComplete="off"` no formulário de responsável novo do detalhe.
8. **Acessibilidade e mensagens.**
   - Contagem de resultados com `role="status"`.
   - `aria-invalid` e `aria-describedby` nos campos do documento estrangeiro.
   - O rótulo da busca global inclui pessoas.
   - Em `resource.version_conflict`, ignorar o caminho `version` nos erros por campo.
   - Mensagem própria para reativar óbito sem vínculo de rede: "Só a administração da rede reverte um óbito".

## Fica para a C-07 (Claude)

- **Teste E2E de URL:** com o mock no navegador, nenhuma requisição leva dados, então a checagem passa sem provar nada. Será refeito contra a API real, inspecionando as requisições.
- **Cabeçalho anti-CSRF:** o cliente do web já o envia em toda requisição (C-06), porque as leituras de paciente o exigem.

## Rodada 2 — aprovada (12/11/2026)

| Verificação | Resultado |
|---|---|
| Scope guard | ✅ 22 arquivos, todos no escopo |
| Lint, tipos e Prettier | ✅ |
| `pnpm --filter @sl/web test` | ✅ 41 arquivos, 526 testes |
| `WEB_PORT=3205 pnpm --filter @sl/web test:e2e` | ✅ 118 passaram, inclusive axe nas telas de pacientes em 375, 768 e 1440 px, claro e escuro |

Os oito itens foram corrigidos e conferidos no diff:
- **Contraste:** `text-link` nos links; nenhum `text-primary` sobrou nas telas de pacientes.
- **Enter:** preso no contêiner `role="search"`, com teste de que não dispara a inativação.
- **Busca global:** automática só para nome; identificador só com Enter.
- **Rota:** `UuidSchema` + `notFound()`.
- **Mock:** compara o último responsável legal antes e depois, exige a data de nascimento do responsável legal e usa `isNetworkProfile`.
- **Formulário e minimização:** como pedido no item 7 da revisão.
- **Acessibilidade e mensagens:** como pedido no item 8 da revisão.

Integrada em `develop` (merge c80752e). Ficam para a C-07 o E2E de URL contra a API real e a troca da fachada.
