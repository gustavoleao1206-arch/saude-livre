# Roteiro 10 — M15 Administração SaaS

> **Situação:** implementado em 01/12/2026 (ADR-0026 a ADR-0029 e ADR-0031), com as telas em 02/12/2026 (T-0059), esperando a homologação do proprietário. A Parte I, do cartão CNPJ e do endereço da unidade, é de 28/11/2026 (ADR-0022, T-0042).
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)) e uma rede de teste criada neste roteiro. Nunca no ccasaude.com, e nunca rode os comandos `platform` no servidor de produção.

## Objetivo

Conferir que o sistema opera várias redes, cada uma isolada das outras, e que:

- a rede tem nome e logotipo próprios na barra lateral, nos impressos e no login do endereço dela;
- o administrador pede a exportação completa da rede, e a equipe da plataforma a gera no Terminal; o arquivo sai cifrado, e a senha vai por outro caminho;
- a plataforma limita as unidades e os usuários ativos, com aviso a partir de 80%;
- a equipe da plataforma cria, lista, suspende e reativa redes pelo Terminal, e tudo fica na auditoria da plataforma;
- a mesma pessoa, com o mesmo e-mail, trabalha em duas redes e escolhe a rede depois da senha;
- o cadastro da rede busca o cartão CNPJ na Receita (simulada no local) e copia o endereço para a unidade.

## Quem testa

- **Administrador** (`admin@rede-demo.test`): as telas da marca, da exportação, dos limites e do cadastro.
- **A equipe da plataforma**, no Terminal. No computador local, é o próprio proprietário. Na rede real, é quem tem acesso ao servidor.
- **O mesmo administrador numa rede de teste**, com o mesmo e-mail, a partir da Parte E.
- O **Auditor Teste** (`auditor@exemplo.test`) entra só como cadastro: é desativado e reativado na Parte D.

## Antes de começar

- O sistema local ligado (`pnpm dev`), a rede de demonstração e as pessoas de teste criadas ([preparação](README.md#2-preparar-o-ambiente), itens 2.2 e 2.3). Para o passo 7, ajuda ter uma venda paga dos roteiros anteriores.
- **Guarde o banco antes.** Este roteiro cria uma rede de teste, e não há comando para apagar uma rede. No Terminal, na pasta do projeto:

  ```bash
  pnpm db:backup
  ```

  Anote o nome do arquivo que aparece em "Backup salvo em …". O passo 44 usa esse arquivo para voltar ao banco de antes.
- **Os comandos da plataforma** vão numa segunda aba do Terminal (`Cmd+T`), na pasta do projeto. Todos levam `--operator "Homologação local"`: é o nome de quem opera, que fica na auditoria da plataforma. Sem ele, o comando recusa.
  - A primeira linha da resposta de cada comando é `Saúde Livre CRM — plataforma (banco: sl_dev)`. Se aparecer outro banco, pare.
  - Quando um comando recusa, ele explica o motivo, e o `pnpm` termina com `Command failed with exit code 2`. Nada é gravado.
- **Duas imagens na Mesa**, para o logotipo:
  - uma pequena: aperte `Cmd+Shift+4` e arraste um quadrado pequeno da tela, como um ícone. O Mac grava um PNG na Mesa, quase sempre com menos de 200 KB;
  - uma grande: aperte `Cmd+Shift+3` para fotografar a tela inteira. Esse arquivo passa de 200 KB e serve para conferir a recusa.
- **Um programa que abra ZIP com senha AES-256**, para a Parte C. O LEIA-ME da exportação indica o 7-Zip, o Keka ou o The Unarchiver. No Mac, o mais simples é o **The Unarchiver**, gratuito na App Store. Quem preferir o Terminal instala o 7-Zip com `brew install sevenzip`. O duplo clique do Mac pode não abrir esse tipo de ZIP.
- O celular com o aplicativo autenticador. A Parte F cadastra nele uma segunda conta com o mesmo e-mail.
- Um relógio para o passo 34, que espera 2 minutos.

## Passo a passo

### Parte A — O aviso de demonstração e a marca da rede

1. Abra <http://localhost:3100/login>, confira a tela e entre como Administrador.
   - **Esperado:** no login, a marca da Saúde Livre no alto e, no pé do quadro, o aviso "Ambiente de demonstração · dados fictícios". Esse aviso vem do servidor: na rede real, ele some (ver "O que fica de fora"). Depois de entrar, o alto da barra lateral mostra o nome da rede, "Rede Demo Vacinas Nordeste", no lugar da marca da Saúde Livre, porque a rede ainda não tem logotipo. No pé da barra, "Ambiente de demonstração". No **Dashboard**, o cartão **Seu acesso** mostra a **Rede**.
2. Abra **Administração → Configurações** e, no alto da página, clique em **Marca da rede**.
   - **Esperado:** a página **Marca da rede** mostra a marca atual, o campo **Nome de exibição** com "De 2 a 60 caracteres. Deixe vazio para usar o nome da rede: Rede Demo Vacinas Nordeste.", o botão **Salvar nome**, a parte **Logotipo** ("PNG, JPEG ou WebP, até 200 KB. Lados de 16 a 4.096 pixels.") com **Enviar logotipo**, e a parte **Endereços**, com "Nenhum endereço cadastrado."
3. Em **Nome de exibição**, digite só `X` e clique em **Salvar nome**.
   - **Esperado:** "Informe ao menos 2 caracteres". Nada muda na barra lateral.
4. Troque por `Vacinas Demo Nordeste` e clique em **Salvar nome**.
   - **Esperado:** "Marca atualizada." A marca da página e o alto da barra lateral passam a mostrar "Vacinas Demo Nordeste".
5. Em **Enviar logotipo**, escolha a imagem **grande** (a foto da tela inteira).
   - **Esperado:** "O logotipo pode ter até 200 KB." Nada é enviado. SVG também não é aceito, porque pode levar código escondido.
6. Em **Enviar logotipo**, escolha a imagem **pequena**.
   - **Esperado:** "Marca atualizada." Aparecem o tamanho ("… bytes · … × … pixels") e o "SHA-256: …" do arquivo; o campo passa a se chamar **Trocar**, e surge o botão **Remover**. No alto da barra lateral, o logotipo substitui o nome.
7. Confira os impressos. Em **Atendimento → Pacientes**, abra uma pessoa fictícia, aba **Cartão de vacinas**, clique em **Imprimir cartão** e depois em **Imprimir**. Se houver uma venda paga, abra-a em **Comercial → Vendas e caixa** e clique no botão **Recibo …** (com o número do recibo).
   - **Esperado:** a capa do cartão de vacinas e o **Recibo para impressão** mostram o logotipo e o nome "Vacinas Demo Nordeste". Cancele a impressão do navegador.

### Parte B — A marca no login, pelo endereço

8. A equipe da plataforma liga o endereço `localhost` à rede de demonstração. No computador local, é o endereço do sistema; na rede real, seria o domínio dela, como o ccasaude.com.

   ```bash
   pnpm --filter @sl/api platform tenant-domain --slug rede-demo --add localhost --operator "Homologação local"
   ```

   Recarregue a página **Marca da rede** e depois saia do sistema (menu do usuário, no alto da tela → **Sair**).
   - **Esperado:** no Terminal, `Endereço localhost acrescentado à rede "rede-demo".` Em **Endereços**, aparece `localhost`. A tela de login passa a mostrar, no alto, o logotipo e o nome "Vacinas Demo Nordeste" no lugar da marca da Saúde Livre. O aviso de demonstração continua.
9. Desligue o endereço e recarregue a tela de login:

   ```bash
   pnpm --filter @sl/api platform tenant-domain --slug rede-demo --remove localhost --operator "Homologação local"
   ```

   - **Esperado:** `Endereço localhost removido da rede "rede-demo".` O login volta a mostrar a marca da Saúde Livre: num endereço sem rede, vale a marca do produto.
10. Entre como Administrador e volte a **Marca da rede**. Clique em **Remover** (o logotipo). Depois apague o **Nome de exibição** e clique em **Salvar nome**.
    - **Esperado:** "Marca atualizada." nas duas vezes. **Enviar logotipo** volta, e a barra lateral volta a "Rede Demo Vacinas Nordeste", sem imagem. Sem logotipo, o cartão de vacinas e os recibos mostram o nome da rede no lugar do logotipo.

### Parte C — A exportação completa da rede

11. Em **Administração → Configurações**, clique em **Exportação da rede**.
    - **Esperado:** a página **Exportação da rede**, com **Como funciona** em 6 itens (entre eles, "A equipe da plataforma gera o arquivo em até 30 dias.", "Pronta, fica disponível por 72 horas para baixar, até 5 vezes." e "A senha do ZIP chega por telefone ou pessoalmente, nunca pelo sistema."), o botão **Pedir exportação completa**, **Pedidos da rede** com **Atualizar lista**, e "Nenhuma exportação pedida."
12. Clique em **Pedir exportação completa** e, na janela, em **Confirmar**.
    - **Esperado:** antes de confirmar, a janela avisa "O arquivo terá dados pessoais e de saúde de todas as pessoas da rede." Depois aparece o pedido **Pedida — esperando a equipe da plataforma**, com "Pedida por" o administrador, o "Prazo:" de 30 dias para a plataforma gerar, "Downloads: 0 de 5" e só o botão **Cancelar**. Ainda não há **Baixar**.
13. Clique de novo em **Pedir exportação completa** e em **Confirmar**.
    - **Esperado:** a janela mostra "Já existe uma exportação pedida ou pronta. Baixe, confirme ou cancele a atual antes de pedir outra." Feche-a com **Cancelar**. Continua um pedido só.
14. No pedido, clique em **Cancelar** e, na janela, em **Confirmar**.
    - **Esperado:** a janela explica "Cancelar a exportação remove o arquivo do servidor, se já estiver pronto." O pedido passa a **Cancelada**.
15. Peça de novo (**Pedir exportação completa** → **Confirmar**). No Terminal, liste as redes:

    ```bash
    pnpm --filter @sl/api platform tenants --operator "Homologação local"
    ```

    - **Esperado:** na tela, o pedido novo aparece no alto, acima do cancelado. No Terminal, a linha da `rede-demo`, com `ativa`, `do grupo`, `unidades 4 · usuários ativos 9 · pessoas …` e o nome da rede (os números podem ser maiores, se outros roteiros criaram cadastros); a linha `Exportação pedida por "rede-demo": --request …`, com um código longo, cheio de hífens; e `1 rede(s).` Nenhum dado de paciente aparece. Copie o código.
16. Gere a exportação. No comando, troque `CODIGO` pelo código copiado:

    ```bash
    pnpm --filter @sl/api platform tenant-export --slug rede-demo --request CODIGO --operator "Homologação local"
    ```

    - **Esperado:** um quadro com "SENHA DA EXPORTAÇÃO — exibida UMA única vez", a **senha** (seis grupos de quatro letras e números, separados por hífen), o arquivo (`exportacao-rede-demo-….zip`, o tamanho, as tabelas e as linhas), o `SHA-256` e o `Baixar até`, 72 horas depois. Anote a senha: na rede real, ela é ditada por telefone ou entregue pessoalmente, nunca pelo mesmo caminho do arquivo. Se o `CODIGO` não for trocado, o comando recusa: "Informe o pedido (--request, o código mostrado em "tenants")."
17. Na tela, clique em **Atualizar lista**.
    - **Esperado:** o pedido passa a **Pronta para baixar**, com o nome do arquivo, "… bytes · … tabelas · … linhas", o **SHA-256 da lista** igual ao do Terminal (com o botão **Copiar**), o "Prazo:" igual ao "Baixar até", "Downloads: 0 de 5" e os botões **Baixar**, **Confirmar recebimento** (ainda desabilitado) e **Cancelar**.
18. Clique em **Baixar**. Depois, confira o arquivo baixado pelo Terminal:

    ```bash
    shasum -a 256 ~/Downloads/exportacao-rede-demo-*.zip
    ```

    - **Esperado:** o ZIP vai para a pasta Downloads. Na tela, aparece o **SHA-256 recebido no download**, igual ao da lista; "Downloads: 1 de 5"; e **Confirmar recebimento** fica habilitado. O Terminal mostra o mesmo SHA-256: o arquivo chegou inteiro.
19. Abra o ZIP. Com o The Unarchiver: na pasta Downloads, clique com o botão direito no arquivo → Abrir com → The Unarchiver. Pelo Terminal, com o 7-Zip:

    ```bash
    7zz x ~/Downloads/exportacao-rede-demo-*.zip -o"$HOME/exportacao-teste"
    ```

    Digite primeiro uma senha errada e, depois, a certa, com os hífens.
    - **Esperado:** a senha errada não abre. A certa mostra o `LEIA-ME.txt`, o `manifesto.json` e a pasta `dados`, com um CSV por tabela (`patients.csv`, `units.csv`, `suppliers.csv`…). O LEIA-ME começa por "EXPORTAÇÃO COMPLETA DA REDE — SAÚDE LIVRE CRM", traz o nome da rede e o aviso de que o arquivo tem dados pessoais e de saúde e de que a rede é a controladora. Ele lista o que saiu legível (como o CPF, que no sistema fica cifrado) e o que ficou de fora (o resumo das senhas, as sessões, o MFA e o certificado digital).
20. (Opcional) Clique em **Baixar** mais 4 vezes.
    - **Esperado:** "Downloads: 5 de 5", "Limite de downloads atingido." e **Baixar** desabilitado.
21. Clique em **Confirmar recebimento** e, na janela, em **Confirmar**.
    - **Esperado:** a janela avisa "O arquivo sai do servidor e não pode ser baixado de novo." O pedido passa a **Recebida**, sem botões. Apague o ZIP baixado e a pasta aberta: os dados são fictícios, mas o hábito é o da rede real.

### Parte D — Os limites da rede

22. Grave os limites da rede de demonstração no uso de hoje: 4 unidades e os usuários ativos que o passo 15 mostrou (9, logo depois da preparação). Se o número for outro, use-o no `--users`:

    ```bash
    pnpm --filter @sl/api platform tenant-limits --slug rede-demo --units 4 --users 9 --operator "Homologação local"
    ```

    - **Esperado:** `Limites de "rede-demo": unidades 4 (ativas 4) · usuários ativos 9 (ativos 9).`
23. Abra **Administração → Unidades** e clique em **Nova unidade**. Preencha **Pessoa jurídica (CNPJ)** "11.222.333/0001-81 · Rede Demo Vacinas", **Nome da unidade** `Unidade Limite Teste`, **Código** `LIM-01` e **Cidade** `Maceió`; confira a **UF** AL e o **Fuso horário** America/Maceio. Clique em **Salvar**.
    - **Esperado:** antes de abrir o formulário, a lista mostra "A rede usa 4 de 4 unidades ativas." e "Criar ou reativar está bloqueado até liberar uma vaga ou falar com a equipe da plataforma." Ao salvar: "A rede chegou ao limite de unidades ativas. Desative uma unidade ou fale com a equipe da plataforma. A rede tem 4 de 4 unidades ativas." Nenhuma unidade é criada. Feche o formulário.
24. Abra **Administração → Usuários** e clique em **Novo usuário**. Preencha **Nome completo** `Suporte Teste Limite`, **E-mail** `suporte.limite@exemplo.test`, **Papel do vínculo 1** Recepção e **Unidade do vínculo 1** Demo Maceió - Ponta Verde. Clique em **Criar usuário**.
    - **Esperado:** a lista mostra "A rede usa 9 de 9 usuários ativos." e a mesma linha do bloqueio. Ao criar: "A rede chegou ao limite de usuários ativos. Desative um usuário ou fale com a equipe da plataforma. A rede tem 9 de 9 usuários ativos."
25. Libere uma vaga: abra o **Auditor Teste**, clique em **Excluir** e em **Confirmar exclusão** (para um usuário, "Excluir" desativa). Volte à lista e crie o `Suporte Teste Limite` como no passo 24.
    - **Esperado:** depois de desativar, o aviso muda para "A rede usa 8 de 9 usuários ativos.", sem a linha do bloqueio: é o aviso de 80%. A criação passa e mostra a **Senha provisória** (marque **Anotei a senha** e clique em **Concluir**). O aviso volta a "9 de 9", com o bloqueio.
26. Tente reativar o Auditor: na lista, escolha **Situação** "Desativado", abra o **Auditor Teste**, clique em **Reativar usuário** e, na janela, em **Confirmar**.
    - **Esperado:** a janela mostra "A rede chegou ao limite de usuários ativos. Desative um usuário ou fale com a equipe da plataforma. A rede tem 9 de 9 usuários ativos." O Auditor continua desativado. Quem já estava ativo não perde o acesso: o limite só barra o próximo.
27. Tire os limites:

    ```bash
    pnpm --filter @sl/api platform tenant-limits --slug rede-demo --units none --users none --operator "Homologação local"
    ```

    Depois reative o **Auditor Teste** (**Reativar usuário** → **Confirmar**) e desative o `Suporte Teste Limite` (**Ações** → **Excluir** → **Confirmar exclusão**).
    - **Esperado:** `Limites de "rede-demo": unidades sem limite (ativas 4) · usuários ativos sem limite (ativos 9).` Os avisos somem das listas de usuários e de unidades, e a reativação passa.

### Parte E — Uma rede de teste

28. Crie a rede de teste, do grupo, com o **mesmo e-mail** do administrador da rede de demonstração. Todos os dados vão por opção e são fictícios. Cole o comando inteiro: as barras no fim das linhas fazem dele um comando só.

    ```bash
    pnpm --filter @sl/api platform tenant-create \
      --tenant-name "Rede Teste Homologação" \
      --cnpj "67.890.123/0001-16" \
      --corporate-name "Rede Teste Homologação Ltda" \
      --trade-name "Rede Teste" \
      --unit-name "Teste Maceió - Centro" \
      --unit-code "TST-01" \
      --unit-city "Maceió" \
      --unit-uf "AL" \
      --admin-name "Administrador Rede Teste" \
      --admin-email "admin@rede-demo.test" \
      --operator "Homologação local"
    ```

    - **Esperado:** "Termos de consentimento criados como RASCUNHO: publique-os em Configurações depois da revisão jurídica.", `Rede criada: Rede Teste Homologação (rede-teste-homologacao) · 1 unidade(s).` e o quadro "SENHA PROVISÓRIA — exibida UMA única vez", com o e-mail `admin@rede-demo.test`, a senha e a validade de 72 horas. Anote a senha. O fuso vem da UF, e o CNES fica vazio.
29. A trava da rede de fora do grupo. No Terminal, aperte a seta para cima para trazer o comando do passo 28, acrescente ` --external` no fim e aperte `Enter`.
    - **Esperado:** "Rede de fora do grupo só entra com o contrato SaaS e os documentos da LGPD (decisão M15-1): informe --saas-contract e --lgpd-docs. Nada foi gravado." Uma rede de fora do grupo só entra com as referências desses documentos.
30. Liste as redes de novo (o comando do passo 15).
    - **Esperado:** duas linhas, `rede-demo` e `rede-teste-homologacao` (`ativa`, `do grupo`, `unidades 1 · usuários ativos 1 · pessoas 0`), e `2 rede(s).` A partir daqui, o `admin:recover` desse e-mail pede `--tenant rede-demo` (ou `--tenant rede-teste-homologacao`), porque o e-mail tem conta nas duas redes.

### Parte F — A mesma pessoa em duas redes

31. Numa janela anônima, entre com `admin@rede-demo.test` e a **senha provisória** do passo 28. Na troca obrigatória, use como senha nova **a mesma senha** que o administrador usa na rede de demonstração. Cadastre o autenticador: no aplicativo, a conta nova tem o mesmo nome da antiga, então renomeie-a para "Rede Teste", se o aplicativo deixar.
    - **Esperado:** nenhuma escolha de rede: só a rede de teste conferiu com a senha provisória, e o sistema entra direto nela. Depois do MFA e dos códigos de recuperação, o **Dashboard** mostra em **Seu acesso** a **Rede** "Rede Teste Homologação", e a barra lateral, o nome dela.
32. Saia (**Sair**) e entre de novo com `admin@rede-demo.test` e a senha, que agora é a mesma nas duas redes.
    - **Esperado:** em vez do código do autenticador, aparece **Escolha a rede**, com "A escolha vale por 2 minutos. Selecione a rede para continuar." e dois botões, "Rede Demo Vacinas Nordeste" e "Rede Teste Homologação", nenhum marcado. O campo da senha sumiu.
33. Clique em "Rede Teste Homologação". Depois, saia, entre de novo e escolha "Rede Demo Vacinas Nordeste".
    - **Esperado:** cada escolha segue o login daquela conta. Na rede de teste, o código é o da conta "Rede Teste" do aplicativo, se o navegador não estiver lembrado, e abre o **Dashboard** dela. Na rede de demonstração, o sistema pede o código da conta antiga, porque o "Lembrar este dispositivo" de uma rede não vale para a outra, e abre o **Dashboard** da rede de demonstração, com os dados dela.
34. Saia e entre de novo. Na tela **Escolha a rede**, espere 2 minutos e meio e só então clique numa rede.
    - **Esperado:** "A escolha da rede expirou. Entre de novo com seu e-mail e senha." A tela volta ao formulário de login. Entrando de novo, a escolha aparece outra vez.

### Parte G — Suspender e reativar a rede de teste

35. Entre na rede de teste e deixe essa janela aberta no **Dashboard**. No Terminal, suspenda a rede:

    ```bash
    pnpm --filter @sl/api platform tenant-suspend --slug rede-teste-homologacao --reason "Teste de homologação da suspensão" --operator "Homologação local"
    ```

    - **Esperado:** `Rede "rede-teste-homologacao" suspensa. Sessões encerradas: 1.` (ou mais, se houver outras janelas abertas nela). No `tenants`, a linha dela passa a `suspensa`.
36. Volte à janela aberta e clique em qualquer item do menu.
    - **Esperado:** a janela deixa de funcionar: a página não carrega e aparece "Não foi possível carregar esta página", com **Tentar novamente** e **Sair**. No sistema local, o Next também pode mostrar um aviso vermelho no canto da tela. Clique em **Sair**: volta ao login.
37. Entre com `admin@rede-demo.test` e a senha e escolha "Rede Teste Homologação". Em seguida, escolha "Rede Demo Vacinas Nordeste".
    - **Esperado:** a escolha continua mostrando as duas redes. Na de teste: "Esta rede está suspensa. Fale com a equipe responsável pelo sistema." Na de demonstração, o login segue normalmente: a suspensão de uma rede não afeta a outra.
38. Reative a rede de teste:

    ```bash
    pnpm --filter @sl/api platform tenant-reactivate --slug rede-teste-homologacao --operator "Homologação local"
    ```

    Saia, entre e escolha "Rede Teste Homologação".
    - **Esperado:** `Rede "rede-teste-homologacao" reativada.` O login na rede de teste volta a funcionar, com os dados intactos.

### Parte H — As duas auditorias

39. Na rede de demonstração, abra **Administração → Auditoria**. Clique no nome de uma ação para ver os **Detalhes do evento**.
    - **Esperado:** aparecem "Nome de exibição da rede alterado", "Logotipo da rede trocado", "Logotipo da rede removido", "Exportação completa da rede pedida", "Exportação completa da rede cancelada", "Exportação completa da rede gerada pela plataforma" (com o **Autor** "Sistema"), "Exportação completa da rede baixada", "Recebimento da exportação completa confirmado" e "Senha conferida (login com passo pendente)", das vezes em que a escolha da rede apareceu. Nenhum evento mostra a senha do ZIP.
40. A auditoria da plataforma não tem tela nem comando de leitura: ela fica numa tabela do banco que só a equipe da plataforma lê. No computador local, para ver os últimos eventos:

    ```bash
    docker compose --env-file .env -f infra/docker/compose.dev.yml exec postgres psql -U postgres -d sl_dev -P pager=off -c "SELECT occurred_at, operator, action, details->>'slug' AS rede FROM platform_events ORDER BY occurred_at DESC LIMIT 20;"
    ```

    - **Esperado:** uma tabela com o horário (em UTC, 3 horas à frente de Brasília), o operador "Homologação local", a ação e a rede: `tenants.listed`, `tenant.domain_added`, `tenant.domain_removed`, `tenant.exported`, `tenant.limits_updated`, `tenant.created`, `tenant.suspended` e `tenant.reactivated`. A tentativa recusada do passo 29 não aparece, porque nada foi gravado. Nenhum dado de paciente aparece.

### Parte I — O cadastro da rede: cartão CNPJ e endereço da unidade

41. Em **Administração → Unidades**, aba **Pessoas jurídicas (CNPJ)**, abra **Ações** na "Rede Demo Vacinas Nordeste Ltda" e clique em **Alterar**. No quadro **Cartão CNPJ (Receita Federal)**, clique em **Atualizar pela Receita**.
    - **Esperado:** "Consultando a Receita…" e depois "Cartão atualizado pela Receita.", com o aviso "Consulta simulada: sem valor oficial." O cartão mostra **Endereço na Receita** "RUA SIMULADA · 1 · CENTRO SIMULADO · MACEIO / AL · CEP 57000-000", **Atividade principal** "8630-5/06 · Serviços de vacinação e imunização humana", **Situação na Receita** "ATIVA · 02/01/2020", **Porte** "MICRO EMPRESA" e "Consultado em … · Consulta simulada (sem valor oficial)". Junto à **Razão social** aparece "Na Receita: EMPRESA SIMULADA 0001 LTDA", mas o cadastro não muda. Nenhum sócio, telefone ou e-mail aparece.
42. Clique em **Novo CNPJ** e cadastre o **CNPJ** `99.876.543/0001-34`, com a **Razão social** `Teste Receita Fora do Ar Ltda`. Abra-o (**Ações** → **Alterar**) e clique em **Atualizar pela Receita**. Repita com `00.111.222/0001-81` e `Teste Receita Não Encontrado Ltda`.
    - **Esperado:** no primeiro, "A consulta à Receita está indisponível agora. O cadastro não mudou; tente de novo em instantes.", "O cadastro não mudou." e o botão **Tentar de novo**: na consulta simulada, todo CNPJ que começa com 99 está "fora do ar". No segundo, "A Receita não encontrou este CNPJ." e "O cadastro não mudou.", sem **Tentar de novo**: os que começam com 00 "não existem". Depois, desative os dois (**Ações** → **Excluir** → **Confirmar exclusão**).
43. Na aba **Unidades**, abra **Ações** na "Demo Maceió - Ponta Verde" e clique em **Alterar**. Clique em **Usar o endereço do CNPJ**, troque o **Número (opcional)** para `100` e clique em **Salvar**.
    - **Esperado:** antes, o formulário mostra "Endereço não informado". O botão preenche **CEP (opcional)** 57000-000, **Logradouro (opcional)** RUA SIMULADA, **Número (opcional)** 1 e **Bairro (opcional)** CENTRO SIMULADO, com "Endereço preenchido. Confira e ajuste os campos, se necessário."; a **Cidade** continua "Maceió". Depois de salvar, a lista mostra "RUA SIMULADA · 100 · CENTRO SIMULADO · Maceió / AL · CEP 57000-000".

### Parte J — Voltar ao banco de antes (opcional)

44. Para tirar a rede de teste e os cadastros deste roteiro, volte ao backup do início, antes de começar outro roteiro. Troque o nome pelo do arquivo anotado; o comando pede para digitar `sl_dev`:

    ```bash
    pnpm db:restore ~/Backups/saude-livre-crm/sl_dev-AAAAMMDD-HHMMSS.dump
    ```

    Apague também a conta "Rede Teste" do aplicativo autenticador.
    - **Esperado:** "Restaurado." O login com `admin@rede-demo.test` volta a entrar direto na rede de demonstração, sem a escolha da rede.

## O que fica de fora

- **Encerrar a rede e eliminar os dados.** O passo final do encerramento (eliminar os dados 30 dias depois da confirmação do recebimento da exportação, decisão M15-6) ainda está em revisão (ADR-0034), sem junção. Por isso não há comando para encerrar nem apagar uma rede, e a rede de teste fica no banco local até o passo 44.
- **A cobrança e o plano pago:** fora do escopo, só com a autorização do proprietário.
- **O teste automático com duas redes:** a escolha da rede e a exportação baixada e confirmada são conferidas por este roteiro e pelos testes da API e das telas, ainda sem o teste de ponta a ponta com duas redes.
- **O domínio próprio da rede na produção**, com a marca dela no login: depende de apontar o domínio para o servidor e configurá-lo lá. Aqui, o teste usa só `localhost`.
- **O aviso de demonstração some na rede real:** isso só acontece com `DATA_ENVIRONMENT=real`, que o sistema aceita apenas no modo de produção. Não dá para ver no computador local, e este roteiro não testa a produção.
- **A rede de fora do grupo de verdade:** só com o contrato SaaS e os documentos da LGPD, que dependem do jurídico.
- **Itens da análise do M15 ainda não feitos:** o usuário de suporte com prazo de validade (seção 3.6), o tamanho de cada rede na listagem e o catálogo de vacinas na criação da rede, que continua no comando `catalog:import-vaccines`.

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/architecture/M15-administracao-saas.md` · `.ai/decisions/ADR-0026-comandos-da-plataforma.md` · `.ai/decisions/ADR-0027-exportacao-da-rede.md` · `.ai/decisions/ADR-0028-email-por-rede-e-escolha-da-rede-no-login.md` · `.ai/decisions/ADR-0029-marca-por-rede.md` · `.ai/decisions/ADR-0031-limites-por-rede.md` · `.ai/decisions/ADR-0022-consulta-do-cnpj-na-receita.md` · `.ai/reports/T-0059-review.md` · `.ai/reports/T-0042-review.md`.
