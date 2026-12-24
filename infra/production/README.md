# Produção — Coolify/Traefik (VPS)

> **Decisão do proprietário (27/11/2026):** a VPS compartilhada (Hostinger, Brasil) hospeda a
> **homologação** em https://ccasaude.com, **só com dados fictícios**. Dados reais de pacientes
> exigem nova decisão e a lista "Antes de dados reais", no fim deste arquivo.

Imagem única (`Dockerfile` na raiz) com o **web e a API no mesmo container**, a variante
"mesmo container" de [README → Configuração de produção](../../README.md#configuração-de-produção-coolifytraefik):

```
navegador ──► Traefik (TLS, Let's Encrypt) ──► web :3100 ──► API 127.0.0.1:3333 ──► PostgreSQL 18
              acrescenta o IP ao XFF           WEB_TRUSTED_PROXY_HOPS=1   TRUST_PROXY=loopback
```

- A API **não tem domínio, rota no Traefik nem porta na rede do Docker**: escuta só no loopback do
  container, e ninguém fora dele a alcança.
- O web escuta em `0.0.0.0:3100` na rede `coolify`, que é **compartilhada com os outros apps da
  VPS**: um container vizinho comprometido alcança o web sem passar pelo Traefik e pode escrever o
  `X-Forwarded-For` (escolher o IP que a API registra e usa nos limites e bloqueios por IP).
  Risco aceito na homologação; ver "Antes de dados reais".
- Processos: `start.sh` (PID 1, root) aplica as migrações e o seed como `node`, com o `sl_owner`, e
  troca a si mesmo pelo `supervise.sh` **já sem a `DATABASE_MIGRATION_URL`**. O supervisor sobe a
  API como `node` e o web como `slweb` (ambiente mínimo: não vê as chaves nem a URL do banco), ambos
  sem capabilities e com `no_new_privs`. O health check e o `docker exec` rodam como root e recebem
  o ambiente do container (inclusive a `DATABASE_MIGRATION_URL`); os usuários do app não o leem.
- Health check: `node /app/infra/production/healthcheck.mjs` (a imagem não tem curl/wget).
- **Uma réplica só**: os limites por IP ficam em memória e as rotinas de manutenção rodam no processo. A importação de planilhas pela tela (ADR-0033) também guarda o arquivo e a prévia só na memória da API.

## Aplicação no Coolify

| Campo         | Valor                                                                                               |
| ------------- | --------------------------------------------------------------------------------------------------- |
| Build pack    | Dockerfile, base `/`, Dockerfile `/Dockerfile`                                                      |
| Branch        | `producao` (só recebe a `main` homologada; ver "Publicar uma versão")                               |
| Porta exposta | `3100` (sem mapeamento de porta no host)                                                            |
| Domínios      | `https://<domínio>` e `https://www.<domínio>`, direção **non-www** (o www redireciona)              |
| Health check  | comando `node /app/infra/production/healthcheck.mjs`; 15 s, timeout 10 s, 5 tentativas, início 90 s |
| Recursos      | memória 1280 MiB, 1,5 CPU                                                                           |
| Labels        | gerados pelo Coolify (sem labels customizados)                                                      |

**Memória da montagem.** O `next build` checa os tipos de tudo o que está na imagem, e o Node da VPS para em 2 GB. Por isso os testes do site ficam
de fora (`.dockerignore`). Se a publicação falhar com `JavaScript heap out of memory`, o site segue na versão anterior. Meça com
`NODE_OPTIONS=--max-old-space-size=1536 pnpm --filter @sl/web build` antes de pensar em aumentar o limite: a máquina também atende o banco.

Variáveis (runtime, **sem interpolação**, nenhuma de build):

| Variável                                                                           | Produção                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                         | `production`                                                                                                                                                                                                                                                                                   |
| `APP_ORIGIN`                                                                       | `https://<domínio>` — exatamente a origem pública (CSRF)                                                                                                                                                                                                                                       |
| `API_HOST` / `API_PORT`                                                            | `127.0.0.1` / `3333`                                                                                                                                                                                                                                                                           |
| `TRUST_PROXY`                                                                      | `loopback`                                                                                                                                                                                                                                                                                     |
| `API_INTERNAL_URL`                                                                 | `http://127.0.0.1:3333`                                                                                                                                                                                                                                                                        |
| `WEB_TRUSTED_PROXY_HOPS`                                                           | `1` (o Traefik é o único salto; DNS sem proxy da Cloudflare)                                                                                                                                                                                                                                   |
| `STOCK_CENTRAL_UNITS`                                                              | Opcional. Lista de UUIDs de unidades ativas separados por vírgulas. Vazio mantém a tela clássica. Consulte a [ativação por unidade](../../docs/estoque-cca/IMPLANTACAO.md).                                                                                                                    |
| `STOCK_REDESIGN_UNITS`                                                             | Opcional. Liga a tela nova do estoque e do recebimento por unidade: UUIDs separados por vírgulas ou `*`. Só vale onde `STOCK_CENTRAL_UNITS` também está ligada. Vazio mantém a central anterior, com os mesmos dados. Consulte a [ativação da tela nova](../../docs/estoque-cca/TELA-NOVA.md). |
| `RECEIVING_REDESIGN_UNITS`                                                         | Opcional. Liga o recebimento de vacinas novo por unidade: UUIDs separados por vírgulas ou `*`. Só vale onde `STOCK_REDESIGN_UNITS` também está ligada. Vazio mantém a conferência anterior, com as mesmas notas guardadas. Consulte a [ativação do recebimento](../../docs/estoque-cca/RECEBIMENTO.md).|
| `CATALOG_WORKSPACE_UNITS`                                                          | Opcional. Liga o catálogo de vacinas novo por unidade: UUIDs separados por vírgulas ou `*`. Vazio mantém o catálogo anterior, com os mesmos dados. Consulte a [ativação do catálogo](../../docs/catalogo-vacinas/IMPLANTACAO.md).                                                              |
| `PRICES_REDESIGN_UNITS`                                                            | Opcional. Liga a tela nova de "Preços e serviços" por unidade: UUIDs separados por vírgulas ou `*`. Vazio mantém a tela anterior, com os mesmos dados e as mesmas gravações. Consulte a [ativação da tela nova](../../docs/precos-servicos/TELA-NOVA.md).                                      |
| `SALES_PDV_UNITS`                                                                  | Opcional. Liga Vendas e Caixa (PDV) por unidade: UUIDs separados por vírgulas ou `*`. Só vale onde `SALES_DESK_UNITS` também está ligada. Vazio mantém o balcão anterior, com as mesmas vendas e sessões. Consulte a [ativação do PDV](../../docs/vendas-caixa/PDV.md).                        |
| `FINANCE_REDESIGN_UNITS`                                                           | Opcional. Liga o Financeiro novo por unidade: UUIDs separados por vírgulas ou `*`. Vazio mantém as telas anteriores, com os mesmos dados e as mesmas gravações. A leitura do documento vale nas duas. Consulte a [ativação do Financeiro novo](../../docs/financeiro/TELA-NOVA.md).            |
| `BOLETO_LINKING_UNITS` | Opcional. Liga os boletos vinculados à nota (a conferência, "Parcelar saldo" e o quadro "Parcelas e boletos") por unidade, nas duas telas do Financeiro: UUIDs separados por vírgulas ou `*`. Vazio mantém as telas como estavam, com os mesmos dados. A conferência de conta repetida, no servidor, vale sempre. Consulte a [ativação](../../docs/financeiro/BOLETOS-NAS-NOTAS.md). |
| `PATIENTS_REDESIGN_UNITS`                                                          | Opcional. Liga o cadastro novo de pacientes, a contratação e o termo do pacote por unidade: UUIDs separados por vírgulas ou `*`. Vazio mantém as telas anteriores, com os mesmos dados. Consulte a [ativação](../../docs/cadastro-e-termo/ATIVACAO.md).                                        |
| `PATIENTS_LIST_REDESIGN_UNITS` | Opcional. Liga a lista nova de Pacientes, com a busca e os filtros na mesma tela, por unidade: UUIDs separados por vírgulas ou `*`. Vazio mantém a tela anterior, com os mesmos dados. Não depende de `PATIENTS_REDESIGN_UNITS`. Consulte a [ativação](../../docs/pacientes/ATIVACAO.md). |
| `OFFICIAL_RECORDS_REDESIGN_UNITS` | Opcional. Liga a tela nova do Envio ao DATASUS por unidade: UUIDs separados por vírgulas ou `*`. Vazio mantém a tela anterior, com os mesmos envios. Não liga nenhum envio. Consulte a [ativação](../../docs/envio-datasus/ATIVACAO.md). |
| `OFFICIAL_RECORDS_MATRIX_UNITS` | Opcional. Liga a tela da matriz no Envio ao DATASUS: UUIDs separados por vírgulas ou `*`. Só vale na unidade que é matriz pelo CNPJ, mesmo com `*`. Vazio mantém a tela de hoje. Não liga nenhum envio nem muda a filial. Consulte o [roteiro da matriz](../../docs/envio-datasus/MATRIZ.md). |
| `RNDS_PROVIDER` | Na API. `disabled` (padrão em produção): as aplicações ficam na fila e nada sai. `fhir`: o transmissor oficial, com a credencial de cada unidade. `simulated` é recusado em produção. **Só muda com a liberação do DATASUS e o OK do proprietário**. |
| `RNDS_ENVIRONMENT`, `RNDS_PRODUCTION_ENABLED` | Só com `RNDS_PROVIDER=fhir`: `production` e `true`, juntos. A homologação usa outra instalação, com um banco que tem "homolog" no nome (a API recusa subir sem isso). |
| `RNDS_RETRY_LIMIT` | Opcional. Falhas passageiras seguidas até pedir uma pessoa (padrão 8). |
| `COMPANIES_REDESIGN_UNITS`                                                         | Opcional. Liga Empresas e contratos novo, a importação do contrato em PDF e o convênio na venda por unidade: UUIDs separados por vírgulas ou `*`. Vazio mantém as telas anteriores, com os mesmos dados. Consulte a [ativação](../../docs/empresas-contratos/ATIVACAO.md).                     |
| `VACCINATION_CENTER_UNITS`                                                         | Opcional. Liga a Central de Vacinação no lugar da tela Aplicações por unidade, no mesmo endereço: UUIDs separados por vírgulas ou `*`. Vazio mantém a tela e o nome anteriores, com os mesmos dados. Consulte a [ativação](../../docs/central-vacinacao/README.md).                            |
| `VACCINATION_ROOM_REDESIGN_UNITS` | Opcional. Liga a sala por atendimento e a Visão geral da gestão por unidade: UUIDs separados por vírgulas ou `*`. Só vale onde `VACCINATION_CENTER_UNITS` também está ligada. Vazio mantém a Central anterior, com os mesmos dados. Consulte a [ativação](../../docs/central-vacinacao/sala/README.md). |
| `SIGNATURE_PROVIDER`                                                               | Opcional, na API. `disabled` (padrão em produção): o termo do pacote só é impresso. Não há provedor de assinatura contratado, e a produção recusa `simulated`.                                                                                                                                 |
| `LOG_LEVEL`                                                                        | `info`                                                                                                                                                                                                                                                                                         |
| `DATABASE_URL`                                                                     | `postgresql://sl_app:<senha>@pg18:5432/saude_livre`                                                                                                                                                                                                                                            |
| `DATABASE_MIGRATION_URL`                                                           | `postgresql://sl_owner:<senha>@pg18:5432/saude_livre`                                                                                                                                                                                                                                          |
| `SESSION_PEPPER`, `DATA_ENCRYPTION_KEY`, `BLIND_INDEX_KEY`                         | 32 bytes aleatórios em base64, uma diferente para cada                                                                                                                                                                                                                                         |
| `DATA_ENVIRONMENT`                                                                 | `demonstration` na homologação (o login e a barra mostram "Ambiente de demonstração"); `real` só com os dados reais (M15d, ADR-0029)                                                                                                                                                           |
| `MAIL_PROVIDER`                                                                    | `disabled` (padrão: sem e-mail, o "Esqueci a senha" manda procurar o administrador) ou `smtp` (a redefinição de senha por e-mail, ADR-0035). `simulated` é recusado em produção. Ver "E-mail (redefinição de senha)"                                                                           |
| `MAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` | Só com `MAIL_PROVIDER=smtp`. **`SMTP_PASSWORD` é segredo e só o proprietário define** (Coolify, nunca no repositório)                                                                                                                                                                          |
| `DOCUMENT_OCR` | `disabled` (padrão: o sistema lê o texto dos PDFs; foto e página escaneada ficam para o preenchimento à mão) ou `tesseract` (ADR-0064): reconhece o texto no próprio servidor, sem serviço pago nem chave. Exige montar a imagem com o argumento `INSTALL_OCR=true`; sem o programa, a tela avisa que a leitura da foto está indisponível. Ligar só com o OK do proprietário |
| `DOCUMENT_READER` | `disabled` (padrão: só a leitura grátis — o texto do PDF, o código de barras da foto e, com o `DOCUMENT_OCR` ligado, o reconhecimento) ou `anthropic` (a leitura por IA, ADR-0037): preenche o que o código e o texto não dizem. `simulated` é recusado em produção. Ver "Leitura de documentos" |
| `ANTHROPIC_API_KEY` | Só com `DOCUMENT_READER=anthropic` (a API recusa subir sem a chave). **Segredo: só o proprietário define, direto no Coolify** |
| `CPF_LOOKUP_PROVIDER`                                                              | `disabled` (padrão: a consulta de CPF do cadastro responde indisponível e tudo é digitado) ou `assertiva` (ADR-0046). `simulated` é recusado em produção. Ver "Consulta de CPF (Assertiva)"                                                                                                    |
| `ASSERTIVA_CLIENT_ID`, `ASSERTIVA_CLIENT_SECRET`                                   | Só com `CPF_LOOKUP_PROVIDER=assertiva` (a API recusa subir sem as duas). **Segredos: só o proprietário define, direto no Coolify**                                                                                                                                                             |
| `IBPT_PROVIDER`                                                                    | Não precisa definir. `ibpt` é o padrão em produção, e nada é consultado até o administrador colar o token do IBPT e ligar, CNPJ por CNPJ, na configuração fiscal (ADR-0049 etapa 2). `disabled` desliga toda consulta; a tabela guardada, o CSV e o preenchimento manual continuam             |
| `MFA_SENSITIVE_ROLES`                                                              | **Só na homologação:** `off` tira a exigência de MFA dos papéis sensíveis (decisão do proprietário, 28/11/2026). Sem a variável, ou com qualquer outro valor, o MFA volta a ser obrigatório. O "Exigir MFA de todos os usuários" do painel continua valendo                                    |

## E-mail (redefinição de senha)

ADR-0035. Sem as variáveis, a API sobe com `MAIL_PROVIDER=disabled`: nada muda para quem usa (o "Esqueci a senha"
continua mandando procurar o administrador, e `POST /auth/password/forgot` responde `auth.password_reset_unavailable`).
Para ligar, o **proprietário** escolhe e contrata o provedor (a caixa de e-mail da empresa, Google Workspace, Brevo,
Amazon SES...) e define no Coolify:

| Variável                      | Valor                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `MAIL_PROVIDER`               | `smtp`                                                                                                                                    |
| `MAIL_FROM`                   | o remetente, ex.: `Saúde Livre <nao-responda@<domínio>>` (o domínio precisa autorizar o provedor no SPF/DKIM, senão o e-mail cai no spam) |
| `SMTP_HOST`                   | o servidor SMTP do provedor                                                                                                               |
| `SMTP_PORT`                   | `587` (STARTTLS, padrão) ou `465`                                                                                                         |
| `SMTP_SECURE`                 | `false` com 587; `true` com 465                                                                                                           |
| `SMTP_USER` / `SMTP_PASSWORD` | o usuário e a senha (ou chave) SMTP do provedor. **Segredo: só o proprietário define, direto no Coolify**                                 |

- A API exige `SMTP_HOST` e `MAIL_FROM` com `smtp` (recusa subir sem eles) e, em produção, sempre TLS (STARTTLS
  obrigatório na 587).
- O link do e-mail usa `APP_ORIGIN` (nunca o `Host` da requisição): confira que é exatamente a origem pública.
- Os logs não levam o destinatário, o link nem o token; uma falha de envio aparece como `Falha no envio de e-mail`, só
  com o código do erro SMTP.
- Depois de ligar: pedir o link com uma conta de teste, conferir a chegada (e o spam), redefinir e entrar.

## Consulta de CPF (Assertiva)

ADR-0046, ADR-0047 e ADR-0048. Sem as variáveis, a API sobe com `CPF_LOOKUP_PROVIDER=disabled`: o botão "Buscar dados do CPF" avisa que a
consulta está indisponível, e o cadastro segue à mão. Para ligar, o **proprietário** define no Coolify:

| Variável                  | Valor                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `CPF_LOOKUP_PROVIDER`     | `assertiva`                                                                                   |
| `ASSERTIVA_CLIENT_ID`     | o Client ID da Assertiva (Localize). **Segredo: só o proprietário define, direto no Coolify** |
| `ASSERTIVA_CLIENT_SECRET` | a Secret Key da Assertiva. **Segredo: só o proprietário define, direto no Coolify**           |

- **Antes de ligar (LGPD):** o contrato com a Assertiva como operadora, o aviso na política de privacidade (o CPF é
  consultado para confirmar a identidade e completar o cadastro com o sexo, a mãe, o telefone, o e-mail e o endereço), o registro no
  inventário de dados e a confirmação, com quem cuida da LGPD, de que a finalidade 1 cobre o preenchimento dos
  contatos (ADR-0047 e ADR-0048).
- A finalidade é fixa no código: 1 (confirmação de identidade). Só o CPF sai do servidor. Da resposta são usados o
  nome, a data de nascimento, o sexo, o nome da mãe, até dois telefones, o primeiro e-mail e o primeiro endereço
  (ADR-0047 e ADR-0048); a pessoa confere
  antes de salvar, e nada da resposta é guardado.
- Cada consulta pode ser cobrada. O limite por pessoa continua (20 por hora, 100 por dia), e a auditoria
  (`patient.searched`, `kind: "cpf_lookup"`, `source: "assertiva"`) conta as consultas sem guardar o CPF.
- Os logs não levam a URL (que tem o CPF), a resposta, o token nem as chaves. Uma falha aparece como `Consulta de CPF
na Assertiva indisponível`, só com o motivo fixo (por exemplo `token recusado`) e o status HTTP.
- Depois de ligar: o primeiro teste é com o CPF do próprio proprietário, num cadastro novo, sem salvar se não quiser.
  Confira também se o endereço e o e-mail preenchidos são os atuais, se os telefones vieram e se o sexo veio (a
  Assertiva não informa a data dos endereços nem dos e-mails, e só os telefones com relação "Direto" são usados).
  Se o log mostrar `token recusado (401)`, confira as duas chaves; `consulta recusada (403)`, confira com a Assertiva
  a liberação da finalidade 1 no produto Localize.

## Leitura de documentos (contas a pagar e recebimento de estoque)

ADR-0037 e ADR-0064. A tela "Ler documento" tem **três camadas**, e só a última custa dinheiro. Só ela manda o arquivo
para fora da VPS.

| Camada | Variável | O que faz |
|---|---|---|
| Grátis, sempre ligada | nenhuma | o texto do PDF, o XML da NF-e e o **código de barras** do boleto e da conta de consumo, lido na própria tela, em qualquer navegador. Daí saem o código de pagamento, o valor e o vencimento; da chave da DANFE sai o CNPJ do emitente, que casa com o fornecedor cadastrado |
| Reconhecimento no servidor | `DOCUMENT_OCR=tesseract` | lê o texto da **foto** e da **página escaneada**, sem serviço pago e sem chave. Exige montar a imagem com `INSTALL_OCR=true` |
| Leitura por IA | `DOCUMENT_READER=anthropic` + `ANTHROPIC_API_KEY` | preenche o que as duas primeiras não alcançam (descrição, e os itens, lotes e validades da DANFE no recebimento) |

Sem a terceira, a tela avisa "A leitura por inteligência artificial não está ligada" e o que faltou é digitado. Para
ligá-la, o **proprietário** cria a conta paga na Anthropic e define as duas variáveis no Coolify, juntas — a API recusa
subir com `anthropic` sem a chave.

- Depois de ligar, confira em **Administração → Configurações → Segurança → "Leituras por IA por mês na rede"**: em
  `0`, o aviso continua o mesmo mesmo com a chave no lugar (o padrão é 300). A mesma tela mostra o uso e o custo do mês.
- Custo: cerca de US$ 0,05 por leitura por IA (Opus 5.5). O limite mensal da rede é o teto; as duas primeiras camadas
  não entram nele e não custam nada.
- O arquivo enviado fica só em memória, na requisição: nunca vai para log, auditoria ou disco. A auditoria
  (`document.read`) grava tipo, tamanho, origem, avisos, campos preenchidos e, na leitura por IA, o modelo, os tokens e
  o custo — nunca o conteúdo do documento.

## Banco

`postgres-bootstrap.sql`, uma vez, pelo superusuário do cluster (instruções no próprio arquivo).
Os nomes `sl_owner`, `sl_app` e `sl_readonly` são obrigatórios (as migrações os citam). O backup
precisa ser feito pelo superusuário: com `FORCE ROW LEVEL SECURITY`, o `pg_dump` do `sl_owner` falha.
Restauração num servidor novo: papéis e banco primeiro (este arquivo), depois
`pg_restore --no-owner --role=sl_owner` e `prisma migrate status`.

## Chaves

As três chaves ficam **fora do banco**. Perder a `DATA_ENCRYPTION_KEY` torna ilegíveis, para sempre,
CPF/CNS/documentos, chaves PIX de estorno e todos os segredos de MFA; perder a `BLIND_INDEX_KEY`
quebra a busca e a unicidade por documento. Guarde uma cópia fora do servidor (gerenciador de
senhas) e nunca as regenere num redeploy.

Na homologação elas ficam nas variáveis do Coolify, e por isso **viajam no backup noturno da VPS
junto com o banco** (o dump do Coolify e a chave que o decifra vão no mesmo arquivo cifrado): quem
abrir um desses backups lê os identificadores em claro. Isso contraria o ADR-0009 e só é aceitável
com dados fictícios. Os backups com essas chaves ficam até 30 dias no armazenamento externo.

## Primeiro acesso

Banco migrado e vazio → `admin:bootstrap`, uma vez, dentro do container (o `docker exec` já recebe
a `DATABASE_MIGRATION_URL` do ambiente do container):

```bash
docker exec -it -w /app/apps/api <container> ./node_modules/.bin/tsx src/scripts/admin-bootstrap.ts
```

Com terminal, a senha provisória aparece uma única vez na tela. Sem terminal, use
`--non-interactive` com `--credentials-file /tmp/sl-admin.txt` (caminho absoluto: o código é somente
leitura), leia com `docker exec <container> cat /tmp/sl-admin.txt` e apague com `rm`.
`admin:recover` segue o mesmo formato.

## Publicar uma versão

1. Homologar na `develop` e fazer a release para a `main` (CLAUDE.md, "Git").
2. Conferir a CI verde no SHA exato da `main` que vai subir.
3. Se a versão traz migração: `pg_dump` do `saude_livre` antes (`docker exec pg18 pg_dump -U postgres
-Fc -d saude_livre > /root/pre-<sha>.dump`), **terminado antes do deploy** (o `pg_dump` segura uma
   trava de leitura em todas as tabelas até o fim). As migrações rodam no start do container NOVO enquanto
   o antigo ainda atende: precisam ser compatíveis com a versão anterior (expandir, depois contrair).
   Voltar a imagem no Coolify **não** desfaz o schema. O `sl_owner` tem `lock_timeout` de 15 s: uma
   migração que esbarre num lock falha rápido (o container novo não sobe e o antigo segue no ar). Ver
   "Migrações, o deploy-gate e as transações longas", abaixo.
   Migração interrompida (erro P3009 no start): ver "Migração que falhou (P3009)", abaixo.
4. Levar a `main` para a `producao` com merge (nunca reset/force). O vigia da VPS publica em ~2–5 min.

## Migrações, o deploy-gate e as transações longas (ADR-0034)

**O deploy-gate.** O `start.sh` roda o `prisma migrate deploy` por `src/scripts/deploy-gate.ts`, que
pega uma trava consultiva EXCLUSIVA do banco antes das migrações. As operações longas da plataforma
(`tenant-export`, `tenant-close` e `tenant-purge`) seguram a mesma trava COMPARTILHADA enquanto rodam
e recusam começar durante um deploy. A reativação e o adendo (`tenant-reactivate`, `tenant-addendum`)
são transações curtas e não a seguram; os quatro comandos do encerramento seguram, além disso, uma
trava POR REDE (dois operadores não mexem no encerramento da mesma rede ao mesmo tempo).

- Por padrão o gate **não espera** (`DEPLOY_GATE_WAIT_MINUTES` = 0): com uma operação em curso, ele
  sai na hora com o código **75, sem tocar no banco**. O `start.sh` termina com erro (sem as 12
  tentativas), o container novo não sobe e a versão anterior continua no ar. Espere a operação
  terminar (`platform tenants` mostra os encerramentos e as eliminações) e faça o deploy de novo. Não
  defina uma espera no Coolify: o tempo dela conta contra o health check.
- O gate e os comandos da plataforma conectam com prazo de 10 s e keepalive: o banco fora do ar não
  os pendura, e a queda da conexão da trava não derruba o processo. O gate espera as migrações
  terminarem mesmo se a conexão da trava cair (e avisa no log); a eliminação para antes da próxima
  etapa.

**O tempo das migrações e o health check.** O Coolify desiste do container novo em cerca de 165 s.
As 64 migrações do encerramento (`20261202110000` e `20261202120001` a `…063`) levaram 0,2 s num
banco local com as tabelas quase vazias, como a produção de hoje (uma rede, o administrador e o
catálogo), sem ninguém usando o banco (medido em 03/12/2026). O tempo de verdade é o da espera pelas
travas, e ele é curto ou vira falha: a migração principal tenta por cerca de 8 s, e os índices esperam
até 15 s cada. **No deploy desta versão, o dono do Coolify aumenta o início do health check (por exemplo, para
600 s)** e volta ao normal depois: é a folga para um índice esperar uma transação curta sem o
container ser derrubado no meio (um índice interrompido fica inválido; ver abaixo).

**A migração principal do encerramento** (`20261202110000_m15_encerramento_e_eliminacao`) é só de
metadados, mas as políticas e os gatilhos pedem a trava ACCESS EXCLUSIVE de todas as tabelas de rede,
de `tenants` e de `platform_events`. Ela pega todas de uma vez, no começo, **sem esperar** (`NOWAIT`):
se alguma estiver em uso, solta as que pegou e tenta de novo depois de 100 a 200 ms, até 50 vezes
(cerca de 8 s), e só então falha ("As tabelas da rede estão em uso…"), sem ter mudado nada. Como nunca
espera com travas na mão, não entra em impasse com a API (que trava `tenants` primeiro em vários
pontos) nem a segura na fila de uma trava. Ela roda numa transação só (a própria migração confere):
se falhar, nada fica pela metade. Com as travas, o banco fica sem leituras e gravações dessas tabelas
por cerca de 1 s.

**As outras transações longas** (o `pg_dump`, uma importação de planilha pela tela, a exportação
comum da rede, a exportação contábil, um relatório) não passam pelo gate. Uma migração que precise
da tabela delas espera o `lock_timeout` e falha (P3009). Por isso, antes de publicar uma versão com
migração:

1. Publique fora do horário de atendimento e longe do `pg_dump` noturno.
2. Confira, como superusuário (o `sl_owner` não vê as consultas dos outros papéis), que não há
   transação aberta há mais de 1 minuto:

   ```sql
   SELECT pid, usename, state, now() - xact_start AS aberta_ha, left(query, 60) AS consulta
   FROM pg_stat_activity
   WHERE datname = 'saude_livre' AND xact_start < now() - interval '1 minute'
   ORDER BY xact_start;
   ```

   (`docker exec pg18 psql -U postgres -d saude_livre -c "..."`). Havendo alguma, espere terminar.

**Índices criados com `CREATE INDEX CONCURRENTLY`** (as migrações `*_m15_indice_*`, uma por arquivo,
fora de transação, **sem `IF NOT EXISTS`**): constroem o índice sem travar as gravações, mas esperam
as transações abertas antes delas, e o `lock_timeout` de 15 s do `sl_owner` vale nessa espera. O
Prisma não deixa mudar o `lock_timeout` só para eles: o `CREATE INDEX CONCURRENTLY` precisa ficar
sozinho no arquivo (com um `SET` junto, o banco recusa: "cannot run inside a transaction block"). Se
um falhar (o `lock_timeout`, a conexão caída, o container parado no meio), a falha aparece na própria
migração do índice, e ele pode ficar **inválido** (ver abaixo). Duas migrações de conferência
(`…061_m15_indices_validos_antes_do_drop` e `…063_m15_indices_validos`) falham se algum deles faltar
ou estiver inválido, o que só acontece se uma migração de índice for marcada como aplicada sem o
índice válido (a de antes do `DROP` protege a unicidade das respostas do WhatsApp); a eliminação
também recusa com índice inválido.

### Migração que falhou (P3009)

O start mostra qual migração falhou. Antes do `migrate resolve`, confira o que ela deixou no banco:

```sql
-- índice da migração (o nome está no arquivo dela): existe? está válido?
SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
WHERE c.relname = '<nome_do_indice>';
```

- **A migração principal** (roda numa transação só e não deixa nada pela metade): `--rolled-back`.
- **Uma migração de índice:**
  - o índice **não existe**: `--rolled-back`;
  - **existe e está inválido:** `DROP INDEX CONCURRENTLY IF EXISTS "<nome_do_indice>";` e depois
    `--rolled-back` (sem o `DROP`, a nova tentativa falha com "already exists");
  - **existe e está válido** (o índice terminou e só o registro da migração falhou): `--applied`.
- **Uma migração de conferência** (`…061` ou `…063`; a mensagem lista os índices): recrie cada índice
  como `sl_owner` (`DROP INDEX CONCURRENTLY IF EXISTS` do inválido e o `CREATE INDEX CONCURRENTLY` do
  arquivo da migração dele), depois `--rolled-back` da migração de conferência.

```
docker exec -w /app/apps/api <container> ./node_modules/.bin/prisma migrate resolve --rolled-back <migração>
docker exec -w /app/apps/api <container> ./node_modules/.bin/prisma migrate resolve --applied <migração>
```

Depois, um novo deploy (fora do horário, com a conferência do `pg_stat_activity`).

## Correções de dados avulsas (`correcoes/`)

Scripts SQL que **não** rodam sozinhos no deploy: cada um só roda com o OK do proprietário, depois
do backup, com o `sl_owner`. Todos começam pela simulação (não gravam) e podem rodar mais de uma vez.
O `sl_owner` não passa pelo RLS forçado: o script define a rede (`app.tenant_id`) antes de cada
comando, uma rede de cada vez, só nas que operam (`job_tenant_ids()`).

| Script                       | O que faz                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261215-nbs-vacinacao.sql` | Troca a NBS 123011900 (serviços hospitalares) pela 123019900 (vacinação, LC 214/2025, Anexo III, item 20) só nos CNPJs com perfil de vacinação. Não toca nota autorizada. |

A imagem do app não tem o `psql`: copie o arquivo para o contêiner do PostgreSQL e rode lá, como
`sl_owner` (a senha é a da `DATABASE_MIGRATION_URL`). Primeiro a simulação; depois, com o OK, a gravação:

```
docker cp infra/production/correcoes/20261215-nbs-vacinacao.sql <postgres>:/tmp/
docker exec -it <postgres> psql -U sl_owner -d saude_livre -v ON_ERROR_STOP=1 -f /tmp/20261215-nbs-vacinacao.sql
docker exec -it -e PGOPTIONS='-c sl.nbs_vacinacao=gravar' <postgres> \
  psql -U sl_owner -d saude_livre -v ON_ERROR_STOP=1 -f /tmp/20261215-nbs-vacinacao.sql
```

## Conferência depois de cada deploy

1. `https://<domínio>/login` → 200 e `https://<domínio>/` → 307 para `/login`.
2. `https://<domínio>/api/v1/health` → 200 com `database: up`.
3. `http://` e `www.` redirecionam para `https://<domínio>`.
4. Depois do login: "Meu perfil" → "Sessões ativas" mostra o IP público de quem acessou.

## Antes de dados reais

- Fechar os bloqueios do `DEVELOPMENT_STATUS.md` (documentos LGPD, "Exigir MFA de todos os
  usuários", varredura de segurança, ambiente definido) e decidir o ambiente (o `ARCHITECTURE.md`
  recomenda um separado desta VPS).
- **Banco novo e chaves novas**, guardadas fora do backup do banco (ADR-0009): as atuais já estão nos
  backups da homologação.
- Restringir os papéis `sl_*` ao banco `saude_livre` no `pg_hba.conf` (o PostgreSQL compartilhado
  já foi atualizado para a 18.7 em 27/11/2026) e mantê-lo na versão menor mais recente.
- **Tirar `MFA_SENSITIVE_ROLES=off` do Coolify** (o MFA volta a ser obrigatório para os papéis
  sensíveis) e ligar "Exigir MFA de todos os usuários".
- `DATA_ENVIRONMENT=real` (tira o aviso "Ambiente de demonstração"; M15d, ADR-0029). É ele que libera a importação da planilha de pacientes pela tela (ADR-0033); antes disso, a tela recusa com `data_import.real_data_not_ready`.
- Rede Docker exclusiva para o web (sem vizinhos alcançando a porta 3100) e cifra em disco.
- Bloquear `/api/v1/health` para fora (hoje é público e mostra a versão e o estado do banco).
- **Log de acesso do Traefik sem o token do calendário (M07):** o link de assinatura `.ics` leva o token no caminho (`/api/v1/calendar-feeds/<token>.ics`). A API e o web já não registram esse caminho. Se o log de acesso do Traefik estiver ligado no Coolify, desligue-o ou filtre esse caminho; se não, quem lê o log da VPS assina a agenda.
