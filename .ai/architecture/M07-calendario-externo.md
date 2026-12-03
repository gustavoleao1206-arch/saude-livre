# M07 — Calendário no sistema e nos calendários do Google e da Apple

> **Fase A aprovada em 30/11/2026:** o proprietário respondeu "Aceito todas" às decisões CE1 a CE5, todas como recomendadas (seção 5). Backend na branch `feature/claude-calendario-externo`, contratos 0.31.0 (provisório). **Backend feito em 30/11 (5536f58):** a contagem do mês, a tabela `calendar_feeds`, as rotas do link e o feed público, com o token fora dos logs. Depois vieram a revogação pelo administrador (`/calendar-feeds/network`) e a revogação automática junto com as sessões: troca ou reset de senha, desativação, troca de e-mail e reset de MFA (`SessionService.revokeUserSessions`). A rede suspensa não serve o link (junção de 01/12). **Faltam:** as telas, na T-0058 (Codex, depois da T-0053), e conferir que o proxy da produção (Traefik) não registra o caminho do feed.

## 1. O pedido

Nas palavras do proprietário (29/11/2026): "no dashboard e agendamentos quero que tenha um calendario onde o usuario possa integrar com sua conta google ou icloud e que todos agendamentos apareca no calendario".

São duas entregas:

1. **Um calendário dentro do sistema**, no mês e na semana, no Dashboard e em Agendamentos.
2. **Os agendamentos no calendário pessoal do funcionário**, no Google Agenda ou no Calendário da Apple (iCloud).

## 2. O calendário dentro do sistema

### 2.1 O que a API já tem (M07a, ADR-0018)

- **`GET /appointments?unitId&from&to`** (`appointments.read`): a agenda de uma unidade em até 31 dias, com horário, pessoa, doses e situação. Serve à **semana** e ao **mês**, porque 31 dias cobrem um mês inteiro.
- **`GET /appointments/:id`**: o detalhe, aberto ao clicar num horário.
- **O Dashboard** já mostra "Agendamentos de hoje" e "Próximos agendamentos", só com contagens e sem nomes (T-0028).

### 2.2 O que falta na API (pouco, e sem mudar o banco)

- **Contagem por dia para o mês:** `GET /appointments/calendar?unitId&from&to`. Devolve, para cada dia, quantos horários há por situação, sem nomes. Com isso, o mês no Dashboard abre rápido e não expõe ninguém.
- **Várias unidades:** hoje a agenda é por unidade. Para quem vê mais de uma, como o gerente da rede, há dois caminhos: a tela troca de unidade (já funciona) ou a contagem aceita várias unidades. A recomendação é começar trocando de unidade.

### 2.3 Telas (Codex, depois de 02/12)

- **Agendamentos:** a visão de mês, com a contagem do dia, e a de semana, com os nomes como hoje. Clicar num dia abre o dia; clicar num horário abre o detalhe.
- **Dashboard:** o mês só com as contagens, sem nomes. O Dashboard fica aberto em telas de recepção, à vista de quem passa.

## 3. Os agendamentos no Google e no iCloud: as opções

| | (a) Link de assinatura `.ics` | (b) API do Google Agenda | (c) CalDAV do iCloud com senha de app |
|---|---|---|---|
| Como funciona | Cada funcionário gera um link secreto. O Google Agenda ("Outras agendas → Do URL") e o Calendário da Apple ("Nova assinatura") buscam a agenda nesse endereço | O funcionário autoriza com a conta Google (OAuth), e o sistema grava os eventos no calendário dele | O funcionário cria uma senha de app no Apple ID e a entrega ao sistema, que grava os eventos por CalDAV |
| Google e Apple | Os dois, com o mesmo link | Só o Google | Só a Apple |
| Custo | Nenhum | A API é gratuita, mas o Google exige a verificação do app para um escopo sensível: política de privacidade, domínio verificado e semanas de análise | Nenhum |
| Dependência nova | Não: o formato iCalendar (RFC 5545) é texto simples | Não precisaria de SDK (só HTTPS), mas exige o fluxo OAuth e guardar o token de acesso | Não, mas exige um cliente CalDAV |
| Atualização | Quem decide é o provedor. O **Google atualiza a cada várias horas** (até cerca de um dia, sem opção). A Apple deixa escolher, de 5 minutos a 1 semana | Quase na hora | Quase na hora |
| Revogação | Apagar o link no sistema: a próxima busca dá "não encontrado", e o provedor esvazia a agenda na atualização seguinte | O funcionário tira o acesso na conta Google, ou o sistema apaga o token | A senha de app só se revoga no Apple ID, e quem precisa fazer isso é o funcionário |
| Credencial de terceiro guardada | Nenhuma: o sistema guarda só o hash do link | O token OAuth do Google do funcionário, cifrado | **A senha de app do iCloud**, que abre calendários e contatos do funcionário e não se limita por escopo |
| Sentido | Só leitura: o calendário mostra, quem agenda é o sistema | Pode ser nos dois sentidos | Pode ser nos dois sentidos |
| Esforço | Pequeno | Grande (OAuth, verificação, fila de sincronização, falhas) | Médio, com risco alto |

**Recomendação: (a), o link de assinatura.**

- É o único caminho que serve aos dois calendários.
- Não tem custo nem verificação do Google.
- Não guarda credencial de ninguém e se revoga pelo próprio sistema.
- O preço é a atualização lenta no Google. Um agendamento novo pode levar horas para aparecer lá; no iPhone, configurado em 15 minutos, aparece logo. O sistema continua sendo a agenda oficial.
- A opção (b) pode vir depois, se a demora incomodar.

**A opção (c) não é recomendada.** O sistema guardaria uma senha que abre os calendários e os contatos pessoais do funcionário, sem limite de escopo. O risco é desproporcional para mostrar horários.

## 4. LGPD — o ponto principal

**O agendamento de vacina é dado pessoal sensível, de saúde** (LGPD, art. 5º, II, e art. 11). Um evento no Google ou na Apple é uma cópia guardada por terceiro, fora do controle da clínica. A proposta é que o evento **não identifique o paciente nem a vacina**. Assim, se o link vazar, só aparecem horários.

### 4.1 O que vai no evento

| Campo | Conteúdo proposto |
|---|---|
| Título | **"Agendamento · Serraria"**: o tipo e a unidade, sem nome, sem iniciais e sem a vacina |
| Horário | o início e o fim do horário da grade |
| Local | o nome da unidade |
| Descrição | só "Detalhes no Saúde Livre CRM (é preciso entrar no sistema)" e o link `https://ccasaude.com/agendamentos/<id>`. O id não diz nada sem o login |
| Nunca | nome, iniciais, CPF, telefone, idade, "menor", vacina, dose, situação de pagamento ou observações |

As iniciais parecem pouco, mas, numa unidade pequena e com o horário, podem identificar a pessoa. Por isso não vão no padrão (CE2).

### 4.2 Quais agendamentos entram

- **Unidade:** os da unidade escolhida ao gerar o link, desde que o funcionário tenha `appointments.read` nela.
  - "Os de quem o usuário atende" **não existe hoje**: o agendamento na unidade não tem profissional definido. Pode vir com o M07b, que tem o aplicador da visita.
  - "Os da rede inteira" seriam só para quem vê todas as unidades (CE3).
- **Situação:** só os ativos (agendado, confirmado e chegou). Cancelados e remarcados saem do link, e o provedor os apaga na atualização seguinte.
- **Janela:** de 7 dias atrás até 60 dias à frente, o que limita o que fica exposto num link.

### 4.3 Quem pode gerar e como se registra

- **Quem gera:** quem tem `appointments.read`, ou seja, Recepção, Aplicador e Gerente, para si mesmo (CE4). O administrador da rede vê e revoga os links de todos.
- **Na tela:** "Meu perfil → Calendários". Antes de gerar, a tela avisa: "os horários vão para o Google ou a Apple, sem o nome do paciente".
- **Auditoria:** `calendar_feed.created` e `calendar_feed.revoked`, com quem, unidade e validade, sem o token. As buscas do provedor são muitas (de hora em hora ou mais). Elas não viram um evento cada uma: o próprio link guarda a última busca, a contagem e o IP mascarado, e a tela mostra isso ao funcionário e ao administrador.

### 4.4 O token do link

O token não é dado pessoal, mas é um segredo: quem tem o link vê os horários.

- **Formato:** 32 bytes aleatórios (base64url) no caminho, por exemplo `https://ccasaude.com/api/v1/calendar/<token>.ics`.
- **Guarda:** só o **hash** (HMAC-SHA-256 com a chave do servidor, como o `TokenHasher` das sessões). O link aparece **uma única vez** ao gerar e não pode ser visto de novo, só revogado e gerado outro.
- **Validade:** 90 dias (CE5). Antes do fim, a tela avisa para gerar outro.
- **Revogação:**
  - pelo funcionário ou pelo administrador, a qualquer hora;
  - **automática** quando o usuário é desativado, perde `appointments.read` na unidade ou troca a senha, junto com as sessões (`AccessRevocationService`).
- **Logs:** o token está na URL. O registro de acesso da API (pino) e o do proxy (Traefik) precisam esconder o caminho `/api/v1/calendar/*`, para o token não ir a log.
- **Abuso:** limite de buscas por link e por IP. A resposta é igual para link inexistente, revogado ou vencido.

### 4.5 Banco e esforço (fases B a J, depois das decisões)

- **Tabela nova `calendar_feeds`:** tenant, usuário, unidade, hash do token, criação, validade, revogação, última busca, contagem e IP mascarado. Com RLS, e o `sl_app` só altera as colunas de revogação e de busca.
- **Rotas:**
  - criar, listar e revogar os links de quem está logado;
  - revogar pelo administrador;
  - o feed público pelo token, sem sessão e sem CSRF, com resposta `text/calendar`.
- **Código e testes:** um gerador de iCalendar puro, nas contratos, com testes; a matriz de isolamento; e um teste de que nenhum nome sai no `.ics`.
- **Telas (Codex):** o calendário de mês e de semana, mais "Meus calendários".
- **Tamanho:** mais ou menos do porte da T-0031 mais a M07a. Um dia de API e uma tarefa do Codex.

## 5. Decisões do proprietário

| # | Pergunta | Opções | Recomendação |
|---|---|---|---|
| CE1 | Como os agendamentos chegam ao Google e ao iCloud? | **(a)** Link de assinatura, que serve aos dois, sem custo e só leitura, com atualização lenta no Google · **(b)** Sincronização pela API do Google, quase na hora, só Google, com verificação do app pelo Google · **(c)** iCloud com senha de app | **(a).** A (b) pode vir depois, se a demora incomodar. A (c) não, porque guardaria uma senha pessoal que abre todo o calendário e os contatos do funcionário |
| CE2 | O que aparece no evento do calendário pessoal? | **"Agendamento · Unidade"**, sem nome · as iniciais do paciente · o nome completo | **Sem nome.** É dado de saúde num serviço de terceiro; o detalhe fica no sistema, com login |
| CE3 | Quais agendamentos entram em cada link? | **Os da unidade escolhida** · os de todas as unidades do funcionário · os da rede inteira (só gerente e administrador) | **Os da unidade escolhida.** Um link por unidade, e o funcionário assina os que precisar |
| CE4 | Quem pode gerar o link? | **Quem vê a agenda** (Recepção, Aplicador e Gerente) · só Gerente e administrador · ninguém por enquanto (só o calendário dentro do sistema) | **Quem vê a agenda**, cada um para si, com aviso e auditoria |
| CE5 | Por quanto tempo o link vale? | **90 dias, renovável** · 1 ano · sem prazo, até revogar | **90 dias.** Um link vazado deixa de funcionar sozinho; renovar é um clique |

**Respostas do proprietário (30/11/2026):** "Aceito todas". Todas ficaram como recomendadas:

- CE1: link de assinatura `.ics`;
- CE2: "Agendamento · Unidade", sem nome;
- CE3: só a unidade escolhida;
- CE4: quem vê a agenda gera o próprio link;
- CE5: 90 dias, renovável.

Os pontos 2.2 e 2.3, o calendário dentro do sistema, não dependem dessas decisões e podem começar assim que o proprietário aprovar esta análise.
