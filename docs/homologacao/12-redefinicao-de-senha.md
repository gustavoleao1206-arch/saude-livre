# Roteiro 12 — Redefinição de senha por e-mail

> **Situação:** implementada em 02/12/2026 (ADR-0035, tela da T-0061), esperando a homologação do proprietário.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com.

## Objetivo

Conferir que uma pessoa que esqueceu a senha cria uma senha nova sozinha, por um link enviado ao e-mail dela, sem precisar do administrador, e que:

- a tela não revela se o e-mail tem conta;
- o link vale 30 minutos e uma vez só;
- a senha nova derruba as sessões abertas, e o MFA continua valendo;
- tudo fica na auditoria.

## Quem testa

- **Recepção Teste Maceió** (`recepcao.mcz@exemplo.test`): é quem esquece a senha. Não tem MFA obrigatório, o que deixa o teste mais curto.
- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`), só no passo 17, para conferir que o MFA continua.
- **Caixa Teste Maceió** (`caixa.mcz@exemplo.test`), nos passos 18 e 19: cada conta recebe no máximo 3 e-mails por hora, e a Recepção já terá pedido vários.
- **Administrador** (`admin@rede-demo.test`), para a auditoria.

## Antes de começar

- O sistema local ligado (`pnpm dev`) e as pessoas de teste criadas ([preparação](README.md#2-preparar-o-ambiente)).
- No teste, o e-mail **não sai do computador**: o sistema grava cada mensagem num arquivo, numa pasta. É o "envio simulado". Ele é ligado no passo 2.

## Passo a passo

### Parte A — Com o envio de e-mail desligado (o padrão)

1. Abra <http://localhost:3100/login> e clique em **Esqueci a senha**.
   - **Esperado:** abre a janela **Ajuda com a senha**, com o texto "Esqueceu a senha? Procure o administrador da sua unidade para gerar uma senha provisória." Nenhum formulário aparece. É o comportamento de antes, que continua valendo enquanto o envio de e-mail estiver desligado.

### Parte B — Ligar o envio simulado (uma vez)

2. No Terminal em que o sistema está ligado, aperte `Ctrl+C` para desligá-lo. Na mesma pasta, abra o arquivo de configuração local:

   ```bash
   open -e .env
   ```

   No editor de texto, troque a linha `MAIL_PROVIDER=disabled` por estas duas linhas e salve (`Cmd+S`):

   ```
   MAIL_PROVIDER=simulated
   MAIL_OUTBOX_DIR=/tmp/saude-livre-emails
   ```

   Ligue o sistema de novo com `pnpm dev` e espere aparecer `Ready`.
   - **Esperado:** o sistema volta ao ar normalmente. Se a API não subir, confira se as duas linhas ficaram exatamente como acima.

### Parte C — Pedir o link

3. Em <http://localhost:3100/login>, clique em **Esqueci a senha**.
   - **Esperado:** agora abre a página **Esqueceu a senha?**, com o texto "Informe seu e-mail para receber um link e criar uma senha nova.", o campo **E-mail**, o botão **Enviar link** e o link **Voltar ao login**.
4. Digite `recepcao.mcz@exemplo.test` e clique em **Enviar link**.
   - **Esperado:** o formulário some e aparece "Se houver uma conta com esse e-mail, enviamos um link para criar uma senha nova. Ele vale 30 minutos. Confira também a caixa de spam."
5. Clique em **Voltar ao login**, depois em **Esqueci a senha** de novo, e peça o link para um e-mail **sem conta**, por exemplo `ninguem@exemplo.test`.
   - **Esperado:** a **mesma mensagem** do passo 4. A tela nunca diz se o e-mail existe.
6. No Terminal (numa aba nova, `Cmd+T`), abra a pasta dos e-mails:

   ```bash
   open /tmp/saude-livre-emails
   ```

   - **Esperado:** há **um arquivo** terminado em `.json`, o do passo 4. O e-mail sem conta (passo 5) não gerou arquivo.
7. Abra o arquivo com o editor de texto (clique com o botão direito → **Abrir com** → **TextEdit**).
   - **Esperado:** o assunto é "Redefinição de senha — Rede Demo Vacinas Nordeste"; o texto começa com "Olá," e o primeiro nome da pessoa, avisa que o link vale por 30 minutos e uma vez só, e diz para ignorar o e-mail se não foi você que pediu. O link começa com `http://localhost:3100/redefinir-senha#token=`.

### Parte D — Criar a senha nova

8. Copie o link inteiro do arquivo e cole numa **janela anônima** do navegador.
   - **Esperado:** abre a página **Crie sua nova senha**, com "Escolha uma senha nova para acessar sua conta.", os campos **Nova senha** e **Confirme a nova senha** e o botão **Salvar nova senha**. A barra de endereço mostra só `localhost:3100/redefinir-senha`: o código do link sai dela assim que a página abre.
9. Digite senhas **diferentes** nos dois campos e clique em **Salvar nova senha**.
   - **Esperado:** aparece "As senhas não coincidem", e os dois campos ficam vazios. O link continua valendo.
10. Digite uma senha **curta**, com menos de 12 caracteres, nos dois campos e clique em **Salvar nova senha**.
    - **Esperado:** aparece "A senha deve ter pelo menos 12 caracteres", e os campos ficam vazios.
11. Digite nos dois campos uma senha **longa e nova** (por exemplo, uma frase com 4 palavras) e clique em **Salvar nova senha**.
    - **Esperado:** aparece **Senha alterada**, com "Senha alterada. Entre com a senha nova." e o botão **Ir para o login**. Nenhuma sessão é aberta.
12. Volte à pasta dos e-mails.
    - **Esperado:** chegou um segundo arquivo, com o assunto "Sua senha foi alterada — Rede Demo Vacinas Nordeste". Ele **não tem link**, só o aviso de procurar o administrador se não foi a própria pessoa.
13. Clique em **Ir para o login** e tente entrar com a **senha antiga**.
    - **Esperado:** "E-mail ou senha incorretos."
14. Entre com a **senha nova**.
    - **Esperado:** a Recepção entra normalmente.
15. Abra uma aba nova, cole **o mesmo link** do passo 8, digite outra senha nova nos dois campos e clique em **Salvar nova senha**.
    - **Esperado:** a página troca para **Não foi possível redefinir a senha**, com "Link inválido ou vencido. Peça outro." e o link **Pedir outro link**. O link vale uma vez só, e a senha não muda.

### Parte E — Regras de segurança

16. **Sessão aberta cai.** Entre como a Recepção numa janela anônima e deixe-a aberta. Em outro navegador, peça um link novo para ela (passos 3 e 4), abra o link do arquivo novo e salve outra senha nova. Volte à janela que estava aberta e clique em qualquer item do menu.
    - **Esperado:** a janela antiga volta para a tela de login. Quem estava usando a senha antiga sai do sistema.
17. **O MFA continua.** Repita os passos 3 a 11 para o **Gerente Teste Maceió** e entre com a senha nova.
    - **Esperado:** o sistema pede o código de 6 dígitos do aplicativo autenticador, mesmo num navegador que estava "lembrado". O e-mail sozinho troca a senha, mas não substitui o celular.
18. **Pedido novo cancela o anterior.** Peça dois links seguidos para o **Caixa Teste Maceió** (`caixa.mcz@exemplo.test`), que ainda não pediu nenhum. Abra o link do arquivo **mais antigo** dos dois e tente salvar uma senha nova.
    - **Esperado:** "Link inválido ou vencido. Peça outro." Só o último link vale.
19. **Limite por hora.** Peça o link para o Caixa mais 2 vezes seguidas (com os 2 do passo 18, são 4 pedidos na mesma hora).
    - **Esperado:** a tela mostra sempre a mesma mensagem, mas a pasta recebe só mais **um** arquivo: no máximo 3 e-mails por hora para a mesma conta. Se aparecer "Tente novamente em …", espere o tempo indicado.
20. **Pessoa desativada.** Como Administrador, em **Administração → Usuários**, abra o **Auditor Teste**, clique em **Excluir** e depois em **Confirmar exclusão** (para um usuário, "Excluir" desativa: a janela explica que o cadastro fica no histórico). Peça o link para `auditor@exemplo.test`.
    - **Esperado:** a mesma mensagem na tela e **nenhum** arquivo novo na pasta. Depois, no mesmo usuário, clique em **Reativar usuário**.

### Parte F — Auditoria

21. Como Administrador, abra **Administração → Auditoria**.
    - **Esperado:** aparecem os eventos "Link de redefinição de senha enviado por e-mail" e "Senha redefinida pelo link do e-mail". Nenhum deles mostra a senha nem o link.

### Parte G — Voltar ao normal (opcional)

22. Para o sistema local voltar ao padrão, repita o passo 2 e devolva a linha `MAIL_PROVIDER=disabled` (a linha `MAIL_OUTBOX_DIR` pode ficar). Apague a pasta `/tmp/saude-livre-emails` se quiser: os links dela já não valem.

## O que fica de fora

- **O envio de verdade, por SMTP, na produção.** Ele depende do servidor de e-mail configurado pelo dono do servidor e do remetente escolhido pelo proprietário. Este roteiro usa só o envio simulado, que nunca sai do computador. A chegada na caixa de entrada (e no spam) fica fora deste roteiro: o ccasaude.com tem dados reais e não serve para teste.
- **Esquecer o celular do autenticador.** Continua com o administrador (redefinir o MFA da pessoa) ou com o comando de recuperação do administrador (`admin:recover`, no README do projeto).

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/decisions/ADR-0035-redefinicao-de-senha-por-email.md` · `.ai/reports/T-0061-review.md`.
