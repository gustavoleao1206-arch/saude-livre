# Roteiro do integrador: homologação na RNDS

Só com dados fictícios. **Nada neste roteiro foi executado**: os testes locais usam uma RNDS de mentira, que roda no próprio computador, e não valem como
homologação.

## 1. Preparar

- Instalação separada, com banco próprio cujo nome contém `homolog`. A API recusa subir de outro jeito.
- `RNDS_PROVIDER=fhir`, `RNDS_ENVIRONMENT=homologation`. Não definir endereços: os oficiais já são o padrão (`ehr-auth-hmg` e `ehr-services-hmg`).
- O certificado A1 é enviado pelo proprietário, na tela Fiscal › Configuração. Nunca por linha de comando ou arquivo solto.
- O servidor precisa sair para a internet pelo IP informado na credencial.
- Se a conferência do certificado do servidor falhar, obter a cadeia ICP-Brasil no site oficial e indicar o arquivo em `RNDS_CA_FILE`. Nunca desligar a conferência.
- Pacientes de teste: os CPF e CNS que o DATASUS fornecer para homologação. Pedir na central de atendimento do portal, se não vierem com a credencial.

## 2. Configurar e testar a conexão

1. Envio ao DATASUS › Configuração: identificador do solicitante, CNES autorizado, validade. Salvar.
2. "Testar conexão". Esperado: "Conexão confirmada. Nenhum registro foi criado."

| Resposta | Causa provável |
|---|---|
| Acesso recusado | Certificado diferente do da credencial, credencial não aprovada ou IP não informado |
| Sem resposta | Saída da rede bloqueada ou serviço fora do ar |

3. Definir o início e ligar.

## 3. Casos a executar

| # | Caso | Esperado |
|---|---|---|
| 1 | Uma dose completa | 201, identificador no painel, "Aceito em homologação" |
| 2 | Clicar em "Consultar agora" numa dose incerta | Vincula o mesmo identificador; nenhuma segunda dose |
| 3 | Duas vacinas no mesmo atendimento | Dois identificadores |
| 4 | Paciente só com CNS | Aceito |
| 5 | BCG | Aceita com a resposta sobre hanseníase |
| 6 | Fabricante trocado de propósito no catálogo | Recusa explicada em português; corrigir o catálogo reenvia sozinho |
| 7 | Desligar a rede logo depois do envio | "Conferindo na RNDS", e depois "Aceito em homologação" pela consulta |
| 8 | Retificar o grupo de atendimento | Novo identificador, o anterior no histórico |
| 9 | Retificar de novo a mesma dose | O sistema não oferece: o limite oficial é uma substituição |
| 10 | Estornar e excluir por "registro duplicado" | 204, "Excluída da RNDS" |
| 11 | Estornar e manter | Nada é enviado |
| 12 | Recusa de uma exclusão ou retificação | "Tentar de novo" ou "Manter como está"; o registro aceito continua valendo |
| 13 | Outra unidade, sem credencial | "Aguardando liberação"; nada sai pela credencial alheia |
| 14 | Corrigir na Central o lote de uma dose aceita | Uma retificação, com o identificador local original; o original fica "Corrigida por outro registro" |
| 15 | Corrigir de novo a dose do caso 14 | Nada sai; a tela pede a decisão sobre a versão que está na RNDS |

**Pontos para confirmar com o DATASUS**, porque a documentação não fecha:

1. A consulta por identificador responde vazio com 200 ou com 404 quando o registro não existe? O CRM aceita os dois.
2. Quanto tempo depois do 201 a consulta passa a achar o registro?
3. Uma dose estornada no CRM e lançada de novo entra na causa "registro duplicado" da NT 9/2021?
4. O profissional pode ser identificado pelo CPF no `Authorization`? O aviso do portal fala em CPF como prioritário, e os manuais só mostram o CNS.
5. O limite de uma substituição por documento continua valendo no guia 1.0.0?
6. Depois de uma exclusão, a consulta por identificador responde 410, lista vazia ou o documento com `entered-in-error`? O CRM aceita os três.
7. Um erro 500 com código `ERR998` garante que nada foi gravado? Até a resposta, o CRM consulta antes de repetir.

## 4. Evidências (o portal pede as três)

1. Tela do **validador local** com o documento aceito. É um programa do DATASUS em Java 8, baixado na página do RIA junto com o arquivo de definições. Rodar num
   computador do integrador, fora do servidor.
2. Tela com o **cabeçalho da resposta** da criação (201 e `Location`).
3. Tela com o **Bundle enviado**.

Juntar num PDF de até 10 MB e entregar ao gestor. Conferir antes que não há token, certificado nem pessoa real nas imagens.

## 5. Encerrar

Registrar data, caso, identificador e resultado de cada linha da tabela 3. Só então o proprietário decide a produção.
