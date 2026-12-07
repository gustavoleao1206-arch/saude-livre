# T-0073 — Revisão do Claude

## Rodada 1 (06/12/2026)

**Parecer:** aprovada, sem ajustes.

A base é a `feature/claude-cadastro-autoriza` (contratos 0.48.0, ADR-0043). O commit de aprovação é o 9e1c70b, que
entrou no 5fb9f46.

### O pedido

O proprietário decidiu em 06/12/2026: "Os consentimentos de comunicação continua no cadastro. Não precisa de
consentimento o paciente ao cadastrar já autoriza". A API passou a tratar quem não tem registro como autorizado em todos
os canais (ADR-0043). A tela tira o que sobrou do consentimento.

### Escopo

`node scripts/scope-guard.mjs --files <os 12 arquivos> --branch feature/codex-T-0073-cadastro-autoriza`: todos no
escopo de `.ai/scope/T-0073.json`.

### O que mudou

- **Ficha do paciente** (`detail.tsx`):
  - sai a seção de consentimentos;
  - a unificação diz "Os identificadores ausentes e os vínculos serão unificados.";
  - a reativação de duplicado diz "Este cadastro não vai receber mensagens; elas seguem pelo cadastro correto.".
- **Configurações** (`settings.tsx`): saem os termos de consentimento, e a descrição passa a "Segurança e limites de uso
  para toda a rede.".
- **CRM:**
  - o aviso das oportunidades é um texto fixo, sem a consulta dos termos e sem o link de Configurações;
  - no "não quer mais receber", a pessoa "não volta para as listas desta finalidade".
- **Apagados:** `features/patients/consents.tsx`, `features/patients/consent-fields.tsx`,
  `features/admin/settings/terms.tsx` e `tests/patients/consents.test.tsx`. Nenhum outro arquivo usava esses
  componentes.
- **Testes:** a ficha sem consentimentos, Configurações sem termos, o aviso fixo (administrador e recepção, com e sem
  termo publicado) e os textos novos do "não quer mais receber".

### Segurança, LGPD e regras

- A tela não decide quem pode ser contatado: a API calcula os canais (`authorizedChannels`), e o "não quer mais
  receber" continua gravando o pedido na hora.
- A fachada continua com as rotas dos termos e do registro (sem uso na tela); nada foi apagado do banco.
- Nenhum dado pessoal em URL, `console` ou storage.

### Verificação

- **Codex (worktree da tarefa):** lint, typecheck, prettier e 3.172 testes da web (179 arquivos) sem erro.
- **Claude, na branch junta:** os mesmos 179 arquivos e 3.172 testes da web passaram.
