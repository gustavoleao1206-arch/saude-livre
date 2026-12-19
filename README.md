# SAÚDE LIVRE CRM

Sistema de gestão das clínicas Saúde Livre (rede multiunidade de vacinação). Repositório privado — fonte oficial do código.

- Arquitetura: [`ARCHITECTURE.md`](ARCHITECTURE.md) · Roadmap: [`ROADMAP.md`](ROADMAP.md) · Status: [`DEVELOPMENT_STATUS.md`](DEVELOPMENT_STATUS.md)
- Homologação dos módulos prontos: [`docs/homologacao/`](docs/homologacao/README.md) (roteiros do proprietário, 02/12/2026)
- Regras de trabalho do Claude Code: [`CLAUDE.md`](CLAUDE.md) (gestão e arquitetura), [`apps/web/CLAUDE.md`](apps/web/CLAUDE.md) (frontend) e [`apps/api/CLAUDE.md`](apps/api/CLAUDE.md) (API)

## Pré-requisitos

| Ferramenta | Versão | Instalação (macOS) |
|---|---|---|
| Node.js | 26 LTS (`.nvmrc`) | `brew install node` |
| pnpm | 12.15 | `npm install -g pnpm@12.15.0` |
| Docker Desktop | atual | <https://www.docker.com/products/docker-desktop/> |
| Git + GitHub CLI | atual | `brew install git gh` |
| gitleaks | 8.x | `brew install gitleaks` |

## Instalação em um computador novo

```bash
gh repo clone <dono>/saude-livre-crm
cd saude-livre-crm
pnpm setup
```

O `pnpm setup` (arquivo `scripts/setup.sh`): verifica as ferramentas, cria o `.env` com **senhas aleatórias locais**, instala as dependências com o lockfile congelado, sobe o PostgreSQL 18 no Docker (porta 5433, só localhost), aplica migrações em `sl_dev` e `sl_test`, compila os contratos, semeia o catálogo de permissões, instala os hooks do Git e o navegador do Playwright. Depois, siga [Testar o Módulo 01 sozinho](#testar-o-módulo-01-sozinho) (ligar o sistema, criar a rede e entrar).

## Uso diário

```bash
pnpm dev            # web http://localhost:3100 · API http://localhost:3333/api/v1/health
pnpm check          # formatação, lint, tipos, testes, contratos, segredos, audit
pnpm check --e2e    # idem + E2E (Playwright, com acessibilidade)
pnpm db:up | db:down
pnpm db:backup      # backup de sl_dev em ~/Backups/saude-livre-crm (fora do Git)
pnpm db:restore <arquivo.dump>
pnpm db:reset:dev   # zera o sl_dev (pede o nome do banco; backup antes) para refazer o primeiro acesso
```

Documento OpenAPI (somente fora de produção): <http://localhost:3333/api/openapi.json>.

## Testes E2E (Playwright)

O web sempre roda o caminho real de integração: `proxy.ts` (IP do cliente; área logada sem cookie de sessão → `/login`), cada página do grupo `(app)` validando a sessão com `GET /api/v1/me` no servidor (`requireSession()`), o repasse `/api/*` (route handler) e o cliente do navegador com CSRF. Muda só a API do outro lado:

| Modo | Comando | API | Specs |
|---|---|---|---|
| Com mocks (padrão) | `pnpm test:e2e` (ou `WEB_PORT=3203 pnpm --filter @sl/web test:e2e`) | **fictícia** (`apps/web/e2e/support/fake-api.ts`, sobe sozinha na porta `WEB_PORT + 1000`) | todos, menos os `*-real` |
| De ponta a ponta | `pnpm test:e2e:fullstack` | **real** + banco `sl_dev` **zerado** e semeado com `admin:bootstrap --demo` (depois, `pnpm db:reset:dev` devolve o banco vazio) | `e2e/fluxo-real.spec.ts`, `admin-real`, `patients-real`, `supplies-real`, `commerce-real`, `finance-real` e `applications-real`, nessa ordem |

- `pnpm test:e2e:fullstack` (`scripts/e2e-fullstack.sh`) apaga os dados de tenant do banco do `.env` (só aceita `*_dev`/`*_test`), roda `scripts/e2e-seed.sh` (catálogo + rede de demonstração, senha provisória num arquivo temporário 0600), sobe a API compilada (com `TRUST_PROXY=loopback`) e roda o Playwright com `E2E_FULLSTACK=1` e o web com `WEB_TRUSTED_PROXY_HOPS=1` — o teste faz o papel do proxy de borda, mandando o `X-Forwarded-For` de cada navegador, e confere o IP de cada um em "Sessões ativas". Portas padrão: web 3190 e API 3390 (`WEB_PORT=3203 E2E_API_PORT=3334 pnpm test:e2e:fullstack` para outras); precisam estar livres. Com `CI=1`, web em build de produção e API em `NODE_ENV=production` (cookies `__Host-`). Para preservar o `sl_dev` (por exemplo, com o CRM aberto em :3100), rode a partir de outra worktree com o banco de testes no ambiente: `DATABASE_URL` e `DATABASE_MIGRATION_URL` apontando para o `sl_test` têm prioridade sobre o `.env`.
- Manualmente: `bash scripts/e2e-seed.sh /tmp/sl-admin.txt`, API no ar com `APP_ORIGIN=http://localhost:<WEB_PORT>` e então `E2E_FULLSTACK=1 E2E_CREDENTIALS_FILE=/tmp/sl-admin.txt API_INTERNAL_URL=http://127.0.0.1:<porta da API> WEB_PORT=<porta> pnpm --filter @sl/web test:e2e`. O fluxo troca a senha e cadastra o MFA: para repetir, semeie de novo.
- `admin-real.spec.ts` (projeto `fullstack-admin`, dependente do `fullstack`) continua com a conta do administrador que o `fluxo-real` preparou: a senha atual, o segredo TOTP e o último passo usado vão num arquivo 0600 ao lado do arquivo de credenciais (`<E2E_CREDENTIALS_FILE>.estado.json`, ou `E2E_STATE_FILE`; `e2e/support/fullstack-state.ts`). Cobre CNPJ e unidade, usuário de Recepção com a senha provisória exibida uma vez (primeiro acesso, menu sem Administração, `/usuarios` sem acesso), nova senha provisória e desativação, papel de unidade (permissões só de rede bloqueadas), configurações de segurança e a auditoria dessas ações.
- `supplies-real.spec.ts` (projeto `fullstack-supplies`, depois do `fullstack-patients`) cobre a Etapa 3 de ponta a ponta com duas pessoas. O administrador cadastra pela API a vacina, a apresentação, o fornecedor e um Gerente de unidade, que faz o primeiro acesso com MFA. Depois:
  - pedido criado e submetido pelo administrador, aprovado pelo Gerente e marcado como enviado;
  - recebimento pelo XML da NF-e com o item do pedido de `GET /stock/receipts/options` (Idempotency-Key no POST; nada do XML em URL, storage ou corpo);
  - perda acima do limite aprovada pelo Gerente;
  - inventário cego aprovado pelo Gerente;
  - recolhimento que recusa liberar bloqueio do lote (`stock.lot_recalled`) e devolve as doses ao encerrar.
- `commerce-real.spec.ts` (projeto `fullstack-commerce`, depois do `fullstack-supplies`) cobre a Etapa 4a de ponta a ponta com três pessoas. O administrador prepara pela API as vacinas, o serviço e os preços, as contas (banco, caixa e cofre), a conta de recebimento, a maquininha com as taxas, a pagadora e o beneficiário. Cria também um Gerente (com MFA) e um Caixa. Depois:
  - o Caixa abre o caixa, e a sessão dele não traz o esperado;
  - fluxo A dentro da alçada, com dinheiro, crédito parcelado e recibo sem CPF;
  - fluxo B acima da alçada, aprovado pelo Gerente e pago por PIX (a confirmar pelo banco);
  - troca de vacina com a diferença recebida;
  - correção de pagamento aprovada e recebida de novo no débito;
  - cancelamento com devolução em dinheiro e estorno no cartão;
  - fechamento cego com diferença, conferido pelo Gerente;
  - nenhum dado pessoal em URL.
- `finance-real.spec.ts` (projeto `fullstack-finance`, depois do `fullstack-commerce`) cobre a Etapa 4b de ponta a ponta com o administrador e uma pessoa do Financeiro (com MFA). O administrador prepara pela API o serviço, a conta bancária, a categoria de despesa e o saldo inicial do cofre, que o Financeiro aprova. Depois:
  - o Financeiro cadastra a empresa e o contrato pela tela e o ativa;
  - venda à empresa pelo contrato, com a fatura em 2 parcelas e sem "Receber";
  - baixa agrupada da fatura no banco, e o estorno da 2ª parcela pelo administrador (quem registrou não estorna);
  - conta a pagar manual em 3 parcelas: aprovação por outra pessoa, teto de juros (decisão 29), baixa em parte e abatimento do saldo (decisão 31);
  - depósito do cofre no banco que quem registrou não confirma com diferença (decisão 30), e o extrato do banco;
  - fluxo de caixa e alertas;
  - nenhum CNPJ, razão social nem contato em URL.
- `applications-real.spec.ts` (projeto `fullstack-applications`, depois do `fullstack-finance`) cobre a Etapa 5 (M08). Pela API, o administrador acha uma vacina com saldo na unidade, cria o preço, uma pessoa adulta e uma venda confirmada para aplicar agora, cria a pessoa com o papel Aplicador na unidade e cadastra o COREN dela (ninguém cadastra o próprio). Pela tela, a Aplicadora faz o primeiro acesso, a dose aparece na fila dela, e a aplicação passa pelos passos até o comprovante com o registro. Ela não abre a ficha do paciente (o papel não tem a leitura de pacientes). O administrador abre a aba Cartão de vacinas: a dose está no espaço da gripe (a vacina do teste vai para essa linha no catálogo), com o lote, a Aplicadora e o COREN, e a capa traz o CPF mascarado. Ele estorna com motivo, e o espaço fica vazio. Nada da pessoa vai em URL.
- Vendas, caixa e financeiro nos E2E com mocks (`e2e/support/fake-commerce-api.ts`): a API fictícia em memória `src/mocks/commerce` responde por HTTP, por mundo e no mesmo tenant fictício de suprimentos (a venda lê as vacinas do catálogo).
- Suprimentos e estoque nos E2E com mocks (`e2e/support/fake-supplies-api.ts`): a massa da API fictícia em memória `src/mocks/supplies` é **por mundo** (o contexto do navegador, que vai no token do `useProfile`) e é compartilhada pelos perfis do mesmo teste. É assim que o Aplicador registra e o Gerente aprova.
- Localmente o Playwright reaproveita um servidor que já esteja na `WEB_PORT`: use uma porta livre para não testar contra um `pnpm dev` ligado a outra API. `API_INTERNAL_URL` e `WEB_TRUSTED_PROXY_HOPS` são lidos em execução (o `/api/*` é um route handler, não um rewrite gravado no build).
- Perfis de demonstração nos E2E com mocks: a API fictícia aceita o cookie de sessão `perfil-<admin|gerente|auditor|recepcao|aplicador>` (helper `useProfile` em `e2e/support/env.ts`). As rotas de administração da API fictícia (`e2e/support/fake-admin-api.ts`) usam o mock `src/mocks/admin/data.ts` com uma massa fictícia **por sessão**: cada teste que precisa de massa limpa abre a própria sessão (`useProfile`). O parâmetro `?profile=` da URL não vale mais. O cookie `falha-<forbidden|internal|limite>` faz o `GET /me` responder 403/500/429 (helper `useFailingSession`), e `GET /api/v1/e2e/echo` (só na API fictícia) mostra os cabeçalhos que chegaram à API.

## IP do cliente (borda → web → API)

A API identifica o cliente por `req.ip` (limites por IP, `sessions.ip`, `ipHint` da auditoria e de "Sessões ativas"), e todo o tráfego chega a ela vindo do web. Por isso o web informa à API **um único IP confiável** (`apps/web/src/lib/api/forwarding.ts`):

- `WEB_TRUSTED_PROXY_HOPS` (web): quantos proxies confiáveis há **na frente** do web. `0` (padrão) = acesso direto: o `proxy.ts` descarta o `X-Forwarded-For` do navegador e vale o IP do socket. `1` = um proxy de borda que **acrescenta** o IP do cliente ao `X-Forwarded-For` (Traefik/Coolify): vale a última entrada; o que o cliente escreveu à esquerda é descartado. Com valor > 0, o web não pode ser alcançável sem passar pela borda.
- `X-Real-IP` e `Forwarded` nunca seguem para a API; o `/api/*` e o `serverApi` (chamadas do servidor, como o `GET /me` das páginas) repassam o mesmo IP e o `User-Agent` do navegador.
- `TRUST_PROXY` (API): em quem a API confia para ler o `X-Forwarded-For` (`app.set('trust proxy', …)` do Express, validado em `apps/api/src/core/config/env.ts`; valor inválido impede a API de subir). Aceita:
  - `false` (padrão): nenhum proxy; vale o IP do socket — desenvolvimento com acesso direto;
  - número de saltos (`0` a `10`, ex.: `1`): confia nos N saltos mais próximos, **venham de onde vierem** — só é seguro se nada além do web alcança a API;
  - lista separada por vírgulas de `loopback`, `linklocal`, `uniquelocal`, IPs ou CIDRs (ex.: `loopback` ou `10.0.1.0/24`): confia só em quem conecta a partir delas — **o recomendado**, porque um cliente que chegasse à API por outro caminho não conseguiria escolher o próprio IP;
  - `true`: confia na cadeia inteira (`req.ip` passa a ser a entrada mais à esquerda, que o cliente escreve). Mantido por compatibilidade; **não use em produção**.

### Configuração de produção (Coolify/Traefik)

```
navegador ──► Traefik (borda do Coolify) ──► web (Next) ──► API (NestJS)
              acrescenta o IP do cliente      WEB_TRUSTED_PROXY_HOPS=1    TRUST_PROXY=loopback
              ao X-Forwarded-For              reduz o XFF a um único IP   (ou o IP/CIDR do web)
```

1. **Borda → web:** só o Traefik publica a porta do web (sem porta do container exposta no host). O web roda com `WEB_TRUSTED_PROXY_HOPS=1`: vale a última entrada do `X-Forwarded-For`, a que o Traefik grava; o que o cliente escreveu à esquerda é descartado.
2. **Web → API:** a API **não tem domínio nem rota no Traefik** e não publica porta; só o web a alcança, por `API_INTERNAL_URL`.
   - web e API no mesmo container/host: `API_HOST=127.0.0.1`, `API_INTERNAL_URL=http://127.0.0.1:3333` e `TRUST_PROXY=loopback`;
   - containers separados na rede interna do Coolify: `API_HOST=0.0.0.0` (só na rede interna), `API_INTERNAL_URL=http://<serviço-da-api>:3333` e `TRUST_PROXY` com o IP ou a sub-rede do container do web (ex.: `TRUST_PROXY=10.0.1.0/24`). `uniquelocal` também funciona se a rede for exclusiva dos dois; `TRUST_PROXY=1` só se nada além do web alcançar a API.
3. **Conferência após o deploy:** em "Meu perfil" → "Sessões ativas", a sessão atual mostra o início do IP público de quem acessou (não o do Traefik nem o do web). Com um IP errado, os limites por IP de toda a rede caem num balde só (ou ficam forjáveis).

Testes: `apps/api/src/core/config/env.test.ts` (valores aceitos e recusados) e `apps/api/test/http/trust-proxy.e2e.test.ts` (IP gravado na sessão e baldes do limite por IP: clientes diferentes atrás do web têm baldes separados; `X-Forwarded-For` forjado sem proxy confiável não separa baldes). O `pnpm test:e2e:fullstack` e a CI sobem a API com `TRUST_PROXY=loopback`.

## Testar o Módulo 01 sozinho

> **O menu mudou em 18/12/2026.** Alguns passos abaixo ainda citam o menu antigo (por exemplo, "Vendas e caixa → Caixa"). A tabela "caminho antigo → caminho novo" está em [docs/homologacao/README.md](docs/homologacao/README.md#11-o-menu-mudou-em-18122026).

Roteiro para o proprietário homologar o Módulo 01 (núcleo administrativo) no próprio computador, sem ajuda de um programador. Os comandos vão no aplicativo **Terminal**, dentro da pasta do projeto (`cd` até a pasta `saude-livre-crm`). Use só **dados fictícios** (nomes, e-mails e CNPJs de teste).

### 1. Preparar o computador (uma vez)

1. Abra o **Docker Desktop** e espere aparecer "Engine running".
2. No Terminal: `pnpm setup`. Ele instala tudo, cria o banco e termina com "Pronto!". Pode rodar de novo quando quiser: não apaga nada.

### 2. Ligar o sistema

```bash
pnpm dev
```

Deixe **esse Terminal aberto**: é o sistema funcionando (para desligar, `Ctrl+C`). Quando aparecer `Ready`, o endereço de acesso é <http://localhost:3100/login>. Para os próximos comandos, abra **outra aba** do Terminal (`Cmd+T`) na mesma pasta.

### 3. Zerar o banco para começar do zero

```bash
pnpm db:reset:dev
```

- O comando mostra o banco que vai apagar e pede para você **digitar o nome dele** (`sl_dev`). Qualquer outra resposta cancela, e nada é apagado.
- Antes de apagar, salva um **backup** automático em `~/Backups/saude-livre-crm`. Depois apaga redes, CNPJs, unidades, usuários, papéis, sessões, MFA, auditoria e, desde o Módulo 02, pessoas, responsáveis, consentimentos e termos, e grava de novo o catálogo de permissões. O banco fica como logo depois do `pnpm setup`.
- Use quando quiser refazer o teste do início, quando o passo 4 disser que **já existe uma rede**, ou depois de `pnpm test:e2e:fullstack` (esse teste automático deixa no banco uma rede de demonstração cuja senha já foi descartada).
- Proteções: só aceita banco cujo nome termina em `_dev`, no PostgreSQL do Docker do projeto (`127.0.0.1:5433`). Nunca toca o `sl_test` (banco dos testes automáticos) nem o PostgreSQL do Homebrew (porta 5432). A opção `--yes` pula a pergunta e existe **só para automação documentada**: não use no dia a dia.
- Pode deixar o `pnpm dev` ligado. Se o navegador estava logado, ele volta para o login.

### 4. Criar a rede e o administrador (primeiro acesso)

```bash
pnpm --filter @sl/api admin:bootstrap
```

O comando faz perguntas, uma por vez: nome da rede, CNPJ, razão social, nome fantasia (opcional), dados da primeira unidade (nome, código como `MCZ-01`, cidade, UF, fuso horário sugerido pela UF, CNES opcional), **nome do administrador** e e-mail. No nome do administrador, o padrão já é **Luis Thiago Leão Amorim**: basta apertar `Enter`. Para testar, use um CNPJ fictício válido, por exemplo `11.222.333/0001-81`. No fim, ele mostra o resumo e pergunta `Criar a rede com estes dados? [s/N]`: responda `s`.

Em seguida, aparece a **senha provisória**, uma única vez. Anote-a: vale 72 horas.

- **Atalho com dados prontos:** `pnpm --filter @sl/api admin:bootstrap --demo` cria uma rede de demonstração (2 CNPJs e 4 unidades no Nordeste) sem perguntar os dados, só a confirmação. O e-mail do administrador é fixo: **`admin@rede-demo.test`**. Para outro e-mail: `pnpm --filter @sl/api admin:bootstrap --demo --admin-email voce@exemplo.test`. O nome continua sendo Luis Thiago Leão Amorim.
- Se já existir uma rede, o comando recusa e não grava nada. Ele termina com erro: o `pnpm` mostra `Command failed with exit code 2`, mas o código de saída final do comando é 1. Zere o banco (passo 3) e repita.

### 5. Entrar pela primeira vez

1. Abra <http://localhost:3100/login> e entre com o e-mail e a senha provisória.
2. **Nova senha:** escolha uma senha com pelo menos 12 caracteres, diferente da provisória (vale uma frase longa).
3. **Cadastro do MFA (verificação em duas etapas):** instale no celular um aplicativo autenticador (Google Authenticator, Microsoft Authenticator, 1Password ou outro). No aplicativo, leia o QR code da tela e digite o código de 6 dígitos que ele mostrar.
4. **Códigos de recuperação:** aparecem uma única vez. Guarde-os: cada um substitui o celular uma vez.
5. Pronto: você está no **Dashboard**. Os blocos de vendas, aplicações, agendamentos e estoque dizem "Disponível quando o módulo … for implantado": esses números só existirão nos próximos módulos. O cartão "Seu acesso" mostra a rede, a unidade ativa, o seu papel, o MFA e até quando a sessão vale.

Com "Lembrar este dispositivo" marcado (padrão), este navegador não pede o código de novo enquanto você voltar antes de 4 horas sem uso.

### 6. Criar usuários de outros papéis e testá-los

1. No menu **Gestão e administração → Usuários**, clique em **Novo usuário**. Preencha nome, e-mail fictício (ex.: `recepcao@exemplo.test`), papel e unidade. Papéis de unidade (Gerente, Recepção, Caixa, Aplicador) pedem a unidade. Papéis de rede (Administrador, Financeiro, Auditor) valem para a rede inteira.
2. Ao salvar, aparece a **senha provisória** dessa pessoa, uma única vez. Anote, marque "Anotei a senha" e clique em **Concluir**.
3. Para entrar como essa pessoa **sem sair da sua conta**, abra uma **janela anônima** (Chrome: `Cmd+Shift+N`; Safari: Arquivo → Nova Janela Privada) e acesse <http://localhost:3100/login> com o e-mail e a senha provisória dela.
   - Todas as janelas anônimas abertas ao mesmo tempo compartilham o mesmo login. Para testar outra pessoa, **feche todas as janelas anônimas** antes ou use outro navegador.
   - Administrador, Gerente, Financeiro e Auditor têm **MFA obrigatório**: no primeiro acesso cadastram o autenticador. Recepção, Caixa e Aplicador têm **MFA opcional**: entram direto e podem ativá-lo em "Meu perfil" (o sistema pede a senha atual antes de mostrar o QR code).
4. O que conferir: o menu mostra só o que o papel permite (a Recepção não vê "Gestão e administração"). Abrir um endereço proibido direto, como <http://localhost:3100/usuarios>, mostra "Você não tem acesso a esta área". O Gerente só gerencia usuários da própria unidade. O Auditor vê a **Auditoria**, onde ficam registradas as ações (criação de usuários, logins, falhas, bloqueios). Na lista de usuários, o selo "MFA pendente" só aparece para quem tem MFA obrigatório e ainda não cadastrou. Quem tem MFA opcional aparece como "MFA opcional".

### 7. Testar o MFA e a regra das 4 horas sem esperar

O código do autenticador é pedido de novo quando o login acontece num navegador que não está "lembrado", ou depois de **4 horas sem uso** naquele navegador. Para ver isso sem esperar 4 horas, escolha um destes jeitos:

- **Janela anônima:** ela nunca está "lembrada", então o login sempre pede o código.
- **Remover o dispositivo:** em **Meu perfil → Dispositivos confiáveis**, clique em **Remover** (este dispositivo). Saia pelo menu do usuário e entre de novo: o código é pedido.
- **Desmarcar "Lembrar este dispositivo"** ao digitar o código: no próximo login, ele é pedido de novo.
- **Encurtar o prazo:** em **Administração → Configurações**, mude "Pedir o MFA de novo após X horas sem uso" para **1** e salve. A regra vale na hora, também para navegadores já lembrados: basta ficar **1 hora** sem usar o sistema naquele navegador, em vez de 4 (o mínimo permitido é 1 hora; para ver na hora, use um dos jeitos acima). Volte para **4** ao terminar.

Também dá para testar:

- **Código de recuperação:** na tela do código, clique em "Usar código de recuperação" e digite um dos códigos guardados. Cada código só funciona uma vez.
- **Sessão por inatividade:** em Configurações, ponha "Inatividade da sessão" em **5** minutos e salve. A regra vale na hora, também para as sessões já abertas (as mais longas que o novo prazo são encurtadas). Fique mais de 5 minutos sem usar e clique em qualquer coisa: o sistema volta ao login com o aviso "Sua sessão expirou. Entre novamente." Volte para **30** ao terminar.
- **Bloqueio por tentativas (senha):** errar a senha 10 vezes seguidas **do mesmo lugar** (mesmo endereço de internet) bloqueia novas tentativas daquele lugar por 15 minutos. A mensagem mostra o horário de liberação e uma contagem regressiva. O titular continua entrando de um navegador **lembrado** (dispositivo confiável) com a senha certa: assim, quem só sabe o e-mail não consegue trancar a conta de ninguém. No teste local todas as janelas saem do mesmo endereço (o próprio computador), então o bloqueio vale para todas, menos para a lembrada. Para liberar antes, o administrador gera uma nova senha provisória para a pessoa (Usuários → a pessoa); para o administrador, use o passo 8.
- **Bloqueio do MFA:** errar o código do autenticador 10 vezes bloqueia o MFA por 15 minutos; cada nova série de 10 erros dobra o tempo (30, 60, 120 minutos). Com **50 erros seguidos**, o MFA fica bloqueado até o administrador **redefinir o MFA** da pessoa (Usuários → a pessoa); para o administrador, o passo 8.

### 8. Perdeu o acesso do administrador? (`admin:recover`)

Sem e-mail e com a regra do último administrador (ninguém redefine pelo painel o MFA do único administrador), a volta é por um comando local. Ele serve para senha esquecida, senha provisória vencida (72 h), celular do autenticador e códigos de recuperação perdidos, ou conta bloqueada ou desativada:

```bash
pnpm --filter @sl/api admin:recover --email <e-mail do administrador>
pnpm --filter @sl/api admin:recover --help             # todas as opções
```

O comando mostra a conta (nome, situação, se é administrador) e pergunta `Recuperar esta conta? [s/N]`. Responda `s`. Aparece uma **nova senha provisória**, uma única vez. Entre de novo no passo 5: troque a senha e cadastre o autenticador outra vez.

Detalhes técnicos:

- Numa única transação: gera **nova senha provisória** (72 h, troca obrigatória), **apaga o MFA** (o cadastro é refeito no próximo acesso), **revoga** todas as sessões e dispositivos confiáveis, reativa e desbloqueia a conta. Também garante o vínculo de rede no papel **Administrador da rede**, devolvendo a esse papel **todas as permissões padrão** dele que faltarem: só acrescenta, porque quem tem uma permissão na rede é quem consegue incluí-la num papel ou concedê-la. Uma conta que não era administradora **passa a ser**: confira a conta exibida antes de confirmar.
- Tudo vai para a auditoria, sem ator, com `changes.origin = "admin:recover"` (na tela: "Comando de recuperação de acesso").
- Conecta com `DATABASE_MIGRATION_URL` (papel `sl_owner`). Fora de um terminal, exige `--yes` e, para a senha, `--credentials-file` ou `--print-password` (mesma regra do bootstrap). Se o e-mail não tiver usuário, termina com erro sem gravar nada: o script sai com código 2 (o `pnpm` mostra `Command failed with exit code 2`), mas o código de saída final do `pnpm` é 1, porque ele repassa qualquer falha como 1.

## Testar o Módulo 02 sozinho

Roteiro para homologar o Módulo 02 (pacientes e clientes) no mesmo computador do roteiro do Módulo 01, com o sistema ligado (`pnpm dev`). Use só **pessoas fictícias**: a rede de demonstração já vem com elas.

### 1. Rede de demonstração com pessoas

Zere o banco (passo 3 do Módulo 01). O comando também apaga pessoas, responsáveis, consentimentos e termos. Depois, crie a rede de demonstração:

```bash
pnpm --filter @sl/api admin:bootstrap --demo
```

- **Saída:** antes da senha provisória, o comando mostra "Pessoas fictícias: 19 · vínculos: 7 · consentimentos: 10".
- **CPFs:** são gerados pelo próprio comando, com dígitos verificadores válidos, e não pertencem a ninguém.
- **Termos de consentimento:** já nascem publicados. Numa rede real (sem `--demo`), nascem como **rascunho**: só a assessoria jurídica libera a publicação.

Entre como administrador (passo 5 do Módulo 01).

### 2. Buscar e abrir cadastros

1. Menu **Atendimento → Pacientes**. Antes de buscar, a tela mostra só os **últimos cadastros que você abriu**, porque não existe "listar todos".
2. Busque por `Cavalcanti Moura`: aparecem Juliana e os dois filhos.
3. Teste também:
   - `clara`: acha a pessoa pelo **nome social** (Clara Feitosa);
   - `lucia`: acha Lucía Fernández, sem o acento.
4. Abra Juliana:
   - o CPF aparece como `•••.•••.•••-NN`;
   - **Mostrar completo** exibe o número, que some ao clicar em **Ocultar** ou ao sair da página;
   - os filhos aparecem em **Dependentes**.
5. Confira a barra de endereço: nem o termo da busca nem o CPF aparecem nela.
6. Com o perfil de auditoria, **Quem abriu este cadastro** leva à auditoria filtrada por esta pessoa.

### 3. Cadastrar uma criança com a mãe

1. **Novo cadastro**. Preencha o nome, uma data de nascimento de criança e o **Sexo**: a seção **Responsável legal obrigatório** aparece sozinha.
2. Marque **Ainda sem CPF** (só aparece para menor).
3. Em "Responsável 1", cadastre a mãe ali mesmo: nome, nascimento, CPF fictício válido (por exemplo `529.982.247-25`) e telefone com DDD.
4. Em **Consentimentos (opcional)**, autorize os lembretes de vacinação por WhatsApp:
   - dados pela mãe;
   - escolha a **Forma** (por exemplo, "Termo assinado").
5. **Cadastrar pessoa**. O detalhe mostra:
   - a mãe como responsável legal;
   - a pendência "Menor ainda sem CPF";
   - o consentimento no quadro.

### 4. Regras que o sistema tem de recusar

- **CPF repetido:** cadastre outra pessoa com o mesmo CPF. O sistema recusa e oferece abrir o cadastro existente.
- **Provável duplicidade:** cadastre alguém com o mesmo nome e a mesma data de nascimento de uma pessoa existente, mas com outro CPF. Aparece o aviso **Provável duplicidade**. "É outra pessoa, cadastrar mesmo assim" grava e fica registrado na auditoria.
- **Último responsável legal:** no cadastro da criança, tente encerrar o vínculo da mãe. O sistema recusa até existir outro responsável legal, por exemplo o pai.
- **Avó como responsável legal:** não é possível. Avó, irmão e "outro" só entram como responsáveis financeiros.
- **Edição simultânea:**
  1. abra o mesmo cadastro para editar em duas abas;
  2. **mude um campo em cada uma** (por exemplo, as observações) e salve nas duas;
  3. a segunda avisa que o cadastro foi alterado e oferece **Recarregar**.

### 5. Consentimentos

No detalhe de uma pessoa, a seção **Consentimentos de comunicação** mostra, por finalidade e canal:
- se está autorizado;
- se a rede **pode contatar**: o motivo aparece quando não pode. Por exemplo, sem telefone com WhatsApp não há envio por WhatsApp.

Há duas ações por finalidade:

- **Autorizar — …:** os canais vigentes de quem já autorizou aparecem marcados. Marque **todos os canais que a pessoa autoriza agora**; este registro substitui o anterior. Para menor, quem autoriza é o responsável legal. A **Forma** é obrigatória.
- **Retirar canais — …:** só deixa **desmarcar** canais (ou "Retirar todos"). Quem autorizou e o termo continuam os do registro anterior.

O **Histórico de consentimentos** guarda tudo e não pode ser alterado.

Inative um cadastro sem dependentes, por exemplo **Ana Luiza Holanda Prado** ("A pedido do titular"): ela deixa de poder ser contatada, mas "Retirar canais" continua aceito.

### 6. Configurações

Em **Administração → Configurações**:

- **Exigir MFA de todos os usuários:**
  - pede confirmação; depois, clique em **Salvar**;
  - ligado, a Recepção também passa a cadastrar o autenticador na próxima ação;
  - **ligue antes de usar dados reais de pacientes**.
- **Limites de uso por usuário:**
  1. coloque "buscas de pacientes por hora" em **10** e salve;
  2. faça buscas até ser recusado: as buscas desta hora já contam, inclusive as dos passos anteriores e a conferência de duplicidade do cadastro;
  3. a recusa mostra o horário de liberação, e o evento vai para a auditoria;
  4. volte para **300** ao terminar.
- **Termos de consentimento:**
  - **Nova versão** cria um rascunho;
  - **Publicar** grava os CNPJs da rede como controladores;
  - se um CNPJ novo for cadastrado depois, a versão vigente avisa que é preciso publicar outra.

### 7. Auditoria

Em **Administração → Auditoria**, filtre por "Busca de pacientes", "Cadastro de paciente aberto" ou "Documentos completos exibidos".
- Os eventos mostram o tipo de busca e a quantidade de resultados, **nunca o termo buscado**.
- Na lista geral, a pessoa aparece só como "Paciente". O nome só aparece ao filtrar um cadastro específico (**Quem abriu este cadastro**), e só para quem tem acesso a pacientes.

## Testar a Etapa 3 sozinho (fornecedores, compras e estoque)

Roteiro para homologar o M03 (fornecedores e compras) e o M04 (estoque de vacinas), com o sistema ligado (`pnpm dev`). Use só **dados fictícios**: o CNPJ do fornecedor, o GTIN e a nota abaixo são sintéticos.

### 1. Preparar a rede e uma segunda pessoa

1. Zere o banco e crie a rede de demonstração (passo 3 do Módulo 01 e passo 1 do Módulo 02).
2. Entre como administrador na unidade **Demo Maceió - Ponta Verde**.
3. Numa janela anônima, crie um usuário com o papel **Gerente de unidade** na mesma unidade (passo 6 do Módulo 01) e faça o primeiro acesso dele. Ele precisa de MFA, porque aprova pedidos e ajustes.

O estoque tem **controle duplo**: quem pede não aprova. Por isso o roteiro alterna entre o administrador (janela normal) e o Gerente (janela anônima).

Toda operação do estoque pede, antes do botão, a caixa **Conferi os dados e confirmo esta operação**. Marque-a em cada passo abaixo.

### 2. Catálogo e fornecedor

> **Catálogo pronto (SBIm 2026/2027):** `pnpm --filter @sl/api catalog:import-vaccines` cadastra as 26 vacinas dos Calendários SBIm 2026/2027 disponíveis na rede privada.
> - Ficam de fora as vacinas só da rede pública e as que esperam a decisão do proprietário: BCG, raiva e os anticorpos contra o VSR.
> - Use `--dry-run` para ver a prévia.
> - O comando não repete vacina já cadastrada e registra cada uma na auditoria.
> - As apresentações (fabricante e GTIN) continuam pelas telas.

1. **Suprimentos → Catálogo de vacinas e insumos**:
   - **Nova vacina:** "Hepatite B adulto", via intramuscular;
   - aba **Apresentações**, **Nova apresentação:** essa vacina, fabricante "Laboratório Fictício", nome comercial "Hepatite B adulto 10 doses", registro ANVISA `1234567890123`, **GTIN `7891234567895`**, 10 doses por frasco, 1 frasco por embalagem, validade depois de aberto de 6 horas.
2. **Suprimentos → Fornecedores**, **Novo fornecedor:**
   - CNPJ `11.444.777/0001-61`, razão social "Distribuidora Fictícia de Vacinas Ltda";
   - um contato de teste.

   Confira que o contato **não** aparece na lista, só no detalhe do fornecedor.
3. **Sem AFE e sem licença:** o cadastro não pede mais esses campos (23/11/2026), e o pedido de compra não depende deles.

### 3. Pedido de compra com aprovação

1. Administrador, **Suprimentos → Compras**, **Novo pedido:**
   - o fornecedor e a apresentação acima;
   - 4 embalagens a R$ 150,00 (total R$ 600,00).

   **Criar pedido**, depois **Submeter para aprovação**. O botão **Aprovar** fica desabilitado: quem criou não aprova.
2. Gerente: **Compras → Aguardando minha aprovação**, abra o pedido e **Aprovar**. A alçada do Gerente vai até R$ 20 mil. Acima disso, o sistema recusa e pede a aprovação do Financeiro ou do Administrador.
3. Administrador: no pedido, **Marcar como enviado**.

### 4. Recebimento pela NF-e (XML)

1. Administrador: **Suprimentos → Estoque de vacinas → Recebimentos → Novo recebimento**.
2. Em **Importar XML da NF-e**, escolha o arquivo `docs/homologacao/nfe-sintetica-etapa3.xml` (nota sintética: 4 caixas, lotes `HOMOL01` e `HOMOL02`). O sistema:
   - lê a nota no navegador, sem enviar nem guardar o arquivo;
   - identifica o fornecedor pelo CNPJ do emitente;
   - acha a apresentação pelo GTIN;
   - oferece o **item do pedido** com o saldo a receber.
3. Escolha o item do pedido, informe a temperatura de chegada (por exemplo, 5 °C), marque a caixa de confirmação e **Confirmar recebimento**:
   - entram 20 doses em cada lote;
   - o pedido passa a **Recebido**.
4. **Regras que o sistema tem de recusar ou destacar.** O pedido já foi recebido: nos testes abaixo, os itens entram **sem pedido**, e o campo de justificativa precisa ser preenchido (por exemplo, "Teste de homologação").
   - **A mesma nota de novo:** importe o mesmo arquivo e confirme. O sistema recusa: a chave já foi recebida.
   - **Outra unidade, outro CNPJ:** troque a unidade ativa para **Demo Salvador - Pituba**, que é do outro CNPJ da rede (12.ABC.345/01DE-35), e importe o mesmo arquivo. A tela avisa que o destinatário não é a unidade, e o sistema recusa. Volte para a Demo Maceió.
   - **Bonificação ou doação** (decisão 16): marque o item como bonificação. O sistema exige a justificativa (quem doou e por quê) e alerta o Gerente.
   - **Temperatura de chegada fora da faixa:** importe a segunda nota, `docs/homologacao/nfe-sintetica-etapa3-temperatura.xml` (lote `HOMOL03`, 20 doses), e informe 12 °C. As doses entram **bloqueadas**:
     - aparecem em **Estoque → Bloqueios**, como "Chegou fora da faixa";
     - só quem libera a qualidade (o Gerente) pode liberá-las.

### 5. Perda com controle duplo

1. Administrador: **Estoque de vacinas**, no lote `HOMOL01`, **Registrar perda** de 11 doses (caixa de confirmação marcada).
2. Acima de 10 doses no dia, a perda vira um **pedido**. As 11 doses ficam bloqueadas até a decisão.
3. Gerente: **Estoque → Aprovações**, **Aprovar** o pedido. O lote fica com 9 doses.

### 6. Inventário cego

1. Administrador: **Estoque → Inventários**, **Abrir inventário**. A tela **não mostra** o saldo esperado.
2. Conte `HOMOL01` = 9 e `HOMOL02` = 19. **Salvar contagem parcial** e depois **Submeter contagem**. Os outros lotes ficam sem contagem e não recebem ajuste.
3. Gerente: abra o inventário. Só depois de submetido aparecem o esperado e a diferença (−1 em `HOMOL02`). **Aprovar inventário**: o ajuste entra no livro-razão.

### 6b. Saldo inicial (implantação)

O saldo inicial só vale na **implantação** da unidade, antes do primeiro movimento (decisão 17).
- Troque a unidade ativa para a **Demo Recife - Boa Viagem**, que ainda não teve movimento. Lá, **Estoque → Saldo inicial** aceita um lote, e o Gerente aprova em **Aprovações**. O Gerente também precisa de vínculo com a Recife; se não tiver, aprove com outro usuário que tenha.
- Na **Demo Maceió**, que já recebeu notas, o sistema recusa: as diferenças se corrigem pelo inventário.

### 7. Recolhimento

1. Administrador: **Estoque → Recolhimentos**, **Registrar recolhimento**: fabricante "Laboratório Fictício", lote `HOMOL02` e um motivo.
2. O lote fica **bloqueado em todas as unidades**, inclusive para entradas futuras. Tentar liberar qualquer bloqueio desse lote é recusado ("Este lote está em recolhimento").
3. **Encerrar** o recolhimento devolve as doses ao disponível. Lotes vencidos continuam bloqueados para o descarte.

### 8. Cadeia de frio e alertas

1. **Estoque → Cadeia de frio:** cadastre uma câmara (a faixa padrão é de 2 a 8 °C) e registre uma leitura de 9 °C. Ela aparece **fora da faixa**, e a tela oferece o bloqueio dos lotes por excursão.
2. Uma leitura errada se corrige com **outra leitura**, no mesmo horário da errada. Vale até depois das 24 h. A original fica no histórico, riscada.
3. **A correção de uma leitura fora da faixa precisa de outra pessoa** (decisão 18):
   - o administrador corrige a leitura de 9 °C para 5 °C;
   - a correção aparece como **aguardando confirmação**, e o alerta de temperatura continua;
   - o Gerente abre o equipamento e clica em **Confirmar correção**: o alerta some;
   - quem registrou a correção não consegue confirmá-la.
4. Na visão geral do estoque, os alertas mostram:
   - validade próxima;
   - abaixo do mínimo;
   - recolhimento;
   - temperatura;
   - pendências de decisão.

   A conferência diária do saldo com o livro-razão grava qualquer divergência na **auditoria**.

## Testar a Etapa 4a sozinho (vendas e caixa)

Roteiro para homologar a Etapa 4a: vendas no balcão, caixa da unidade, pagamentos, correções, devoluções e a configuração do financeiro. Ligue o sistema (`pnpm dev`) e use só **dados fictícios**: as pessoas vêm da rede de demonstração, e a maquininha e a conta do banco são inventadas.

### 1. Preparar a rede e duas pessoas a mais

1. Zere o banco e crie a rede de demonstração (passo 3 do Módulo 01 e passo 1 do Módulo 02).
2. Entre como administrador na unidade **Demo Maceió - Ponta Verde**.
3. Crie dois usuários na mesma unidade (passo 6 do Módulo 01) e faça o primeiro acesso de cada um:
   - **Gerente de unidade**, numa janela anônima. Ele precisa de MFA, porque aprova descontos, correções, devoluções e confere caixas;
   - **Caixa**, em outro navegador (ou outro perfil). Ele só troca a senha no primeiro acesso.

A venda tem **controle duplo**: quem pede não aprova, e o Caixa **nunca vê** quanto deveria haver no caixa (contagem cega). Por isso o roteiro alterna entre o administrador, o Gerente e o Caixa.

Toda operação pede, antes do botão, a caixa **Conferi os dados e confirmo esta operação**. Marque-a em cada passo abaixo.

### 2. Configurar o financeiro e os preços (administrador)

1. **Financeiro → Contas**, **Nova conta**:
   - uma conta **banco** do CNPJ da unidade (banco `001`, agência `1234`, conta `12345-0`);
   - um **caixa** da unidade, "Caixa 1";
   - um **cofre** da unidade, se ainda não houver.
2. **Financeiro → Unidade:** escolha a conta do banco como **conta de recebimento** do PIX, tolerância do caixa de R$ 1,00 e limite da despesa de R$ 200,00.
3. **Financeiro → Adquirentes:** cadastre a "Maquininha Fictícia" com repasse na conta do banco. Inclua três taxas:
   - débito 1,50 %, em 1 dia;
   - crédito à vista 3,00 %, em 30 dias;
   - parcelado da loja de 2 a 12 vezes, 4,00 %, em 30 dias e depois a cada 30.
4. **Vendas e caixa → Preços e serviços:**
   - preço de rede para duas vacinas do catálogo (cadastre-as em **Suprimentos → Catálogo de vacinas e insumos** se faltarem), R$ 150,00 cada;
   - um serviço "Taxa domiciliar" de R$ 50,00.
5. Na aba **Alçadas**, confira os padrões: Administrador 100 %, Gerente 15 %, Recepção 5 % e Caixa 5 %.

### 3. Abrir o caixa (Caixa)

**Vendas e caixa → Caixa:** escolha "Caixa 1", informe R$ 0,00 e **Confirmar abertura**.
- A tela **não mostra** o saldo esperado do caixa. Enquanto o caixa está em uso, nem o Gerente vê esse saldo (decisão 20).
- Contado diferente do saldo: a abertura fica **em revisão** até o Gerente recontar. A conferência mostra as duas contagens.
- **Suprimento** (troco do cofre): o Caixa pede, e o dinheiro só entra quando o Gerente **entrega** pela conferência (decisão 21). O Gerente também pode **recusar**, com uma nota. O caixa não fecha com suprimento esperando.

### 4. Venda do fluxo A: aplicar agora, dentro da alçada (Caixa)

1. **Vendas → Nova venda**, pagadora **Juliana Cavalcanti Moura** (a busca pede 3 letras e mostra só o nome).
2. Itens:
   - item 1: uma vacina, 1 dose, beneficiário **Pedro Cavalcanti Moura**, **Aplicar agora**;
   - item 2: o serviço "Taxa domiciliar", 1 unidade.
3. **Desconto na venda** de 5 %. O resumo mostra "Dentro da sua alçada (5,00 %)".
4. **Salvar rascunho** e **Confirmar venda**: a venda recebe número e fica **Confirmada**, com R$ 190,00.
5. **Receber** duas vezes:
   - R$ 100,00 em dinheiro;
   - R$ 90,00 no crédito, "Maquininha Fictícia", um NSU qualquer (`123456`), **parcelado da loja** em 3 vezes.
6. Abra o **Recibo**. Ele traz o aviso "Este documento não é nota fiscal" e nenhum CPF. A segunda impressão sai marcada como **2ª via**. Como o Pedro não é a pagadora, o recibo mostra só "Vacina" e a quantidade. Com a Juliana como responsável dele no cadastro, ou numa vacina para ela mesma, aparecem o nome da vacina e o do beneficiário (decisão 26).

### 5. Venda do fluxo B: agendar, acima da alçada (Caixa e Gerente)

1. Caixa: nova venda para a mesma pagadora, uma vacina, **2 doses**, **Agendar**, com 10 % de desconto. O resumo avisa que o desconto passa da alçada; ao confirmar, a venda fica **Aguardando aprovação**.
2. Gerente: **Vendas e caixa → Aprovações**, **Aprovar pedido**. O Caixa não consegue aprovar a própria venda.
3. Caixa: **Receber** por **PIX** com um código E2E fictício de 32 caracteres começando por E (por exemplo, `E12345678202611141200ABCDEFGHIJK`). O pagamento fica **A confirmar pelo banco** até o Financeiro baixar o título (Etapa 4b).

### 6. Troca e correção (Caixa e Gerente)

1. **Troca:** na venda B, **Trocar item ou vacina**: retire 1 dose e inclua a outra vacina, 1 dose. O total sobe para R$ 285,00; receba os R$ 15,00 em dinheiro.
2. **Correção de pagamento:** venda nova só com o serviço; receba R$ 50,00 em dinheiro. No recibo, **Pedir correção** ("o cliente pagou no débito"). O Gerente aprova em **Aprovações**: o dinheiro sai do caixa e a venda volta a ter R$ 50,00 em aberto. Receba de novo no **débito**.

### 7. Cancelamento com devolução (Caixa e Gerente)

1. Caixa: na venda A, **Pedir cancelamento com devolução** do serviço. O valor a devolver é R$ 47,50 (o serviço menos a parte dele no desconto). Divida entre os dois recibos: R$ 20,00 do dinheiro e R$ 27,50 do cartão.
2. Gerente: **Aprovar pedido**.
3. Caixa: **Executar devolução** de cada recibo:
   - o dinheiro sai do caixa aberto;
   - no cartão, informe o NSU do estorno;
   - o cancelamento das parcelas do cartão começa pela última, e o que não cabe em parcelas inteiras vira débito da maquininha, descontado no próximo repasse.
4. **Comprovante da devolução**: imprima para a assinatura do cliente.
5. Uma devolução por PIX ou transferência vira conta a pagar ao pagador e espera a confirmação do PIX original. A chave PIX fica cifrada, e a tela só mostra os 4 últimos caracteres.

### 8. Fechamento cego e conferência (Caixa e Gerente)

1. Caixa: **Fechar caixa** e conte R$ 90,00. O esperado é R$ 95,00 (100 + 15 + 50 − 50 − 20), mas a tela não diz. Fora da tolerância, a contagem vai para a conferência.
2. Gerente: **Aprovações → Conferir sessão de** (nome do Caixa). A conferência mostra o esperado, o contado e a diferença de −R$ 5,00. **Conferir fechamento** com uma justificativa: o caixa fecha.
3. **Recusas para conferir:**
   - o Gerente que também opera um caixa não vê o esperado da própria sessão;
   - depois da meia-noite, a sessão do dia anterior só aceita sangria e fechamento;
   - um operador com caixa aberto não abre outro;
   - **fechamento forçado** só para caixa de outro dia ou sem movimento há 2 horas, e às cegas: quem fecha conta antes de ver o esperado (decisão 20);
   - quem recebeu um pagamento não aprova a correção nem a devolução dele, e quem aprovou um cancelamento não troca a forma da devolução (decisões 22 e 23);
   - as despesas de uma sessão vão até 3× o limite por lançamento, e um comprovante repetido na unidade aparece como aviso na conferência (decisão 24);
   - tolerância acima de R$ 10,00 ou limite da despesa acima de R$ 1.000,00, só o Administrador da rede (decisão 25).
4. O **resumo de vendas** e os **alertas** da unidade ficam em **Vendas**: vendas sem pagamento há 24 h, pedidos pendentes, devoluções a executar e fechamentos a conferir.

## Testar a Etapa 4b sozinho (empresas e financeiro)

> **Substituído em 02/12/2026** pelo [roteiro 01 de `docs/homologacao/`](docs/homologacao/01-etapa-4b-e-revisao-do-financeiro.md), com os rótulos de hoje (muitas ações passaram ao botão **Ações**). Este texto fica como histórico.

Roteiro para homologar a Etapa 4b:
- empresas clientes, contratos e venda à empresa com fatura;
- contas a receber e a pagar;
- baixas, transferências e depósitos;
- fluxo de caixa e alertas.

Ele **continua a Etapa 4a**: use a mesma rede, com as contas, a maquininha, os preços e as vendas criados no roteiro anterior. Use só **dados fictícios**. A empresa, o fornecedor e a nota são inventados.

### 1. Preparar a pessoa do Financeiro

1. Administrador: crie um usuário com o papel **Financeiro** (papel de rede; passo 6 do Módulo 01) e faça o primeiro acesso dele em outro navegador. Ele precisa de MFA.
2. O Financeiro também tem **controle duplo**: quem lança, confere ou registra não aprova nem estorna. Por isso o roteiro alterna entre o Financeiro e o Administrador.
3. Financeiro: **Financeiro → Configurações → Categorias**, crie a despesa "Energia elétrica".

### 2. Empresa e contrato (Financeiro)

1. **Empresas e contratos → Nova empresa:**
   - CNPJ `HO.MOL.EMP/0001-09` (alfanumérico, fictício);
   - razão social "Homologação Empresa Fictícia Ltda";
   - contato "Contato Fictício".
2. **Contratos → Novo contrato**, para essa empresa:
   - unidade Demo Maceió e início hoje;
   - prazo de 30 dias, 2 parcelas, multa de 2 % e juros de 1 % ao mês;
   - uma vacina do catálogo por R$ 120,00.

   **Ativar contrato.**
3. **O que conferir:**
   - o mesmo CNPJ de novo é recusado;
   - o Gerente vê a empresa, mas **não vê o contato**;
   - o contrato ativo não se edita: só se encerra ou se cancela.

### 3. Venda à empresa e fatura (Gerente)

1. **Vendas → Nova venda**, escolha **Empresa** e o contrato:
   - a vacina sai pelo preço do contrato, sem beneficiário (opcional na empresa);
   - 3 doses.

   **Salvar rascunho** e **Confirmar venda:** R$ 360,00.
2. A venda não tem **Receber**. O detalhe mostra a **fatura**: 2 parcelas de R$ 180,00, com o vencimento em 30 dias e no mês seguinte.
3. **O que conferir:**
   - Financeiro: no contrato, **Cancelar contrato** é recusado, porque ele já tem venda (o Gerente não gere contratos);
   - uma vacina fora do contrato não entra na venda.

### 4. Baixa agrupada da fatura e estorno (Financeiro e Administrador)

1. Financeiro: **Financeiro → A receber**, filtre a empresa, marque as duas parcelas e **Baixar selecionados**. Escolha a conta do banco e **Confirmar baixa**, com R$ 360,00. A venda passa a **Paga** (confira na venda como Gerente: o Financeiro não lê vendas).
2. Administrador: abra o título da 2ª parcela e, no histórico de baixas, **Estornar** (diálogo "Estornar baixa do título"), com um motivo. A parcela volta a **Em aberto**, e a venda volta a ter R$ 180,00 em aberto.
3. **O que conferir:**
   - o Financeiro não estorna a baixa que ele mesmo registrou;
   - o título não mostra a vacina, só o número da venda e a empresa.

### 5. PIX do balcão: baixa e "não recebido" (Financeiro e Caixa)

1. Financeiro: em **A receber**, o PIX de R$ 270,00 da venda do fluxo B (passo 5 da 4a) está **a confirmar**.
   - Ele mostra o código E2E, o valor e a data, sem o nome do pagador.
   - **Baixar título** na conta de recebimento: o pagamento passa a **Confirmado pelo banco** (veja na venda como Gerente ou Caixa).
2. Caixa: abra o caixa contando os R$ 90,00 que ficaram nele no fechamento da 4a, faça uma venda só com o serviço e **Receber** por PIX com outro código fictício.
3. Financeiro: no título desse PIX, **Não recebido** (decisão 28), com um motivo. O título é cancelado, o pagamento é anulado e a venda volta a ter R$ 50,00 em aberto (veja na venda como Gerente ou Caixa).
   - Quem recebeu o pagamento não o marca. Para ver a regra, receba um PIX como Administrador: no título dele, o Administrador não vê **Não recebido**.

### 6. Repasse da maquininha com ajuste (Financeiro)

1. Em **A receber**, filtre **Tipo de contraparte: Adquirente** e a "Maquininha Fictícia", e marque:
   - o débito de R$ 50,00 da correção (passo 6 da 4a), que entra pelo líquido, R$ 49,25;
   - a 1ª parcela do crédito parcelado (R$ 30,00), pelo líquido, R$ 28,80.
2. **Baixar selecionados:** o formulário inclui sozinho, negativo, o **débito da maquininha** de R$ 27,50 da devolução no cartão (passo 7 da 4a). Ele é um título a pagar e por isso não aparece em **A receber**.
3. Escolha a conta do banco e informe o **Valor depositado pelo adquirente**, R$ 50,50. A soma dos líquidos é R$ 50,55, então a **linha de ajuste** fica em −R$ 0,05.
   - Em **Categoria do ajuste**, escolha "Taxas de cartão": o ajuste negativo pede uma categoria de despesa.
   - Até R$ 1,00, o ajuste não precisa de justificativa.

### 7. Nota de vacina com duplicatas (Administrador, Gerente e Financeiro)

1. Administrador, se ainda não existirem (a 4a começa com o banco zerado), cadastre como no passo 2 da Etapa 3:
   - em **Suprimentos → Catálogo de vacinas e insumos**, a apresentação com o GTIN `7891234567895`;
   - em **Suprimentos → Fornecedores**, o fornecedor `11.444.777/0001-61`.
2. Gerente: **Estoque → Recebimentos → Novo recebimento**, importe `docs/homologacao/nfe-sintetica-etapa4b-duplicatas.xml`. Quem recebe a nota fica como quem lançou a conta a pagar dela e não aprova o pagamento, por isso o Gerente recebe e o Administrador aprova:
   - lote `HOMOL04`, 2 caixas;
   - sem pedido, com uma justificativa;
   - 5 °C.

   A tela do recebimento não mostra nada financeiro.
3. Financeiro: **Financeiro → A pagar** mostra duas contas **A conferir** do fornecedor, `1003/001` e `1003/002`, de R$ 150,00 cada, com os vencimentos da nota. **Conferir título** em cada uma, com a categoria "Compra de vacinas": viram **Em aberto**. Sem pedido de compra, a aprovação não é dispensada.
4. Financeiro: a tela não mostra **Aprovar pagamento** a quem conferiu (nem a quem mudou o valor).
5. Administrador: **Aprovar pagamento** da `1003/001`. O cartão mostra o fornecedor, o documento, o valor, o vencimento, a categoria e quem conferiu.
6. Financeiro: **Baixar título** da `1003/001`, do banco.

### 8. Conta a pagar manual (Financeiro e Administrador)

1. Financeiro: **A pagar → Lançamento manual**:
   - contraparte em texto, "Concessionária Fictícia de Energia";
   - descrição "Conta de energia";
   - categoria "Energia elétrica";
   - R$ 300,00 em 3 parcelas.

   A prévia mostra 3 × R$ 100,00, de mês em mês.
2. Administrador: **Aprovar pagamento** da 1ª parcela e **Cancelar título** da 3ª, com um motivo.
3. Financeiro: a 2ª não oferece **Baixar título** nem a seleção para baixa, porque a conta a pagar precisa de aprovação antes.

### 9. Depósito em trânsito e extrato (Caixa, Gerente e Financeiro)

1. Caixa: **Sangria** de R$ 50,00 para o cofre.
2. Gerente: em **Aprovações**, receba a sangria no cofre.
3. Financeiro: **Financeiro → Transferências → Nova transferência ou depósito**, tipo "Depósito do cofre no banco", de R$ 50,00. O dinheiro sai do cofre na hora e fica **em trânsito**.
4. Financeiro: **Confirmar depósito** com R$ 50,00. O **Extrato da conta** do banco (**Contas e extratos**) mostra a entrada. Um valor diferente exige nota e só outra pessoa confirma, não quem registrou o depósito (decisão 30).
5. **O que conferir:**
   - o Gerente vê só os movimentos da própria unidade e não vê o saldo do banco ("o saldo total desta conta é da rede");
   - a nova transferência só oferece como destino as contas do mesmo CNPJ da origem.

### 10. Fluxo de caixa e alertas (Financeiro)

1. **Financeiro → Fluxo de caixa**, por unidade e consolidado, por dia, semana e mês. Em **Período até**, escolha uma data uns 4 meses à frente (o padrão vai do dia 1º do mês até hoje):
   - o **realizado** traz as baixas: a fatura, o estorno da 2ª parcela, o PIX, o repasse da maquininha e a `1003/001`. O depósito não entra, porque transferência entre contas fica fora do realizado; só entraria uma diferença de chegada;
   - o **previsto** traz a 2ª parcela da fatura, a duplicata `1003/002`, a 1ª e a 2ª parcelas da energia (a 3ª foi cancelada) e os recebíveis do cartão que faltam (pelo líquido);
   - à parte, aparecem o que está **em trânsito** (R$ 0,00, porque o depósito já foi confirmado) e o saldo das **vendas a pessoas** em aberto, só somado e sem nomes.
2. **Alertas:** aparece **conta a pagar esperando aprovação** (a `1003/002` e a 2ª parcela da energia).
   - "Nota a conferir" aparece no passo 7, antes de conferir as duplicatas.
   - Os alertas com prazo não aparecem com estes dados, porque tudo foi baixado, compensado ou confirmado: PIX sem baixa há mais de 3 dias, débito da maquininha há mais de 30 dias e depósito em trânsito há mais de 2 dias. Se a 4b for feita mais de 3 dias depois da 4a, o PIX de R$ 270,00 aparece no alerta antes do passo 5.

### 11. Teto da baixa e abatimento (Financeiro e Administrador)

1. **Teto (decisão 29).** Financeiro: na 1ª parcela da energia (aprovada no passo 8), **Baixar título** de R$ 60,00 do principal mais R$ 1,00 de juros. É recusado: sem autorização, a conta a pagar não leva juros nem multa.
   - Administrador: no título, **Autorizar encargos/descontos** até R$ 5,00, com um motivo.
   - Financeiro: a mesma baixa agora passa, e o título fica **Baixado em parte**. Quem autorizou não registra baixa acima do teto nesse título.
   - Na conta a receber, desconto + retenções até 5 % do principal não precisam de autorização.
   - Na conta a pagar, o desconto também: até 5 % do principal é livre; acima disso, só com a autorização, que então cobre os juros, a multa e o desconto somados. O teto soma todas as baixas do título.
2. **Abatimento (decisão 31).** Administrador: na mesma parcela, **Abater saldo** dos R$ 40,00 restantes, com um motivo.
   - O título fica **Baixado**, sem movimento na conta, e a baixa dele não se estorna mais.
   - Quem lançou o título ou registrou baixa dele não abate.

## Testar a Etapa 5 sozinho (registro de aplicações)

> **Substituído em 02/12/2026** pelo [roteiro 02 de `docs/homologacao/`](docs/homologacao/02-m08-registro-de-aplicacoes.md), com os rótulos de hoje. Este texto fica como histórico.

Roteiro para homologar o registro de aplicações (M08, ADR-0013). Ele **continua a Etapa 4b**, com a mesma rede, e usa só **dados fictícios**.

> **A triagem** traz uma lista inicial de perguntas **a validar pelo responsável técnico** antes do uso real.

### 1. Preparar quem aplica

1. **Administrador:** em **Usuários**, abra a pessoa que vai aplicar (o Gerente da unidade ou alguém com o papel Aplicador). Em **Registro profissional**, preencha o conselho **COREN**, o número `123456` e a UF da unidade, e clique em **Salvar**.
2. Sem o registro, a aplicação é recusada com "Cadastre o seu registro profissional".

### 2. Vacina com estoque e a venda

1. **Catálogo:** se ainda não importou, rode `pnpm --filter @sl/api catalog:import-vaccines` (as 26 vacinas SBIm 2026/2027).
2. **Estoque:** cadastre uma apresentação da vacina e dê entrada (nota ou saldo inicial), como na Etapa 3.
3. **Venda:** em **Vendas**, faça uma venda a uma pessoa **adulta**, com essa vacina em **Aplicar agora**, e **Confirme a venda**.

### 3. Aplicar

1. Em **Aplicações**, a dose aparece na fila da unidade. Clique em **Aplicar**.
2. Siga os passos:
   - **Pessoa e vacina:** confira o nome e as doses anteriores.
   - **Triagem:** responda **Não** em todas as perguntas. Para testar as regras:
     - um **Sim** em "reação alérgica grave" bloqueia a aplicação;
     - um **Sim** em "febre" pede o motivo.
   - **Lote:** o primeiro vence antes e já vem marcado; escolher outro pede o motivo.
   - **Dose, via e local.**
   - **Confirmar:** clique em **Registrar aplicação**.
3. Aparece o **comprovante**, com a vacina, o lote, a validade, a dose, o local, a data e hora e o vacinador com o COREN.
4. **Estoque:** o lote perdeu uma dose.
5. **Menor de idade:** repita com uma venda para uma criança que tenha o responsável cadastrado (Etapa 2). O primeiro passo pede o **responsável presente**.

### 4. Cartão de vacinas e estorno

1. Em **Pacientes**, abra a pessoa e clique na aba **Cartão de vacinas** (essa leitura fica na auditoria).
   - O cartão segue o modelo impresso da rede. A dose aparece no espaço da linha da vacina, com Lab., Lote, Dose, Data e Ass.; a capa traz o CPF mascarado.
   - A linha de cada vacina vem do **Catálogo de vacinas e insumos** (campo "Linha no cartão de vacinas"). Vacina sem linha aparece em "Outras vacinas".
   - Teste o **Imprimir cartão** (A4 paisagem, com cores).
   - Abaixo do cartão fica o **Histórico de aplicações**, com o estorno.
   - **Dose de outro local:** clique em **Registrar dose de outro local** e lance, por exemplo, uma febre amarela de 2020 da rede pública. Ela aparece no espaço dela com o selo "Outro local" e na lista "Doses de outro local", onde pode ser **anulada** com motivo.
   - **Situação vacinal:** no alto da aba, "Pode tomar agora" e "Próximas doses", pelo calendário SBIm. A lista muda quando você registra ou anula uma dose. É uma sugestão, a validar pelo responsável técnico.
   - **Vacinas combinadas:** no catálogo, "Também conta para" (por exemplo, a tetraviral conta para a varicela).
   - O papel **Aplicador** não abre a ficha do paciente (não tem a leitura de pacientes). Ele vê as doses anteriores no próprio passo a passo; a caderneta fica com o Gerente e o Administrador.
2. Quem aplicou **não** vê **Estornar**. A tela explica que outra pessoa precisa estornar.
3. **Outra pessoa** (o Administrador, ou o Gerente se foi outro quem aplicou) clica em **Estornar**, com o motivo. Confira:
   - a aplicação fica riscada, com quem estornou e o motivo;
   - a dose sai do cartão;
   - a dose volta ao lote: no extrato do estoque aparece "Estorno de aplicação";
   - a venda volta a ter a dose para aplicar.

### 5. Auditoria

Em **Auditoria**, aparecem:
- "Vacina aplicada";
- "Aplicação estornada";
- "Histórico de vacinas aberto";
- "Registro profissional do usuário alterado".

Nenhum desses eventos traz o nome da pessoa, as respostas da triagem ou o texto dos motivos.

## Testar o fiscal sozinho (NFS-e simulada)

> **Substituído em 02/12/2026** pelo [roteiro 07 de `docs/homologacao/`](docs/homologacao/07-m13-fiscal.md), com os rótulos de hoje. Este texto fica como histórico.

Roteiro do M13 com o **emissor simulado** (ADR-0015): as notas saem com número e chave fictícia, marcadas "Simulação — sem valor fiscal". O emissor nacional real chega com o certificado digital (decisão F3).

1. **Configurar o CNPJ:** como Administrador ou Financeiro, abra **Fiscal** e depois **Configuração fiscal**. No CNPJ da unidade:
   - ligue **Emitir nota automaticamente quando a venda for paga**;
   - preencha a inscrição municipal, o código IBGE do município (Maceió é `2704302`), o regime, o código de tributação nacional do serviço (6 dígitos, a confirmar com o contador), a descrição e o ISS;
   - clique em **Salvar**.
2. **Vender e pagar:** faça uma venda e registre o pagamento inteiro.
   - Na seção **Nota fiscal** da venda, a nota aparece "Na fila".
   - Em até 30 segundos, ela fica **Autorizada**, com número e chave começando com `SIM`. Clique em **Atualizar** para ver.
3. **Rejeição:** troque o código do serviço para `999999` e faça outra venda paga. A nota fica **Rejeitada**, com o motivo.
   - Volte o código certo, abra a nota em **Fiscal** e clique em **Reenviar**.
4. **Cancelar:** numa nota autorizada, clique em **Cancelar nota**, com um motivo de pelo menos 15 caracteres. A venda volta a aceitar uma nota nova (**Emitir nota**).
5. **Venda paga antes de ligar a emissão:** na venda, **Emitir nota** põe a nota na fila à mão.
6. **Auditoria:** aparecem "Configuração fiscal do CNPJ alterada", "Nota fiscal autorizada", "Nota fiscal rejeitada", "Nota fiscal reenviada" e "Nota fiscal cancelada".

## Primeiro acesso (referência técnica)

Não há cadastro público. Com o banco migrado e vazio, `admin:bootstrap` cria a rede (tenant), o primeiro CNPJ, a primeira unidade, os 7 papéis do sistema e o **administrador da rede**. O passo a passo está em [Testar o Módulo 01 sozinho](#testar-o-módulo-01-sozinho).

```bash
pnpm --filter @sl/api admin:bootstrap          # pergunta os dados no terminal
pnpm --filter @sl/api admin:bootstrap --demo   # rede de DEMONSTRAÇÃO (dados fictícios: 2 CNPJs, 4 unidades no Nordeste)
pnpm --filter @sl/api admin:bootstrap --help   # todas as opções
```

- Nome padrão do administrador: **Luis Thiago Leão Amorim** (`--admin-name` muda). No modo interativo, o e-mail é digitado na execução e não fica no repositório. Com `--demo`, o e-mail é **`admin@rede-demo.test`**, salvo `--admin-email`.
- O sistema gera uma **senha provisória**, exibida **uma única vez** no terminal (válida por 72 h). No primeiro acesso, a troca da senha e o cadastro do MFA (aplicativo autenticador) são obrigatórios.
- O comando recusa rodar se já existir uma rede e não grava nada nesse caso. O script sai com código 2 (o `pnpm` mostra `Command failed with exit code 2`), mas o código de saída final do `pnpm` é 1, porque ele repassa qualquer falha como 1: uma automação que chame pelo `pnpm` vê 1. Para voltar ao banco vazio: `pnpm db:reset:dev`.
- Conecta com `DATABASE_MIGRATION_URL` (papel `sl_owner`). Para automação, use `--non-interactive` com as opções `--tenant-name`, `--cnpj`, `--corporate-name`, `--unit-name`, `--unit-code`, `--unit-city`, `--unit-uf`, `--admin-email` (ou as variáveis `SL_BOOTSTRAP_*` listadas no `--help`).
- **Fora de um terminal** (pipeline, CI, comando avulso no servidor), a senha **não** é impressa, porque a saída costuma ir para log. Informe `--credentials-file <caminho>` (arquivo novo, permissão 0600, só com a senha e a validade; entregue a senha e apague o arquivo) ou, conscientemente, `--print-password` (imprime mesmo assim, com aviso). Sem uma das duas, o comando recusa antes de gravar qualquer coisa.
- O catálogo de permissões é semeado por `pnpm --filter @sl/api db:seed`. É idempotente, e o `pnpm setup`, a CI, o próprio bootstrap e o `pnpm db:reset:dev` já o executam.
- `pnpm db:reset:dev` (`scripts/db-reset-dev.sh`) apaga as mesmas tabelas do `scripts/e2e-seed.sh` (lista única em `scripts/lib/tenant-data.sh`, igual à de `apps/api/test/support/db.ts`). Automação: `pnpm db:reset:dev --yes`, só em script que já confirmou o banco por conta própria.

## Git

- `main` estável · `develop` integração · `feature/claude-*` (worktrees em `../saude-livre-worktrees/`).
- Sincronize por GitHub: `git pull --rebase` antes de começar e `pnpm push` ao terminar (envia e garante a execução da CI; `pnpm push --watch` aguarda o resultado). Sem push forçado.
- **Nunca** versionar `.env`, bancos, dumps ou certificados (o `.gitignore`, o hook de pre-commit e o gitleaks bloqueiam).

## Dados e backup em desenvolvimento

- Use apenas **dados sintéticos**. Dados reais de pacientes não entram no ambiente de desenvolvimento.
- O banco local vive no volume Docker `saude-livre-crm_pgdata`; o código vive no GitHub. Para levar dados de desenvolvimento a outro computador: `pnpm db:backup` → copie o `.dump` por meio seguro → `pnpm db:restore` no destino.
- Perda do computador: o código está no GitHub; o banco de desenvolvimento é recriado com `pnpm setup` (+ restore do último backup, se necessário).
