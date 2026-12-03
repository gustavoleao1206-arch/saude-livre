# ADR-0033 — Importação de planilhas pela tela (pacientes do SuaERPWeb e fornecedores)

- **Status:** aceito (01/12/2026, Claude). O número pode mudar na junção.
- **Pedido do proprietário:** "crie o botão de enviar as planilhas e cadastrar de forma automática".
- **Contratos:** 0.34.0 (`data-imports.ts`; a permissão `admin.data.import`; os problemas `data_import.*`; a auditoria `data_import.*`).
- **Base:** ADR-0023 (importação de pacientes do SuaERPWeb pelo comando `patients:import`), ADR-0029 (`DATA_ENVIRONMENT`), ADR-0032 §2 (o ZIP feito à mão) e `infra/production/README.md` ("Antes de dados reais" e "Uma réplica só").

## Contexto

- O comando `patients:import` (ADR-0023) lê o relatório de pacientes em CSV, mas só quem tem acesso à VPS consegue rodá-lo. O proprietário quer subir a planilha pela tela, com uma prévia antes.
- A planilha de fornecedores que a rede usa tem o cabeçalho `Nome | telefone | E-mail | Nome | Razão Social | CNPJ`: o primeiro "Nome" é o contato (representante) e o segundo, o nome fantasia.
- O proprietário sobe o arquivo do Excel (XLSX). Não há leitor de XLSX no projeto, e a política do `pnpm-workspace.yaml` desaconselha dependência nova.
- As chaves de cifragem da produção de hoje estão nos backups da homologação. Paciente real só depois de "Antes de dados reais".

## Decisão

### 1. Fluxo assíncrono, sem guardar o arquivo

O arquivo e as linhas ficam **só na memória do processo da API**. Nada vai para banco temporário, disco, log ou erro. A API roda numa réplica só, então um registro em memória basta. Se a API reiniciar, a importação aberta some e a rede envia de novo.

1. `POST /api/v1/imports/{kind}` (`patients` ou `suppliers`):
   - o corpo é o próprio arquivo, com `Content-Type` `text/csv` ou `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`. O `express.raw` vale só nessas duas rotas e nesses dois tipos, até 5 MB (acima, 413);
   - o nome do arquivo vem no cabeçalho opcional `X-File-Name`, em percent-encoding. A API tira o caminho e os caracteres de controle e corta em 120 caracteres. O nome não vai para a auditoria;
   - o formato e o cabeçalho são conferidos na hora. Arquivo ou cabeçalho inválido dá 422 (`data_import.file_invalid`, `data_import.header_invalid`, `data_import.no_rows`, `data_import.too_many_rows`), sem citar valores: o `detail` diz só a linha, a coluna esperada ou o limite;
   - a resposta é 202, com a importação em `checking`.
2. **A conferência** roda em segundo plano: é a mesma carga em simulação (`dryRun`), só com leituras. Termina em `ready`, com a prévia (as contagens) e as linhas com problema (o número da linha e os códigos dos motivos, até 500).
3. `POST /api/v1/imports/{id}/confirm` ("Cadastrar"):
   - pede `Idempotency-Key`. A tabela de idempotência guarda só o id da importação (`replayById`);
   - só a partir de `ready` e só por quem enviou (`data_import.not_owner`, 403);
   - a permissão é conferida de novo;
   - passa a `running`, antes de qualquer espera: uma segunda confirmação recebe `data_import.not_ready`;
   - a carga roda em segundo plano, com a sessão de quem confirmou, e termina em `done` com as contagens reais.
4. `POST /api/v1/imports/{id}/cancel` descarta a importação em `checking` ou `ready`. Qualquer administrador da rede pode cancelar, para destravar.
5. `GET /api/v1/imports` lista as importações da rede que estão na memória, da mais nova. `GET /api/v1/imports/{id}` traz uma.
6. **Prazos:**
   - `ready` vence em 30 minutos (`expired`);
   - ao terminar (`done`, `failed`, `canceled` ou `expired`), as linhas saem da memória;
   - o resumo fica 6 horas, ou até a API reiniciar;
   - o prazo é conferido a cada chamada e por um temporizador de 1 minuto (desligado nos testes, que usam o relógio do teste).
7. **Trava:** uma importação aberta (`checking`, `ready` ou `running`) por rede. A segunda recebe `data_import.already_open` (409).
8. **Escopo:**
   - o tenant vem sempre da sessão. A importação de outra rede responde 404, igual a um id inexistente;
   - a unidade dos pacientes é a da requisição (o `X-Unit-Id` validado ou a ativa), com `patients.write` nela. Sem unidade, `data_import.unit_required`. Ela vira o `unitId` do `runLegacyImport` e a unidade dos cadastros.
9. **Rodar de novo não duplica:** os pacientes, pelo `patient_legacy_refs`, inclusive quando o mesmo relatório é enviado com outra unidade ativa (adendo de 03/12/2026 no ADR-0023); os fornecedores, pelo CNPJ (o que já existe é pulado e não muda).
10. **Falha inesperada no meio:** a importação para em `failed`, com só o TIPO do erro (o nome e o código, nunca a mensagem). Ficam as contagens até ali. O que já entrou fica, e rodar de novo pula o que já entrou. A API desligando no meio da carga também para em `failed` (`ApiShutdownError`), nunca em `done`.

### 2. Reaproveitamento

- **Pacientes:**
  - `mapLegacyRow` e `runLegacyImport` (ADR-0023), com a `RequestAuth` real da sessão (não o `importAuth` do comando);
  - o `runLegacyImport` ganhou dois ganchos opcionais: `onProgress`, para o progresso e as contagens até uma falha, e `shouldStop`, para a conferência cancelada parar;
  - os códigos de exclusão, de revisão e dos campos descartados passaram para os contratos (`PATIENT_IMPORT_*`), com os rótulos da tela. O `rows.ts` os importa;
  - o número de série de data do Excel com a fração da hora (a célula de data e hora do XLSX) passou a valer.
- **Fornecedores:** `SuppliersService.create`, com a validação do CNPJ, o telefone normalizado e a auditoria `supplier.created`.
- **Planilha:**
  - o CSV usa o leitor do ADR-0023 (`csv.ts`): `;`, `,` ou tabulação, UTF-8 com ou sem BOM, ou Windows-1252;
  - os cabeçalhos são normalizados (minúsculas, sem acento, espaços colapsados).

### 3. O leitor de XLSX feito à mão (`core/import/`)

- **`zip-reader.ts`:**
  - lê o ZIP pelo diretório central e descompacta com o `inflateRaw` do `node:zlib`;
  - confere o tamanho e o CRC-32 de cada parte;
  - recusa ZIP64, ZIP cifrado, em vários discos, com nome repetido e outro método além de *store* e *deflate*.
- **Contra a bomba de ZIP:**
  - até 200 partes;
  - a soma dos tamanhos descompactados declarados vai até 50 MB;
  - cada parte só descompacta até o tamanho declarado (`maxOutputLength`).
- **`xml.ts`:** um leitor de marcas e texto, sem árvore:
  - recusa `<!DOCTYPE` e `<!ENTITY`;
  - só decodifica as cinco entidades do XML e as numéricas;
  - tira o prefixo do namespace (`x:row`).
- **`xlsx.ts`:**
  - acha a pasta de trabalho por `_rels/.rels` e a primeira aba visível por `xl/workbook.xml` e `xl/_rels/workbook.xml.rels`;
  - lê as strings compartilhadas, com o texto rico (`<r><t>`), sem a leitura fonética;
  - lê as células `s`, `inlineStr`, `str`, `n`, `b`, `e` e `d`. As vazias são puladas pela referência da coluna;
  - o número vira texto sem notação científica e sem ".0", para o CNPJ e o telefone que o Excel guardou como número;
  - até 10.000 linhas de dados e 100 colunas com valor;
  - `line` é o número da linha no Excel, a que a pessoa vê.
- **Testes:**
  - os XLSX dos testes são sintéticos, montados com o `zip-writer` (`test/support/xlsx.ts`);
  - há casos de arquivo corrompido, truncado e com CRC trocado, de bomba (a soma declarada, o tamanho mentiroso e as partes demais), de ZIP cifrado e ZIP64, de DOCTYPE e de entidade.

### 4. Fornecedores

- **Cabeçalho:**
  - no formato da rede, o primeiro "Nome" é o contato e o segundo, o nome fantasia;
  - também valem os cabeçalhos explícitos "Contato", "Nome fantasia", "Razão social", "CNPJ", "Telefone" e "E-mail"/"Email";
  - CNPJ e razão social são obrigatórios. Uma coluna repetida dá `header_invalid`.
- **Linha:**
  - o CNPJ que o Excel guardou sem o zero à esquerda ganha o zero de volta;
  - CNPJ ausente, inválido ou repetido no arquivo, e razão social ausente ou inválida, deixam a linha de fora;
  - nome fantasia, contato, e-mail e telefone inválidos são descartados, e o fornecedor entra sem eles. A linha é listada com o motivo;
  - do telefone, vale o primeiro da célula, sem o 0 da operadora.

### 5. Permissão, segurança e LGPD

- **Permissão:**
  - `admin.data.import` é do módulo `admin`, sensível (MFA) e só de rede. Pela regra dos papéis, só o Administrador da rede a recebe;
  - a importação pede também o que o cadastro pede: os pacientes, `patients.write` na unidade; os fornecedores, `suppliers.manage` de rede. A recusa é `access.forbidden`, auditada (`AccessDeniedProblem`).
- **Pacientes reais só com o ambiente certo:**
  - a planilha de pacientes só é aceita com `DATA_ENVIRONMENT=real`, que o `env.ts` só aceita com `NODE_ENV=production`, ou nos testes automáticos (`NODE_ENV=test` com a origem local, só com dados sintéticos);
  - em desenvolvimento e na produção de demonstração, a resposta é `data_import.real_data_not_ready` (409). A mensagem aponta "Antes de dados reais";
  - a regra é o provedor `DATA_IMPORT_POLICY`, que o teste troca para provar as duas recusas;
  - os fornecedores valem em qualquer ambiente.
- **Auditoria:**
  - `data_import.started` (o tipo, o formato e as linhas);
  - `data_import.completed` (os totais: novos, ligados, já importados ou cadastrados, conflitos, de fora, revisão, descartados, recusas);
  - `data_import.failed` (o tipo do erro e as linhas processadas);
  - `data_import.canceled` (a situação anterior);
  - nunca o nome do arquivo nem um valor das linhas. As chaves foram escolhidas para o mascaramento não escondê-las (`cpfConflicts` vira `conflicts`);
  - cada pessoa e cada fornecedor têm o próprio evento, pelos serviços: `patient.created` com a origem `suaerpweb`, e `supplier.created`.
- **Nada do conteúdo em log:** o pino registra só o método, o caminho e o status, e o filtro de erros não loga o corpo. O log da importação tem só o tipo do erro.
- **CSRF:** as rotas de escrita usam o CSRF de sempre.
- **Isolamento:** as 5 rotas entram na matriz de isolamento, com uma importação pronta em cada rede.

## Consequências

- **A tela** é a T-0057, do Codex: "Importar planilhas" no menu de Administração, com os cartões Pacientes e Fornecedores. A fachada `features/admin/imports-data.ts` está pronta e testada. O repasse `/api/*` do web já leva o corpo binário (o `proxyClientMaxBodySize` padrão do Next é de 10 MB), e há teste com 5 MB.
- **A carga real dos pacientes pela tela** fica bloqueada até "Antes de dados reais" estar feito e o `DATA_ENVIRONMENT=real` ligado. O roteiro `infra/production/importar-pacientes.md` continua valendo para o comando.
- Uma réplica só: com duas réplicas da API, o registro em memória deixa de servir. Antes disso, a importação passa para uma fila no banco, cifrada.
- Uma importação grande (10.000 pacientes) leva alguns minutos, linha a linha, como o comando. A tela acompanha o progresso.
