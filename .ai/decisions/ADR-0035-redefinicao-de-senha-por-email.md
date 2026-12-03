# ADR-0035 — Redefinição de senha por e-mail

- **Situação:** aceita (02/12/2026).
- **Pedido do proprietário (02/12/2026):** "atualize onde se eu esquecer a senha a senha pode ser redefinida por
  e-mail". Revê a decisão do M01 ("E-mail: recusado", `.ai/architecture/M01-nucleo-administrativo.md`) só para a
  redefinição de senha. Convites, alertas e o resto continuam sem e-mail (ADR-0025 e ADR-0026).
- **Contexto:** em 02/12 o proprietário ficou sem entrar no ccasaude.com. A senha provisória do banco real não estava
  com ele, e só quem administra a VPS gera outra (`admin:recover`).

## Decisão

1. **O pedido** (`POST /auth/password/forgot`, público, `{ email }`):
   - responde sempre **202** com a mesma mensagem, exista ou não a conta, com o mesmo piso de tempo: não revela se o
     e-mail tem conta;
   - para cada conta **ativa** com o e-mail (todas as redes, até o teto do login, `auth_find_users_by_email`), gera um
     token de 32 bytes aleatórios, guarda só o **HMAC** dele (como a sessão) e manda um e-mail por conta, com o nome da
     rede;
   - um pedido novo invalida os tokens anteriores da conta; o token vale **30 minutos** e **uma vez**;
   - limites: por IP (`AuthRateLimit`, como o login) e por conta (**3 e-mails por hora**, contados pelos tokens da
     conta, que ficam guardados mesmo depois de usados ou substituídos). Acima do limite, responde o mesmo 202 sem
     enviar nada. Um e-mail sem conta não envia nada, então não precisa de contador;
   - o e-mail sai **depois** da resposta, fora da requisição: o tempo da resposta não revela se a conta existe;
   - conta desativada não recebe nada.
2. **O link:** `APP_ORIGIN` + `/redefinir-senha#token=<token>`. A origem vem da configuração, nunca do cabeçalho
   `Host` (o link de um pedido forjado iria para outro domínio). O token vai no **fragmento** (`#`): o navegador não o
   envia ao servidor, nem a logs, nem no `Referer`.
3. **A redefinição** (`POST /auth/password/reset`, público, `{ token, newPassword }`):
   - token desconhecido, vencido ou usado: um erro só (`auth.password_reset_invalid`, 400), sem dizer qual;
   - a senha nova segue a mesma política da troca (`auth.password_too_common`, `auth.password_reused`);
   - numa transação: grava a senha, zera `mustChangePassword` e a senha provisória, marca o token como usado e apaga os
     outros da conta, revoga **todas** as sessões e os dispositivos confiáveis e libera os bloqueios de login da conta;
   - **não** apaga o MFA: quem tem o autenticador continua precisando dele no próximo login (o e-mail sozinho não
     basta para entrar numa conta com MFA). Quem perdeu o autenticador continua com o administrador ou o
     `admin:recover`;
   - depois, um e-mail de aviso "sua senha foi alterada", sem link;
   - não abre sessão: a pessoa volta ao login.
4. **Auditoria:** `auth.password_reset_requested` (só contas reais, com a origem) e `auth.password_reset_completed`,
   sem o token, sem a senha e sem o e-mail em claro.
5. **Logs:** `token` e `newPassword` entram na redação (`REDACT_PATHS`); a rota não loga o corpo.
6. **O envio (`MAIL_PROVIDER`):**
   - `disabled` (padrão): sem e-mail. O "Esqueci a senha" do login continua mandando procurar o administrador, e o
     pedido responde `auth.password_reset_unavailable` (503);
   - `smtp`: SMTP genérico (`nodemailer`, aprovado no M01), com `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`,
     `SMTP_PASSWORD` (segredo, só o dono define) e `MAIL_FROM`. Serve qualquer provedor: a caixa de e-mail da empresa,
     Google Workspace, Brevo, Amazon SES. Escolher e contratar o provedor é do proprietário;
   - `simulated` (fora de produção): grava cada mensagem num arquivo em `MAIL_OUTBOX_DIR`, para os testes e o E2E.
   - a marca pública (`GET /public/brand`) diz se a redefinição por e-mail está ligada (`passwordResetByEmail`), e o
     login mostra o caminho certo.
7. **Dados:** tabela `password_reset_tokens` (`tenant_id`, `user_id`, `token_hash`, `expires_at`, `used_at`,
   `invalidated_at`, `created_at`) com RLS; as linhas com mais de 7 dias são apagadas pela limpeza de sempre, e a função SECURITY DEFINER `auth_find_password_reset(token_hash)`, como a
   `auth_find_session` (ADR-0008). Entra na matriz de RLS, na suíte de isolamento, na limpeza e na eliminação da rede.

## Consequências

- Em produção, só funciona depois que o dono definir as variáveis do SMTP. Até lá, nada muda para quem usa.
- O e-mail passa a ser um caminho para a senha: quem controla a caixa de e-mail consegue trocar a senha. O MFA continua
  sendo a segunda barreira das contas sensíveis.
- As telas "Esqueci a senha" e "Redefinir senha" são do Codex, sobre as fachadas do Claude.
