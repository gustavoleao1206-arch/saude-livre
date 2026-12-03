# Etapa 12 — M15 Administração SaaS (Fase A, análise)

> **Situação:** análise feita em 29/11/2026, a pedido do proprietário ("Inicie os módulos não iniciados").
>
> **Origem:** o plano inicial só dá o nome do módulo. O M01 deixou para cá:
> - o cadastro de redes novas;
> - a identificação da rede no login (ADR-0008: e-mail único no sistema inteiro);
> - a cobrança SaaS, que **não entra sem a autorização do proprietário**.
>
> **Decisões M15-1 a M15-4 aprovadas pelo proprietário em 29/11/2026**, todas como recomendadas (seção 8.1). A Fase B começa pela seção 9, depois do M10 e do M14.

## 1. Objetivo

Operar **várias redes** de clínicas no mesmo sistema, cada uma isolada das outras:
- criar, suspender, reativar e encerrar uma rede;
- deixar a mesma pessoa trabalhar em duas redes com o mesmo e-mail;
- mostrar a marca de cada rede;
- acompanhar o uso, sem que a plataforma leia os dados das redes.

## 2. O que já existe

| Peça | Situação |
|---|---|
| **Isolamento** | Todas as tabelas de negócio têm `tenant_id` e RLS forçado. Só três são globais: `tenants`, `permissions` (o catálogo) e `login_attempts` (só HMACs). A suíte de isolamento já testa o acesso cruzado entre redes |
| **Rotinas** | Rodam por rede pela `job_tenant_ids()`, que já pula a rede inativa |
| **Situação da rede** | `tenants.status` (`active` ou `inactive`). **O login e as sessões não conferem**: uma rede marcada como inativa continua entrando |
| **Criar rede** | `admin:bootstrap`: rede, primeiro CNPJ, primeira unidade, os 7 papéis e o administrador. **Recusa se já houver uma rede no banco**. Por isso a rede real foi para um banco próprio (`sl_real`) |
| **Login** | E-mail único no sistema inteiro (ADR-0008). Consequências: uma pessoa não usa o mesmo e-mail em duas redes, e o administrador de uma rede descobre que o e-mail existe em **alguma** outra (`409 identity.email_duplicate`) |
| **Por rede** | Configurações (sessão, MFA para todos, limites de uso), papéis do sistema pelo `db:seed`, catálogo de vacinas pelo `catalog:import-vaccines` |
| **Marca** | Fixa no web: a identidade da Saúde Livre (21/11) na barra, no login e nos impressos. O login mostra fixo "Ambiente de demonstração · dados fictícios" |
| **Produção** | ccasaude.com, um servidor e um banco |
| **Cobrança e e-mail** | Não existem |

## 3. Escopo proposto

### 3.1 Ciclo de vida da rede (M15a)

- **Criar:** um comando novo faz o que o `admin:bootstrap` faz, sem recusar quando já existe outra rede. Junto vêm:
  - os papéis do sistema;
  - o catálogo de vacinas da SBIm, se pedido;
  - a senha provisória do administrador, mostrada uma vez.
- **Suspender e reativar:** o login da rede suspensa é recusado com mensagem clara, as sessões abertas caem e as rotinas param. Os dados ficam intactos.
- **Encerrar:**
  1. exportação completa para o administrador da rede (portabilidade);
  2. a rede fica suspensa;
  3. os dados são eliminados depois do prazo combinado em contrato.

  A guarda legal dos registros, como os de vacinação, é da rede, que é a controladora. Por isso ela recebe a exportação antes da eliminação.

### 3.2 O mesmo e-mail em várias redes (M15b)

- O e-mail passa a ser **único por rede**: `@@unique([tenantId, email])`.
- **Login:** a pessoa digita o e-mail e a senha. A API confere a senha em cada conta com esse e-mail:
  - uma rede confere: entra direto, como hoje;
  - mais de uma: escolhe a rede;
  - nenhuma: a mesma recusa de hoje, com o mesmo tempo de resposta.

  **Quem não sabe a senha não descobre em quais redes o e-mail existe.**
- Cada rede continua com a própria senha, o próprio MFA e as próprias regras de sessão.
- Os contadores de tentativa continuam por e-mail e por origem (S1 do M01).
- Acaba o `identity.email_duplicate` entre redes.
- O ADR-0008 é revisto, e a suíte de isolamento ganha os casos do mesmo e-mail em três redes.

### 3.3 Console da plataforma (M15c)

- **Comandos no servidor**, como o `admin:bootstrap`, sem tela de super-administrador na internet:
  - criar, suspender e reativar rede;
  - listar as redes com o uso em números (unidades, usuários ativos, pessoas cadastradas e tamanho);
  - exportar.
- **Auditoria da plataforma:** uma tabela global só com eventos da plataforma (quem, quando, qual rede e o quê), sem dado de negócio.
- **Nenhum comando da plataforma lê dados de negócio das redes.** A exportação é a única exceção, pedida pela própria rede. Ela sai cifrada, é entregue ao administrador e fica registrada.

### 3.4 Marca por rede (M15d)

- Nome e logotipo da rede na barra lateral e nos impressos (cartão de vacinas, recibos).
- **Login:** a marca vem do endereço. Cada rede pode ter o próprio domínio apontado para o mesmo servidor, como ccasaude.com para a Saúde Livre. Num endereço sem rede, aparece a marca do produto.
- O aviso "Ambiente de demonstração" passa a aparecer só fora de produção.
- O logotipo é guardado no banco, com até 200 KB, e servido pela própria API, dentro da CSP.

### 3.5 Limites por rede (M15e)

- Número máximo de unidades e de usuários ativos, gravado pela plataforma, com aviso ao chegar perto.
- **Sem cobrança:** o limite é só operacional.

### 3.6 Suporte sem acesso da plataforma

- A equipe da plataforma não entra nas redes.
- Quando a rede quer ajuda, o administrador dela cria um usuário de suporte, com papel e **prazo de validade**, e tudo fica na auditoria dela. A validade do usuário é campo novo.

## 4. Fora do escopo

- **Cobrança, plano pago e meio de pagamento:** só com a autorização do proprietário.
- **Cadastro pela internet** (a rede se cadastra sozinha): pede cobrança, proteção contra abuso e e-mail.
- **Banco por rede:** o banco compartilhado com RLS já está testado. Banco próprio, só para um cliente grande, num passo futuro.
- **Tela web de super-administrador.**
- **Conta única com várias redes** (uma senha e um MFA para todas, trocando de rede como se troca de unidade): é a opção maior da M15-2.

## 5. Segurança e LGPD

- **Papéis na LGPD:** para uma rede de fora do grupo, a empresa da plataforma vira **operadora**, e a rede é a **controladora**. Antes da primeira rede de fora, o jurídico entrega:
  - contrato SaaS com as cláusulas de operador (LGPD, arts. 37 a 39);
  - lista de suboperadores, como a hospedagem;
  - aviso de incidente à rede, que comunica a ANPD em 3 dias úteis (Resolução CD/ANPD nº 15/2024);
  - devolução e eliminação no fim do contrato;
  - termos de uso e aviso de privacidade da plataforma.
- **Login:**
  - a conferência da senha em várias contas usa o mesmo piso de tempo, para não revelar quantas existem;
  - o argon2id roda uma vez por conta, com um teto de contas por e-mail;
  - a escolha da rede vale só para a sessão que acabou de conferir a senha.
- **Rede suspensa:** a conferência fica no login e na leitura da sessão (`auth_find_session` passa a trazer a situação da rede).
- **Comandos da plataforma:** rodam só no servidor, com o papel de migração, e tocam só `tenants`, a criação da rede e a auditoria da plataforma.
- **Exportação:**
  - cifrada, com a chave entregue por outro canal;
  - fora do Git e de pastas sincronizadas;
  - apagada do servidor depois da entrega.
- **Cópias de segurança:** a eliminação de uma rede só some das cópias quando elas vencem. O prazo fica no contrato.

## 6. Integrações e custos

| Item | Custo | Quem decide |
|---|---|---|
| Ciclo de vida, login, console, marca e limites | Nenhum | — |
| Domínio próprio de cada rede | Da rede, que já tem o seu (ccasaude.com) | A rede |
| Domínio neutro do produto, para vender a outras redes | Registro anual | O proprietário |
| Servidor maior, conforme as redes entram | Plano da hospedagem | O proprietário |
| Documentos jurídicos do SaaS | Assessoria jurídica | O proprietário |
| Cobrança | Fora do escopo | O proprietário |

## 7. Ordem sugerida

1. M15b (login) antes de qualquer segunda rede em produção, porque muda a tabela de usuários.
2. Depois M15a e M15c, que dependem dele para criar a rede ao lado de outra.
3. M15d e M15e por último.

## 8. Decisões do proprietário

| # | Tema | Recomendação |
|---|---|---|
| M15-1 | Para quem são as redes novas | **Criadas pela equipe da plataforma**, sem cadastro pela internet nem cobrança. Rede de fora do grupo só com os documentos jurídicos prontos |
| M15-2 | O mesmo e-mail em várias redes | **E-mail único por rede, com a rede escolhida depois da senha** |
| M15-3 | Console da plataforma | **Comandos no servidor**, sem tela de super-administrador |
| M15-4 | Marca | **Marca por rede:** logotipo e nome da rede na barra e nos impressos; no login, a marca do endereço |

### 8.1 Respostas do proprietário (29/11/2026)

| # | Decisão |
|---|---|
| M15-1 | **Redes criadas pela equipe da plataforma**, sem cadastro pela internet nem cobrança. Rede de fora do grupo só com o contrato SaaS e os documentos da LGPD prontos |
| M15-2 | **E-mail único por rede**, com a rede escolhida depois da senha |
| M15-3 | **Comandos no servidor**, com a auditoria da plataforma e sem tela de super-administrador |
| M15-4 | **Marca por rede** na barra e nos impressos; no login, a marca do endereço; "Ambiente de demonstração" só fora de produção |

## 9. Plano provisório

Números das tarefas e versão dos contratos definidos na hora da junção.

| Passo | Quem | O quê |
|---|---|---|
| Fase B | Claude | Revisão do ADR-0008, ADR da plataforma (comandos, auditoria, suspensão, exportação), contratos e migração |
| M15b | Claude | E-mail por rede, login com a escolha da rede e suíte de isolamento com três redes |
| M15a e M15c | Claude | Comandos de criar, suspender, reativar, listar e exportar, e a auditoria da plataforma |
| M15d e M15e | Claude | Marca e limites por rede: API, logotipo e conferência dos limites |
| Telas | Codex | Escolha da rede no login, mensagem da rede suspensa, marca da rede, configuração da marca e aviso dos limites |
| Integração | Claude | E2E de ponta a ponta com duas redes e o roteiro no README |

### 9.1 Situação da Fase B (01/12/2026, branch `feature/claude-m15-saas`)

| Passo | Situação |
|---|---|
| M15a e M15c: comandos e auditoria da plataforma | Feito (`408f860`, ADR-0026) |
| M15a e M15c: exportação da rede | Feito (`90ebf72`, ADR-0027): pedida no sistema, gerada no servidor, ZIP AES-256, senha por outro canal |
| M15b: o mesmo e-mail em várias redes | Feito (`743bb62`, ADR-0028, revê o ADR-0008), com a suíte de isolamento de três redes |
| M15d: marca por rede (API) | Feito (`e82f046`, ADR-0029) |
| M15e: limites por rede | Feito (`863ef84`, ADR-0031) |
| Telas | Tarefa do Codex `T-M15` (número na junção), com as fachadas do web prontas |
| Integração | E2E de ponta a ponta com duas redes e o roteiro no README, depois das telas |
| Encerramento da rede (passos 2 e 3: lacre e eliminação) | Na branch, em revisão (ADR-0034, sexta versão). `platform tenant-close --start` põe a rede em encerramento (não recebe mais dado novo; o login fica só para quem baixa e confirma a exportação final); `platform tenant-close` confere a exportação final contra o banco e lacra (`--reopen` desfaz o lacre); `platform tenant-addendum` entrega as oposições que chegaram depois da exportação final; `platform tenant-purge` elimina sem DDL, em etapas, 30 dias depois da confirmação do recebimento (M15-6 A), só com o lacre e as oposições entregues |

## 10. Perguntas ao proprietário (Fase B, 01/12/2026)

A análise e as decisões M15-1 a M15-4 não cobrem estes pontos de negócio. Recomendação marcada.

**Respondidas em 01/12/2026:** o proprietário aceitou a recomendação das quatro ("Sim pode juntar"): **M15-5 A, M15-6 A,
M15-7 A e M15-8 A**. O código segue as quatro. A M15-6 (eliminar os dados 30 dias depois da confirmação do
recebimento) é o passo 3 do encerramento, feito no ADR-0034.

**M15-5 — Exportação de uma rede suspensa.** O administrador da rede suspensa não entra no sistema, então não pede nem
baixa a exportação. O comando hoje recusa a rede suspensa.
- **(A) Recomendada.** A equipe da plataforma reativa a rede só pelo tempo da entrega, com o motivo registrado na
  auditoria da plataforma, e suspende de novo depois da confirmação do recebimento. (ADR-0034: no encerramento, o
  começo faz isso com o acesso ainda mais restrito, só para baixar e confirmar, e o lacre suspende de novo.)
- (B) A rede suspensa deixa o administrador entrar só na tela da exportação. Muda o login e a sessão, e a superfície
  de ataque fica maior.
- (C) A equipe da plataforma entrega o arquivo fora do sistema, em mídia, e o arquivo sai do servidor.

**M15-6 — Prazo para eliminar os dados depois do encerramento** (passo 3 do encerramento, seção 3.1). Até o contrato
SaaS existir, é o prazo padrão do contrato.
- **(A) Recomendada.** 30 dias depois da confirmação do recebimento da exportação: dá tempo de pedir de novo e segue a
  minimização da LGPD. As cópias de segurança somem quando vencem.
- (B) 90 dias depois do encerramento, confirmada ou não a exportação.
- (C) Prazo de cada contrato, sem padrão.

**M15-7 — Limites das redes novas.**
- **(A) Recomendada.** Sem limite até haver decisão comercial: o limite é só operacional (seção 3.5), e a equipe da
  plataforma o grava quando quiser, com `platform tenant-limits`.
- (B) Um padrão para toda rede nova, por exemplo 5 unidades e 50 usuários ativos.

**M15-8 — Prazos da exportação.** O padrão técnico de hoje: 30 dias para a plataforma gerar o pedido, 72 horas para
baixar e até 5 downloads.
- **(A) Recomendada.** Manter.
- (B) Prazo maior para baixar, de 7 dias. O arquivo cifrado fica mais tempo no servidor e nas cópias de segurança.
