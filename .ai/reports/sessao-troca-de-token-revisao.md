# Sessão: pedido no ar durante a troca do token. Causa, correção e revisão de segurança

_22/12/2026. Branch `fix/claude-login-troca-unidade`. Arquivos sensíveis alterados: `apps/web/src/lib/api/middleware.ts`,
`apps/web/src/lib/api/browser.ts` e `apps/api/src/core/auth/session.guard.ts`. `src/lib/session/server.ts`, `session-redirect.ts`,
`proxy.ts` e as rotas `/api` do web não mudaram. Sem contrato novo, sem migração e sem variável nova._

## 1. O defeito

Ao trocar a unidade ativa, ou a senha em Meu perfil, a pessoa às vezes caía no login. Sem perda de dados, mas a sessão se perdia de verdade.

O trace de uma falha espontânea (`fluxo-real.spec.ts`, API real, antes da correção) mostra a ordem:

1. `GET /notifications` sai com o token antigo.
2. `PUT /me/active-unit` responde 200 e grava o cookie novo.
3. O 401 atrasado do passo 1 chega com um `Set-Cookie` que apaga a sessão, e o navegador apaga o cookie **novo**.
4. A recarga de `/dashboard` sai sem cookie e vai ao login.

Eram dois defeitos somados: a **API** mandava apagar o cookie de um token que não conhecia, e o **web** ia ao login por um 401 que falava do
token antigo.

## 2. A correção

| Parte | Antes | Agora |
|---|---|---|
| API, token desconhecido | 401 e apaga o cookie | 401, sem mexer no cookie |
| API, sessão revogada ou vencida | 401 `auth.session_expired` e apaga o cookie | Igual |
| Web, leitura com `auth.unauthenticated` | Vai ao login | Espera a troca em andamento na aba, refaz **uma** vez com o cookie atual e, se recusada de novo, vai ao login |
| Web, gravação com `auth.unauthenticated` | Vai ao login | Não é refeita. Confere com `GET /me`: sessão viva, a tela mostra "Nada foi gravado: tente de novo"; sessão encerrada, vai ao login |
| Web, `auth.session_expired` e `auth.tenant_suspended` | Vai ao login | Igual, sem refazer |

Cada parte sozinha não basta: a seção 4 mostra o teste com uma de cada vez.

## 3. Opções avaliadas

- **Aceitar o token antigo por alguns segundos no servidor: recusada.** Quem roubou o token continuaria entrando logo depois da troca de senha,
  que é justamente a reação ao roubo.
- **Cancelar os pedidos em andamento antes da troca: recusada.** O cancelamento não desfaz uma gravação que já chegou à API, a pessoa perderia a
  resposta, e as outras abas ficariam de fora.
- **Só refazer no navegador: insuficiente.** O cookie novo já teria sido apagado.
- **Refazer também as gravações: recusada.** Sem o `X-Unit-Id`, a gravação valeria para a unidade nova.

## 4. Testes

O teste novo de `fluxo-real.spec.ts` segura um pedido do sino com o token antigo, troca a unidade (e, em outro passo, a senha) e só então o
solta. Não depende da carga da máquina.

| Código | Fluxo com a API real |
|---|---|
| Sem a correção | Falha: a pessoa cai no login |
| Só a API corrigida | Falha: o web não refaz a leitura recusada |
| Só o web corrigido | Falha: a leitura refeita também recebe 401, porque o cookie novo foi apagado |
| As duas partes | 10 de 10, em quatro rodadas |

| Outros testes, com a correção | Resultado |
|---|---|
| API: `test/auth`, `test/isolation`, `test/http` | 122 de 122 |
| Web: todos os testes de unidade | 4.560 de 4.560 |
| E2E com a API fictícia: `sessao.spec.ts` e `auth.spec.ts`, Chromium e Firefox | 65 de 66 (ver abaixo) |

Sem a correção, falham 5 dos testes novos de `browser.test.ts` e 3 asserções novas da API (a recusa sem `Set-Cookie`).

A falha restante é antiga: no Firefox, "troca de unidade vale no servidor e sair encerra a sessão" às vezes para em `page.reload:
NS_BINDING_ABORTED`. Aparece na mesma proporção sem a correção (10 em 52 repetições, contra 8 em 52 com ela).

Não rodaram: a bateria E2E inteira com a API fictícia e o resto dos testes da API.

## 5. Revisão de segurança

| Pergunta | Resposta |
|---|---|
| O token antigo volta a valer em algum momento? | Não. É recusado na primeira requisição depois da troca (`sessions.e2e.test.ts`, unidade e senha) |
| Não apagar o cookie de um token desconhecido abre algo? | Não. O valor não corresponde a sessão nenhuma e é recusado em toda rota. Continua `HttpOnly`, e o próximo login o substitui |
| Dá para plantar um cookie e fixar a sessão? | Não. O login sempre emite token novo |
| A sessão encerrada continua indo ao login? | Sim: revogada, vencida e rede suspensa vão direto, sem refazer. Token desconhecido vai depois da segunda recusa |
| Pode virar um laço de pedidos? | Não. Refaz no máximo uma vez, e a resposta refeita não passa de novo pela conferência |
| Uma gravação pode sair duas vezes, ou na unidade errada? | Não. Gravação nunca é refeita |
| "Nada foi gravado" é sempre verdade? | Sim. `auth.unauthenticated` só sai dos guards (`SessionGuard`, `PermissionGuard`), antes do handler |
| Refazer a leitura de um paciente conta duas vezes no limite ou na auditoria? | Não. A primeira foi recusada antes do registro |
| A leitura refeita mostra dado de outra unidade? | As fachadas dos módulos mandam `X-Unit-Id`, que é conferido contra os vínculos. Sem ele, vale a unidade ativa, como em qualquer leitura nova |
| Muda CSRF, CSP, destino do redirecionamento ou o que vai para log? | Não. O pedido refeito é o mesmo, para a mesma origem, e os destinos continuam fixos |

Quem fez a correção fez também esta revisão. Não houve revisor independente. O HawkScan não rodou: falta a chave neste computador.

## 6. O que continua podendo levar ao login

- **Resposta da troca perdida** (a rede caiu depois de a API trocar o token): o navegador fica com o token antigo e é preciso entrar de novo. É o
  preço de não haver tolerância.
- **Página aberta pelo menu no instante da troca:** quem confere é o servidor do web, com o cookie que veio no pedido. Pode mostrar o login, mas o
  cookie continua bom: abrir `/dashboard` volta ao sistema.
- **Troca feita em outra aba,** se a recusa chegar antes de o cookie novo ser gravado (milésimos de segundo): igual ao caso anterior.
- **Sair e entrar de novo com um pedido antigo ainda no ar:** a recusa de sessão revogada ainda apaga o cookie e poderia alcançar o do login novo.
  Não foi visto, e não mudou aqui.
