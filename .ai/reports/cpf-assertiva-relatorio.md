# Consulta de CPF pela Assertiva, só com o CPF — relatório (14/12/2026)

**Decisão:** ADR-0046 (substitui a parte do fornecedor e da ordem da tela do ADR-0012).
**Contratos:** 0.56.0. **Tela:** T-0086 (Codex), parecer em `.ai/reports/T-0086-review.md`.
**Branch:** `feature/claude-cpf-assertiva`. **`develop`:** ff427d40 (merges 62994603 e ff427d40; CI 49340450955
verde). **`main`:** 82b9e470 (release; CI 49350703304 verde na 2ª tentativa). **Sem migração.** **No ar desde 14/12/2026 às 20h05** (`producao` c499b6fe, `main`
1415dc76), desligada até as variáveis no Coolify; o primeiro teste real é com o CPF do proprietário.

## O pedido

Em 14/12/2026 o proprietário contratou a Assertiva (produto Localize) no lugar do Serpro, com o Client ID e a Secret
Key em mãos, e decidiu: "Na tela, buscar só pelo CPF. O nome e a data de nascimento vêm preenchidos, e a data continua
obrigatória para salvar." Ele aprovou a finalidade 1 (confirmação de identidade) e o uso de só o nome e a data de
nascimento da resposta. Telefones, e-mails e endereços são descartados, sem mostrar nem guardar.

## O que entrou

### Decisão (ADR-0046)
- A Assertiva como operadora, a finalidade 1 fixa no código e a minimização (só `nome` e `dataNascimento`).
- A resposta não é guardada. O limite de 20 por hora e 100 por dia por pessoa continua. A auditoria não guarda o CPF,
  o nascimento, o nome, o protocolo nem o token.
- As pendências do proprietário para a LGPD: o contrato de operadora, o aviso na política de privacidade e o registro
  no inventário de dados.
- O ADR-0012 ficou marcado como substituído nessa parte.

### Contratos (0.56.0)
- `PatientCpfLookupRequest`: `birthDate` opcional (aceita só para a aba aberta durante a publicação; a API não a usa).
- `PatientCpfLookupResult`: ganha `birthDate` (`AAAA-MM-DD` ou `null`). `situation` e `socialName` já eram anuláveis e
  ficam `null` com a Assertiva.
- `CpfLookupSource`: ganha `assertiva`. OpenAPI e tipos do cliente regerados. Changelog em `.ai/contracts/CHANGELOG.md`.

### API
- **`CPF_LOOKUP_PROVIDER=assertiva`**, com `ASSERTIVA_CLIENT_ID` e `ASSERTIVA_CLIENT_SECRET`.
  - A API se recusa a subir com `assertiva` sem as duas chaves, e também fora de produção (no desenvolvimento, só a
    simulada, com dados fictícios). As chaves sozinhas não ligam nada.
  - O `.env.example` traz só os nomes, comentados e sem valores.
- **`AssertivaCpfLookupProvider`** (`apps/api/src/modules/patients/cpf-lookup/cpf-lookup.provider.ts`):
  - token OAuth2 (`client_credentials`, HTTP Basic sem dupla codificação) guardado na memória até 10 s antes do
    `expires_in` (ou a metade, se curto; 60 s sem o campo). Pedidos simultâneos esperam o mesmo token;
  - no 401 da consulta, o token é renovado uma vez e a consulta, repetida uma vez;
  - `fetch` nativo, sem pacote novo; os mesmos 5 s de antes valem para o token e a consulta juntos;
  - sem nova tentativa em 5xx ou tempo esgotado (cada consulta pode ser cobrada); `redirect: 'error'`;
  - nome genérico de cliente (`cpf-lookup/1.0`).
- **A URL leva o CPF na query.** Nenhuma URL, corpo, token ou causa original vai para log, erro ou auditoria: os
  erros viram `CpfLookupUnavailableError` com um motivo fixo e o status HTTP, sem `cause`. O aviso no log
  (`CpfLookup`) traz só esses dois campos. Segunda barreira: `access_token`, `clientSecret`, `nome` e
  `dataNascimento` entraram nas chaves ocultadas do logger.
- **Leitura da resposta:** só `resposta.dadosCadastrais.cpf`, `nome` e `dataNascimento` (objeto ou lista com um item).
  O resto é descartado pelo esquema. O nome perde os caracteres de controle e fica em 150 caracteres. A data
  `dd/mm/aaaa` vira ISO; inválida, futura ou antes de 1900 vira `null`. O CPF da resposta, quando vem, tem de ser o
  pedido, senão a consulta é indisponível.
- **Resultados:** 200 com nome → encontrado; 200 sem `dadosCadastrais` ou sem nome, e 404 → não encontrado; 400, 401
  depois da renovação, 403, 422, outros 4xx, 5xx, rede, JSON inválido, outro CPF e tempo esgotado → 
  `patient.cpf_lookup_unavailable` (503), sem bloquear o cadastro.
- **Simulada** (só com o CPF): `999…` fora do ar, `000…` não encontrado, os outros com um nome e uma data fictícios
  fixos para o mesmo CPF (ano 1950 a 2009, dia 1 a 28).

### Web
- **API fictícia** (`src/mocks/patients/data.ts`) com as mesmas regras da simulada; o README do mock atualizado.
- **Tela (T-0086, Codex):** ver o parecer.
- **E2E com mocks** (`e2e/cpf-lookup.spec.ts`): só o CPF no corpo, o nome e a data preenchidos, o diálogo de escolha,
  não encontrado e fora do ar, axe e 375 px sem rolagem.

### Documentação
- `infra/production/README.md`: as três variáveis na tabela do Coolify e a seção "Consulta de CPF (Assertiva)".
- `docs/homologacao/02-m08-registro-de-aplicacoes.md`: a Parte K refeita para a busca só com o CPF.
- `ROADMAP.md` e `DEVELOPMENT_STATUS.md`.

## Testes

Rodados na `feature/claude-cpf-assertiva` (com a T-0086 integrada), como na CI, com um banco de teste só desta sessão
(`sl_integ_cpf_test`, todas as migrações aplicadas):

- `pnpm format:check` (Prettier na raiz), `pnpm lint` e `pnpm typecheck`: exit 0, sem avisos.
- `pnpm contracts:openapi`: nenhuma diferença em `packages/contracts`.
- Contratos: **444/444** (33 arquivos), com `cpf-lookup.test.ts` (2 testes novos).
- API, provedor e ambiente: `cpf-lookup.provider.test.ts` (**22 testes**, com servidor HTTP falso: cabeçalhos, corpo,
  cache do token, renovação no 401, cada status, JSON inválido, outro CPF, tempo esgotado, conexão recusada,
  redirecionamento; depois de cada teste, nenhum dado sensível nos avisos do log) e `env.test.ts`.
- API, a suíte inteira (`pnpm --filter @sl/api test`, no `sl_integ_cpf_test`): **1.776 aprovados e 30 pulados**
  (162 arquivos aprovados e 5 pulados), com `test/patients/cpf-lookup.e2e.test.ts` (2) e o ataque de isolamento da rota.
- Web, a suíte inteira: **3.623/3.623** (210 arquivos); `tests/patients` e `tests/appointments`: 379/379.
- E2E com mocks (Chromium e Firefox, `WEB_PORT=3460`): **385 aprovados, 2 pulados e 8 falhas** de tempo esgotado com a
  máquina carregada (a suíte da API rodava junto), nenhuma em pacientes; as 8 passaram de novo (**8/8**, 2
  processos). `e2e/cpf-lookup.spec.ts`: **4/4**. O E2E de ponta a ponta (API real, build de produção) roda na CI.
- `pnpm audit --prod --audit-level high`: exit 0.
- gitleaks nos commits da branch: nenhum vazamento. Os valores fictícios dos testes (`cliente-ficticio-…`,
  `segredo-ficticio-…`, `token-ficticio-…`) têm uma exceção estreita no `.gitleaks.toml`.
- HawkScan (DAST): não rodou, porque esta máquina não tem a `HAWK_API_KEY`.

Fora do escopo, mas na mesma branch: `tests/stock/attachments-files.test.tsx` falhava desde 13/12 por depender da data
de hoje (o segundo `resetSuppliesStore()` limpava o relógio da API fictícia). Corrigido só no teste, numa linha
(`21f37da5`).

**CI da `develop`.** A primeira execução (49326953551, merge 62994603) passou em tudo, menos num teste de ponta a ponta
da agenda: `e2e/calendar-real.spec.ts` › "a visão de mês e de semana…" (os de pacientes passaram; com mocks, 395/395).
Não havia violação nenhuma: pelo rastro, o axe levou cerca de 10 s na grade da semana (7 dias com todos os horários) e
o `toPass` de 10 s venceu no fim da primeira análise, nas duas tentativas. O prazo do `toPass` desse spec passou a 30 s
(só no teste). A segunda execução (49340450955, ff427d40) passou inteira.

**CI da `main`.** A release 82b9e470 (49350703304) foi cancelada na 1ª tentativa ao bater o limite de 60 minutos do
job, no meio do E2E, sem falha; a 2ª tentativa passou inteira em 54 minutos. O job está perto do limite (a sessão do
estoque também viu isso): vale rever o `timeout-minutes` ou dividir o E2E num job próprio.

## Para a publicação (sessão principal)

- **Variáveis no Coolify** (o proprietário cola; nunca na conversa nem no repositório):
  - `CPF_LOOKUP_PROVIDER` = `assertiva`
  - `ASSERTIVA_CLIENT_ID` = o Client ID da Assertiva
  - `ASSERTIVA_CLIENT_SECRET` = a Secret Key da Assertiva
- Sem migração. Nada muda no ar enquanto `CPF_LOOKUP_PROVIDER` não for trocado: o padrão em produção continua
  `disabled`.
- **Primeiro teste real:** o CPF do próprio proprietário, em "Pacientes › Novo cadastro" › "Buscar dados do CPF".
  Se falhar, o log da API mostra `Consulta de CPF na Assertiva indisponível` com o motivo e o status:
  - `token recusado` 401/403: as chaves;
  - `consulta recusada` 403: a liberação da finalidade 1 no Localize;
  - `consulta recusada` 422 com um CPF que existe: avisar o Claude (a documentação não diz o que a Assertiva devolve
    para o CPF não encontrado);
  - `resposta fora do formato esperado`: avisar o Claude, com o status, sem copiar a resposta.

## Pontos a conferir no primeiro teste real

- O formato de `dadosCadastrais.cpf` (a API compara só os dígitos).
- O que vem para um CPF não encontrado (200 vazio, 404 ou 422).
- O `expires_in` real do token.
- O nome vem como a Assertiva grava (em geral, maiúsculas). A pessoa confere e pode corrigir.
- (ADR-0047) Se o primeiro endereço da lista é o atual: a Assertiva não informa a data dos endereços.
- (ADR-0047) Se os telefones da própria pessoa vêm com `relacao: "Direto"`. Se vierem com outro rótulo, nenhum
  telefone é preenchido, e a regra precisa de ajuste. Conferir também o formato do `numero`.

## Pendências do proprietário (LGPD, antes de ligar)

1. O contrato com a Assertiva como operadora.
2. O aviso na política de privacidade: o CPF é consultado na Assertiva para confirmar a identidade e completar o
   cadastro com o nome da mãe, o telefone e o endereço, que a pessoa confere (ADR-0047).
3. O registro no inventário de dados, também com os dados novos (nome da mãe, telefones e endereço).
4. (ADR-0047) Confirmar com quem cuida da LGPD que a finalidade 1 cobre o preenchimento dos contatos. Se não cobrir, a
   troca para a finalidade 5 pede outro ADR e a decisão do proprietário.

## 15/12/2026 — a consulta preenche também a mãe, os telefones e o endereço (ADR-0047)

**No ar desde 15/12/2026 às 12h20** (`producao` c36101e5, `main` d9daa8c5, deploy 117). A consulta está ligada desde
14/12 às 22h48, quando o proprietário colou as variáveis no Coolify.

**Pedido do proprietário:** "Quando digitar o cpf deverá também cadastrar o nome da mae os dados telefonicos e
endereco mais recente".

**O que entrou:**
- **Mesma consulta:** a mesma chamada à Assertiva, com a finalidade 1, sem custo a mais. A referência da Localize
  (lida em 15/12) mostra que a resposta já traz `dadosCadastrais.maeNome`, `telefones.moveis[]`/`fixos[]` (com
  `aplicativos.whatsApp`) e `enderecos[]`.
- **Regras da API:**
  - a mãe é limpa como o nome;
  - até dois telefones da própria pessoa (relação "Direto" ou sem relação), em E.164: o WhatsApp é o primeiro
    celular com WhatsApp, e o telefone é o primeiro outro número (celulares, depois fixos);
  - o primeiro endereço da lista, com o tipo de logradouro por extenso e o CEP e a UF conferidos;
  - o resto continua descartado.
- **Contratos 0.58.0:** `PatientCpfLookupResult` ganha `motherName`, `phones` e `address`.
- **Tela (T-0088, Codex, aprovada com um ajuste do revisor):**
  - campo vazio é preenchido;
  - igual sem diferença de caixa ou acento fica como foi digitado;
  - diferente vai para o diálogo;
  - o endereço é um bloco, e "Mãe não declarada" entra na escolha;
  - menor de idade não recebe telefone;
  - o CEP preenchido não dispara a consulta do CEP.
- **Simulada e API fictícia:**
  - contatos fictícios: a mãe, `(82) 3333-XXXX`, `(82) 99999-XXXX` e um endereço em Maceió;
  - o CPF começando com `001` vem sem contatos.
- Sem migração e sem variável nova. As variáveis do Coolify são as mesmas.

**Testes:**
- provedor: 25;
- contratos: 449;
- pacientes na API: 94 (no `sl_integ_cpf_test`);
- tela: 54 cenários;
- pacientes e agenda no web: 405;
- E2E da consulta com mocks: 4/4, com axe, a 375 e a 1440 px.

Os números da suíte inteira e da CI estão no `DEVELOPMENT_STATUS.md`.

## 15/12/2026, tarde — também o sexo e o e-mail (ADR-0048)

**No ar desde 15/12/2026 às 16h51** (`producao` 6019c3a1, `main` 5f4e71a9, deploy 118), junto com o saldo inicial na
implantação do estoque.

**Pedido do proprietário:** "Falta incluir o sexo e o e-mail atualizado".

**O que entrou:**
- **Leitura da resposta** (a mesma consulta, finalidade 1, sem custo a mais):
  - `dadosCadastrais.sexo` (`Masculino`/`M` → masculino, `Feminino`/`F` → feminino; outro valor, vazio);
  - o primeiro e-mail válido de `emails[]`, em minúsculas e até 254 caracteres. Os `emailsAdicionados` continuam de
    fora.
- **Contratos 0.59.0:** `sex` e `email` no `PatientCpfLookupResult`.
- **Tela (T-0089, Codex, aprovada sem ajustes):**
  - as regras da T-0088 para os dois campos;
  - o sexo para todas as idades;
  - o e-mail, não para menor.
- **Simulada e API fictícia:** o sexo do primeiro nome e `pessoa.XXXX@exemplo.test`; o CPF com `001` vem sem e-mail.

**Pontos a conferir no primeiro teste real** (somam-se aos de cima):
- o formato do `sexo` (por extenso ou abreviado);
- se o primeiro e-mail é o atual.

**Testes:**
- provedor: 27;
- contratos (consulta): 4;
- API da consulta (no `sl_integ_cpf_test`): 2;
- mock: 4;
- tela: 65 cenários;
- pacientes e agenda no web: 416;
- E2E da consulta: 4/4, com axe, a 375 e a 1440 px.

