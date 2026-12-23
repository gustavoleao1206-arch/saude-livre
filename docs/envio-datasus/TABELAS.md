# Envio ao DATASUS: tabelas oficiais e a conferência periódica

A Portaria GM/MS 5.663/2024 dá 15 dias para o sistema seguir uma regra nova. A tela de configuração mostra a data da última conferência e avisa quando ela
passa de 15 dias. O aviso não bloqueia o envio.

## Versões em uso (conferidas em 22/12/2026)

| Tabela | Versão | Onde está no CRM |
|---|---|---|
| Perfis e tabelas do RIA-R (`br.gov.saude.ria.fhir`) | 1.0.0, 15/12/2026 | `ria-profile.data.ts`, `rnds-terminology.ts` |
| Doses por vacina no Serviço Privado (Regras de entrada do PNI) | edição 5, 27/11/2026 | `rnds-private-doses.ts` |
| Erros da RNDS (`RNDSErros`) | 1.0.0, 17/12/2026 | `rnds-errors.ts` |

## O que a comparação achou

| Tabela | Oficial | CRM | Diferença |
|---|---|---|---|
| BRImunobiologico | 119 | 72 | As 47 que faltam são soros, imunoglobulinas, diluentes e vacinas da covid-19 |
| BRFabricantePNI | 100 | 52 | Só os de vacina de clínica privada |
| BRGrupoAtendimento | 109 | 87 | Só os que fazem sentido no serviço privado |
| BRViaAdministracao e BRLocalAplicacao | 70 e 24 | 5 e 10 | Só as vias e os locais que a tela de aplicação oferece |

Corrigido nesta entrega: os códigos **68, 73 e 92** estão inativos e deixaram de ser aceitos; entrou o **119** (clesrovimabe). A migração não apaga código já
gravado no catálogo: a dose fica parada com "A vacina está sem um código ativo do SI-PNI" até alguém escolher o certo.

## Como conferir de novo

1. Abrir a [página de downloads do RIA](https://fhir.saude.gov.br/ria/pt-BR/downloads.html) e baixar o `package.tgz` numa pasta vazia, fora do repositório.
2. Descompactar e rodar, em `apps/api`:

   ```bash
   npx tsx src/scripts/rnds-official-package.ts /caminho/da/pasta/package
   ```

   O programa só lê os arquivos. Ele lista os códigos novos, retirados e inativados. Uma pessoa decide o que entra.
3. Se a versão do pacote mudou, rodar de novo com `--perfil`, que regrava o recorte dos perfis, e depois os testes do envio.
4. Abrir as [Regras para registros vacinais](https://www.gov.br/saude/pt-br/composicao/svsa/pni/regras-para-registros-vacinais) e ver se há edição nova das
   Regras de entrada. Se houver, comparar as linhas da estratégia "Serviço Privado" com `rnds-private-doses.ts`.
5. Atualizar `RNDS_TERMINOLOGY` (versões e `reviewedOn`), a tabela acima e o registro de contratos.
