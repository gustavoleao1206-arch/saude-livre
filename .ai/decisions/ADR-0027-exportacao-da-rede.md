# ADR-0027 — Exportação completa da rede (M15a e M15c)

- **Status:** proposto (01/12/2026, Fase B do M15, segundo bloco). O número pode mudar na junção.
- **Contexto:**
  - a análise do M15 (seções 3.1, 3.3 e 5) pede a exportação completa para o administrador da rede, como portabilidade e
    como primeiro passo do encerramento;
  - "nenhum comando da plataforma lê dados de negócio das redes; a exportação é a única exceção, pedida pela própria
    rede" (3.3);
  - ela sai cifrada, com a chave por outro canal, fora do Git e de pastas sincronizadas, e é apagada do servidor
    depois da entrega (5);
  - sem dependência nova e sem serviço pago (não há e-mail no sistema).

## Decisão

1. **Quem pede é a rede, no sistema.** O administrador da rede (permissão nova `admin.data.export`, só de rede, sensível,
   portanto com MFA) pede em `POST /v1/tenant-exports`. Uma exportação aberta por rede de cada vez (índice único
   parcial). Sem o pedido aberto, o comando da plataforma recusa: a plataforma não exporta uma rede por conta própria.
2. **Quem gera é a plataforma, no servidor.** `platform tenant-export --slug <rede> --request <código> --operator "<quem>"`
   (o código aparece em `platform tenants`). É a única operação da plataforma que lê dados de negócio.
   - Uma só transação REPEATABLE READ, com o `app.tenant_id` da rede: todas as tabelas saem do mesmo retrato do banco.
     Se algo falhar, nada fica gravado.
   - A rede suspensa é recusada (o administrador não entraria para baixar).
   - Fica na auditoria da rede (`tenant_export.generated`, sem pessoa) e na da plataforma (`tenant.exported`, só
     números: tamanho, tabelas, linhas e SHA-256).
3. **O que sai.** Toda tabela com `tenant_id`, mais a linha da rede em `tenants`. A lista vem do catálogo do banco, e
   uma tabela nova entra sozinha. A classificação fica em `export-catalog.ts`:
   - **sai aberto** o que está cifrado no banco: CPF, CNS e documento estrangeiro, o CNS do profissional e do vacinador,
     os motivos das aplicações e das doses anotadas, a chave PIX das devoluções e o XML das NFS-e;
   - **fica de fora** o que é segredo de acesso ou controle técnico: o resumo da senha, as sessões, os dispositivos
     confiáveis, o MFA e os códigos de recuperação, o certificado A1 e a senha dele, os índices cegos, as chaves de
     idempotência, os contadores de uso, o "visto" dos avisos, os "vistos recentemente" e a própria exportação;
   - **falha fechada:** a exportação recusa, sem gerar nada, se encontrar uma coluna binária ou com nome de segredo
     (`hash`, `secret`, `token`, `password`, `sealed`, `cipher`, `key`…) sem classificação. Um segredo novo nunca sai
     por descuido. Também recusa se uma coluna cifrada não abrir (chave do servidor diferente).
4. **Formato.** Um ZIP com:
   - `dados/<tabela>.csv`, um por tabela: RFC 4180, vírgula, CRLF, UTF-8 sem BOM;
     - todo valor não nulo vai entre aspas, e o nulo é o campo vazio sem aspas, a convenção do `COPY … CSV` do
       PostgreSQL, que carrega os arquivos de volta;
     - os valores saem no formato de texto do PostgreSQL: datas em ISO 8601 UTC, números exatos e JSON como texto;
     - os dados vão sem alteração, para não perder fidelidade. O LEIA-ME orienta a abrir no Excel pelo assistente de
       importação, que não interpreta fórmulas;
   - `manifesto.json`: a rede, o pedido, as convenções do CSV e, por tabela, as colunas com o tipo, as linhas, o SHA-256
     do CSV e o que ficou de fora, com o motivo;
   - `LEIA-ME.txt`: como abrir e o aviso de dados pessoais e de saúde (a rede é a controladora).
5. **Cifra: ZIP AES-256 no padrão WinZip AE-2**, escrito à mão com `node:crypto` e `node:zlib`, sem dependência nova.
   Abre no 7-Zip, no Keka e no The Unarchiver.
   - Cada arquivo do ZIP tem sal próprio de 16 bytes.
   - Chaves: PBKDF2-HMAC-SHA1 com 1000 iterações, fixas no padrão. Cifra AES-256 em modo contador. Autenticação
     HMAC-SHA1 sobre o cifrado, cifrar e depois autenticar.
   - O CRC fica zerado (AE-2).
   - Os nomes dos arquivos e os tamanhos ficam às claras, como em todo ZIP: são só nomes de tabela.
   - Como as iterações são poucas, **a senha nunca é escolhida por pessoa**: 24 símbolos aleatórios de um alfabeto sem
     ambiguidade, cerca de 119 bits, em seis grupos de quatro para ditar.
   - Sem ZIP64: mais de 4 GiB ou de 65.535 arquivos recusa.
   - Conferido nos testes com o leitor próprio e, onde existe, com o `7zz t`.
6. **Guarda e entrega do arquivo.** O ZIP já cifrado fica no banco (`tenant_export_chunks`, pedaços de 1 MiB, RLS
   forçada): a entrega obedece ao mesmo isolamento por rede do resto, sem pasta no servidor e sem volume.
   - O `sl_app` só lê e apaga os pedaços: quem grava é o comando, com o papel de migração. O pedido só muda as colunas
     dos passos, por privilégio de coluna.
   - O administrador baixa em `GET /v1/tenant-exports/:id/file`, com CSRF também na leitura. São até 5 downloads, cada
     um auditado, por 72 horas. Confere o SHA-256 mostrado na lista.
   - O arquivo **some do servidor** na confirmação do recebimento (`POST …/confirm`, só depois de baixar), no
     cancelamento ou no vencimento. A limpeza operacional, de hora em hora, chama `expire_tenant_exports()`, SECURITY
     DEFINER.
   - O pedido não gerado vence em 30 dias.
7. **Entrega da senha por outro canal.** O comando mostra a senha uma única vez, no terminal ou num arquivo novo com
   permissão 0600, como a senha provisória do primeiro acesso. O operador a dita por telefone ou a entrega
   pessoalmente. Ela não passa pela API, não fica no banco nem em log.
   - Assim, o arquivo e a senha seguem por caminhos separados: quem só tem a sessão do administrador leva um ZIP
     ilegível, e quem só ouviu a senha não tem o arquivo.
8. **Web:** o repasse `/api/*` limitava a 30 s a resposta inteira. Passa a limitar só a espera pelo início da resposta,
   para o download grande não cair numa conexão lenta.

## Consequências

- `tenant_exports` e `tenant_export_chunks` entram nas listas de limpeza, na matriz de RLS e na suíte de isolamento,
  que ganha as cinco rotas novas, com uma exportação pronta em cada rede.
- Contratos 0.30.1 (provisório): `tenant-exports.ts`, a permissão `admin.data.export`, as ações de auditoria
  `tenant_export.*` e os problemas `tenant_export.*`.
- Os pedaços entram nas cópias de segurança feitas enquanto a exportação está pronta (até 72 horas). São só o cifrado,
  sem a senha, que não fica gravada, e somem quando as cópias vencem.
- O operador da plataforma vê a senha. Ele já opera o servidor e o banco: o controle aqui é o pedido da rede, a
  trilha nas duas auditorias e o caminho separado do arquivo.
- Telas (Codex): a exportação em Administração, com o pedido, a situação, o download (com o CSRF, como o CSV dos
  relatórios), o SHA-256, a confirmação e o cancelamento.

## Perguntas ao proprietário

Ver `.ai/architecture/M15-administracao-saas.md`, seção 10 (rede suspensa e prazo de guarda).
