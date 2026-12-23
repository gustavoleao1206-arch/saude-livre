import { isIP } from 'node:net';
import { z } from 'zod';

/**
 * Valor de `app.set('trust proxy', ...)` do Express (ver README, "IP do cliente"):
 * - `false`: não confia em proxy nenhum — `req.ip` é o IP do socket (padrão);
 * - número N: confia nos N saltos mais próximos (o IP vem da N-ésima entrada do `X-Forwarded-For`
 *   contada da direita); só é seguro se NADA além do web alcança a API;
 * - lista de sub-redes: confia só em quem conecta a partir delas (`loopback`, `linklocal`,
 *   `uniquelocal`, IP ou CIDR) — o recomendado em produção;
 * - `true`: confia em toda a cadeia (`req.ip` = entrada mais à esquerda, que o cliente escreve).
 *   Mantido por compatibilidade; não use em produção.
 */
export type TrustProxy = boolean | number | readonly string[];

/** Nomes de faixas aceitos pelo Express (`proxy-addr`). */
const TRUST_PROXY_RANGES = new Set(['loopback', 'linklocal', 'uniquelocal']);
/** Teto de saltos: além disso é engano de configuração (a topologia é borda → web → API). */
export const TRUST_PROXY_MAX_HOPS = 10;
const TRUST_PROXY_MESSAGE =
  'TRUST_PROXY deve ser false, true, um número de saltos (0 a ' +
  `${TRUST_PROXY_MAX_HOPS}) ou uma lista separada por vírgulas de loopback, linklocal, uniquelocal, IPs ou CIDRs ` +
  '(ex.: loopback ou 10.0.1.0/24)';

/** Faixa nomeada, IP (v4/v6) ou CIDR com prefixo válido para a família do endereço. */
function isTrustedRange(entry: string): boolean {
  if (TRUST_PROXY_RANGES.has(entry)) return true;
  const [address = '', prefix, ...rest] = entry.split('/');
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

/** Texto da variável → valor do Express; `null` = inválido. */
export function parseTrustProxy(raw: string): TrustProxy | null {
  const value = raw.trim().toLowerCase();
  if (value === 'false' || value === '') return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    return hops <= TRUST_PROXY_MAX_HOPS ? hops : null;
  }
  const entries = value.split(',').map((entry) => entry.trim());
  return entries.every(isTrustedRange) ? entries : null;
}

const TrustProxySchema = z
  .string()
  .default('false')
  .transform((raw, ctx): TrustProxy => {
    const parsed = parseTrustProxy(raw);
    if (parsed === null) {
      // A mensagem não repete o valor recebido (como as demais variáveis).
      ctx.addIssue({ code: 'custom', message: TRUST_PROXY_MESSAGE });
      return z.NEVER;
    }
    return parsed;
  });

/** Chave de 32 bytes em base64 padrão (como sai de `openssl rand -base64 32`). */
const isBase64Key32 = (value: string): boolean =>
  /^[A-Za-z0-9+/]{43}=?$/.test(value) && Buffer.from(value, 'base64').length === 32;

const base64Key32 = (name: string) =>
  z
    .string()
    .refine(isBase64Key32, `${name} deve ser uma chave de 32 bytes em base64 (gere com: openssl rand -base64 32)`);

/**
 * Remetente dos e-mails (ADR-0035): `endereco@dominio` ou `Nome <endereco@dominio>`, numa linha só (sem quebra de
 * linha: o valor vai para o cabeçalho `From`).
 */
export const MAIL_FROM_PATTERN = /^(?:[^<>\r\n"]{1,80} )?<?[^\s<>@"]{1,64}@[^\s<>@"]{1,190}\.[^\s<>@".]{2,63}>?$/;

/** `true`/`false` em texto (variáveis de ambiente). */
const booleanText = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'], { error: 'Use true ou false' })
    .default(fallback)
    .transform((v) => v === 'true');

/** Origem do web servida pelo próprio computador (desenvolvimento e E2E locais). */
export function isLoopbackOrigin(origin: string): boolean {
  const { hostname } = new URL(origin);
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

/**
 * Coerência entre `NODE_ENV` e `APP_ORIGIN` (revisão final do M01, S9). Antes, sem `NODE_ENV`, a
 * API caía em desenvolvimento em qualquer servidor: cookies sem `Secure`/`__Host-` e OpenAPI
 * exposto. Agora:
 * - sem `NODE_ENV`, só sobe com origem HTTP de loopback (o desenvolvimento local continua igual);
 * - origem HTTPS exige `NODE_ENV=production`;
 * - produção exige origem HTTPS, salvo loopback (E2E local com o build de produção).
 */
function checkEnvironment(
  env: { NODE_ENV?: 'development' | 'test' | 'production' | undefined; APP_ORIGIN: string },
  ctx: z.RefinementCtx,
): void {
  const https = env.APP_ORIGIN.startsWith('https:');
  const loopback = isLoopbackOrigin(env.APP_ORIGIN);
  if (env.NODE_ENV === undefined && (https || !loopback)) {
    ctx.addIssue({
      code: 'custom',
      path: ['NODE_ENV'],
      message: 'Defina NODE_ENV (production em servidor): sem ele a API só sobe para desenvolvimento local',
    });
  } else if (https && env.NODE_ENV !== undefined && env.NODE_ENV !== 'production') {
    ctx.addIssue({ code: 'custom', path: ['NODE_ENV'], message: 'Com APP_ORIGIN em HTTPS, use NODE_ENV=production' });
  } else if (env.NODE_ENV === 'production' && !https && !loopback) {
    ctx.addIssue({
      code: 'custom',
      path: ['APP_ORIGIN'],
      message: 'Em produção, APP_ORIGIN deve usar HTTPS (cookies __Host- exigem conexão segura)',
    });
  }
}

/**
 * Variáveis de ambiente da API, validadas na inicialização.
 * A API recusa subir com configuração inválida (fail fast).
 */
const EnvSchema = z
  .object({
    /**
     * Sem a variável vale `development` SÓ com `APP_ORIGIN` HTTP de loopback (desenvolvimento
     * local); em qualquer outra origem a API recusa subir (ver `checkEnvironment`).
     */
    NODE_ENV: z.enum(['development', 'test', 'production']).optional(),
    /** Balcão de vendas por unidade. Desligado por padrão em todos os ambientes. */
    SALES_DESK_UNITS: z.string().default(''),
    API_HOST: z.string().default('127.0.0.1'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3333),
    /** Conexão com o papel de aplicação (sl_app): só DML, sujeito a RLS. */
    DATABASE_URL: z.url().refine((u) => u.startsWith('postgres'), 'DATABASE_URL deve ser uma URL postgres'),
    /** Origem pública do frontend; usada na verificação de Origin (CSRF). */
    APP_ORIGIN: z.url().default('http://localhost:3100'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /**
     * Em quem a API confia para o `X-Forwarded-For` (`TrustProxy`). Padrão `false`. Em produção, só
     * o salto do web: `loopback` (web e API no mesmo host) ou o IP/CIDR do web; ver README.
     */
    TRUST_PROXY: TrustProxySchema,
    /** HMAC-SHA256 dos tokens de sessão, de dispositivo confiável e dos códigos de recuperação. */
    SESSION_PEPPER: base64Key32('SESSION_PEPPER'),
    /**
     * Chave AES-256-GCM dos segredos TOTP (versão 1 do chaveiro) e mestra das subchaves HKDF
     * (cursores; dados pessoais, ADR-0009).
     */
    DATA_ENCRYPTION_KEY: base64Key32('DATA_ENCRYPTION_KEY'),
    /**
     * (M02, ADR-0009) HMAC dos índices cegos dos identificadores pessoais (CPF, CNS, documento
     * estrangeiro). Fica fora do banco e dos backups; trocá-la exige recalcular os índices.
     */
    BLIND_INDEX_KEY: base64Key32('BLIND_INDEX_KEY'),
    /**
     * (ADR-0012, ADR-0046) Fornecedor da consulta de CPF no cadastro de paciente. `simulated`: dados fictícios, sem
     * rede (padrão fora de produção, recusado em produção); `disabled`: a rota responde indisponível (padrão em
     * produção); `assertiva`: a Assertiva Localize v3 (finalidade 1), só em produção e com `ASSERTIVA_CLIENT_ID` e
     * `ASSERTIVA_CLIENT_SECRET`.
     */
    CPF_LOOKUP_PROVIDER: z.enum(['disabled', 'simulated', 'assertiva']).optional(),
    /** (ADR-0046) Segredos: só no ambiente do servidor, colados pelo proprietário no Coolify (nunca no repositório). */
    ASSERTIVA_CLIENT_ID: z.string().trim().min(1).max(512).optional(),
    ASSERTIVA_CLIENT_SECRET: z.string().trim().min(1).max(512).optional(),
    /**
     * (ADR-0065) Assinatura eletrônica do termo do pacote. `disabled`: o envio fica indisponível e a impressão segue
     * (padrão em produção: não há provedor contratado); `simulated`: grava o envio sem convidar ninguém (padrão fora de
     * produção, recusado em produção).
     */
    SIGNATURE_PROVIDER: z.enum(['disabled', 'simulated']).optional(),
    /**
     * (ADR-0022) Consulta do cartão CNPJ na Receita. `simulated`: dados fictícios, sem chamada externa (padrão fora de
     * produção, recusado em produção); `brasilapi`: dados abertos da Receita pela BrasilAPI, gratuita (padrão em
     * produção, escolha do proprietário em 28/11/2026); `disabled`: a consulta responde indisponível.
     */
    CNPJ_LOOKUP_PROVIDER: z.enum(['disabled', 'simulated', 'brasilapi']).optional(),
    /**
     * (ADR-0039) Consulta do CEP no cadastro de endereço. `simulated`: endereços fictícios, sem chamada externa (padrão
     * fora de produção, recusado em produção); `brasilapi`: a BrasilAPI, gratuita e sem chave (padrão em produção,
     * escolha do proprietário em 04/12/2026); `disabled`: a consulta responde indisponível e o endereço é digitado.
     */
    CEP_LOOKUP_PROVIDER: z.enum(['disabled', 'simulated', 'brasilapi']).optional(),
    /**
     * (ADR-0049 etapa 2) Tributos aproximados pela API do IBPT, gratuita, com o token de cada CNPJ colado na tela.
     * `ibpt`: a API oficial (padrão em produção); `disabled`: sem chamada externa (padrão fora de produção; valem o CSV e
     * o preenchimento manual). Não há simulador: percentual fictício não entra em nota.
     */
    IBPT_PROVIDER: z.enum(['disabled', 'ibpt']).optional(),
    /**
     * (ADR-0037) Leitura de documentos por IA. `simulated`: só documentos sintéticos, sem chamada externa (padrão fora
     * de produção, recusado em produção); `anthropic`: Claude Opus 5.5, exige `ANTHROPIC_API_KEY`; `disabled`: só a
     * leitura grátis (padrão em produção até o proprietário entregar a chave).
     */
    DOCUMENT_READER: z.enum(['disabled', 'simulated', 'anthropic']).optional(),
    /** Segredo: só no ambiente do servidor, definido pelo dono da VPS (nunca no repositório). */
    ANTHROPIC_API_KEY: z.string().trim().min(20).optional(),
    /**
     * (ADR-0064) Reconhecimento de texto de fotos e páginas escaneadas no próprio servidor. `disabled` (padrão em todo
     * ambiente): só o texto dos PDFs; `tesseract`: exige o programa na imagem do servidor (`INSTALL_OCR=true` na montagem).
     */
    DOCUMENT_OCR: z.enum(['disabled', 'tesseract']).default('disabled'),
    /**
     * (ADR-0015) Emissor de NFS-e. `simulated`: autoriza com chave fictícia, sem valor fiscal (padrão fora de
     * produção, recusado em produção); `disabled`: a fila não é processada (padrão em produção até o emissor
     * nacional, decisão F3).
     */
    FISCAL_PROVIDER: z.enum(['disabled', 'simulated']).optional(),
    /**
     * (ADR-0020) Trava da produção do emissor nacional: só com `true` um CNPJ pode passar ao ambiente `production`
     * (nota com valor fiscal). Fica `false` até a homologação do proprietário na Produção Restrita.
     */
    NFSE_PRODUCTION_ENABLED: z
      .enum(['true', 'false'], { error: 'Use true ou false' })
      .default('false')
      .transform((v) => v === 'true'),
    /**
     * (ADR-0020) Algoritmo da assinatura XML-DSig da DPS e dos eventos. A documentação aberta não o fixa; o primeiro
     * envio à Produção Restrita confirma (E0714 = assinatura recusada).
     */
    NFSE_SIGNATURE_ALGORITHM: z.enum(['rsa-sha256', 'rsa-sha1']).default('rsa-sha256'),
    /**
     * (ADR-0020, C-21c) URL base da Sefin Nacional por ambiente. Só os CNPJs com o emissor nacional ligado na
     * configuração fiscal enviam; a produção ainda depende de `NFSE_PRODUCTION_ENABLED`.
     */
    NFSE_SEFIN_URL_HOMOLOGATION: z.url().default('https://sefin.producaorestrita.nfse.gov.br/SefinNacional'),
    NFSE_SEFIN_URL_PRODUCTION: z.url().default('https://sefin.nfse.gov.br/SefinNacional'),
    /** (ADR-0020 §5) URL base do ADN por ambiente, para o DANFSe pedido sob demanda. */
    NFSE_ADN_URL_HOMOLOGATION: z.url().default('https://adn.producaorestrita.nfse.gov.br'),
    NFSE_ADN_URL_PRODUCTION: z.url().default('https://adn.nfse.gov.br'),
    /**
     * (ADR-0020) Arquivo PEM com uma AC extra para conferir o servidor da Sefin, além das raízes do Node (a cadeia
     * ICP-Brasil, se o TLS da Sefin a usar; o servidor falso nos testes).
     */
    NFSE_SEFIN_CA_FILE: z.string().min(1).optional(),
    /**
     * (M09 C-27b, ADR-0013 e ADR-0066) Transmissor do registro das aplicações à RNDS. `simulated`: confirma com
     * identificador fictício, sem valor oficial (padrão fora de produção, recusado em produção); `disabled`: a fila guarda
     * os envios e não os processa (padrão em produção até o credenciamento); `fhir`: o transmissor oficial, que só envia
     * pelas unidades com a credencial cadastrada, testada e ligada em Envio ao DATASUS › Configuração.
     */
    RNDS_PROVIDER: z.enum(['disabled', 'simulated', 'fhir']).optional(),
    /** (ADR-0066) Ambiente da RNDS desta instalação: um só, para homologação e produção nunca dividirem a fila. */
    RNDS_ENVIRONMENT: z.enum(['homologation', 'production']).default('homologation'),
    /** (ADR-0066) Trava da produção: só com `true` o transmissor aceita o ambiente `production`. */
    RNDS_PRODUCTION_ENABLED: z
      .enum(['true', 'false'], { error: 'Use true ou false' })
      .default('false')
      .transform((v) => v === 'true'),
    /** (ADR-0066) Endereços próprios, só na máquina local (servidor falso dos testes). Vazio = os oficiais. */
    RNDS_AUTH_URL: z.url().optional(),
    RNDS_SERVICES_URL: z.url().optional(),
    /** (ADR-0066) Arquivo PEM com uma AC extra para conferir o servidor da RNDS, além das raízes do Node. */
    RNDS_CA_FILE: z.string().min(1).optional(),
    /** (ADR-0066) Falhas passageiras seguidas antes de o envio pedir ação (1 a 20). */
    RNDS_RETRY_LIMIT: z.coerce.number().int().min(1).max(20).default(8),
    /**
     * (ADR-0019) Canal das mensagens do serviço (WhatsApp). `simulated`: nada sai da máquina (padrão fora de
     * produção, recusado em produção); `disabled`: a fila não é processada e o webhook não existe (padrão em
     * produção até a contratação); `meta`: o WhatsApp oficial, só com a contratação aprovada pelo proprietário e
     * os quatro valores abaixo no ambiente do servidor (nunca no repositório).
     */
    WHATSAPP_PROVIDER: z.enum(['disabled', 'simulated', 'meta']).optional(),
    WHATSAPP_API_URL: z.url().default('https://graph.facebook.com/v23.0'),
    WHATSAPP_PHONE_NUMBER_ID: z.string().min(1).optional(),
    WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
    /** Segredo do aplicativo da Meta: confere a assinatura do webhook (`X-Hub-Signature-256`). */
    WHATSAPP_APP_SECRET: z.string().min(16).optional(),
    /** Token da verificação da inscrição do webhook. */
    WHATSAPP_VERIFY_TOKEN: z.string().min(16).optional(),
    /**
     * (M15d, ADR-0029) Que dados o ambiente tem. `demonstration` (padrão, inclusive na homologação com dados fictícios):
     * o login e a barra mostram "Ambiente de demonstração"; `real`: só com `NODE_ENV=production` e a decisão do
     * proprietário sobre os dados reais.
     */
    DATA_ENVIRONMENT: z
      .enum(['demonstration', 'real'], { error: 'Use demonstration ou real' })
      .default('demonstration'),
    /**
     * (ADR-0035) Envio de e-mail (por ora, só a redefinição de senha). `disabled` (padrão, inclusive em produção): sem
     * e-mail, o "Esqueci a senha" manda procurar o administrador; `simulated` (fora de produção): nada sai da máquina,
     * cada mensagem vira um arquivo JSON em `MAIL_OUTBOX_DIR` (ou fica só na memória, sem a pasta); `smtp`: SMTP
     * genérico (`nodemailer`) com os valores abaixo, definidos pelo proprietário no ambiente do servidor.
     */
    MAIL_PROVIDER: z
      .enum(['disabled', 'simulated', 'smtp'], { error: 'Use disabled, simulated ou smtp' })
      .default('disabled'),
    /** Pasta das mensagens simuladas (uma por arquivo, com o link: só fora de produção). */
    MAIL_OUTBOX_DIR: z.string().min(1).optional(),
    /** Remetente: `Nome <endereco@dominio>` ou só o endereço. */
    MAIL_FROM: z
      .string()
      .trim()
      .regex(MAIL_FROM_PATTERN, 'MAIL_FROM deve ser endereco@dominio ou Nome <endereco@dominio>')
      .optional(),
    SMTP_HOST: z.string().trim().min(1).max(253).optional(),
    /** 587 (STARTTLS, padrão) ou 465 (TLS direto, com `SMTP_SECURE=true`). */
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    /** `true`: TLS desde a conexão (porta 465). `false`: STARTTLS, obrigatório em produção. */
    SMTP_SECURE: booleanText('false'),
    SMTP_USER: z.string().min(1).optional(),
    /** Segredo: só no ambiente do servidor, definido pelo proprietário (nunca no repositório). */
    SMTP_PASSWORD: z.string().min(1).optional(),
  })
  .refine((env) => env.SESSION_PEPPER !== env.DATA_ENCRYPTION_KEY, {
    message: 'SESSION_PEPPER e DATA_ENCRYPTION_KEY devem ser chaves diferentes',
    path: ['DATA_ENCRYPTION_KEY'],
  })
  .refine((env) => env.BLIND_INDEX_KEY !== env.DATA_ENCRYPTION_KEY && env.BLIND_INDEX_KEY !== env.SESSION_PEPPER, {
    message: 'BLIND_INDEX_KEY deve ser diferente de SESSION_PEPPER e de DATA_ENCRYPTION_KEY',
    path: ['BLIND_INDEX_KEY'],
  })
  .refine((env) => env.DATA_ENVIRONMENT !== 'real' || env.NODE_ENV === 'production', {
    message: 'DATA_ENVIRONMENT=real só em produção (NODE_ENV=production)',
    path: ['DATA_ENVIRONMENT'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.CPF_LOOKUP_PROVIDER === 'simulated'), {
    message: 'A consulta de CPF simulada não vale em produção (use assertiva ou disabled)',
    path: ['CPF_LOOKUP_PROVIDER'],
  })
  .refine((env) => env.CPF_LOOKUP_PROVIDER !== 'assertiva' || env.NODE_ENV === 'production', {
    message: 'A consulta de CPF pela Assertiva só vale em produção (fora dela, use simulated: só dados fictícios)',
    path: ['CPF_LOOKUP_PROVIDER'],
  })
  .refine(
    (env) => env.CPF_LOOKUP_PROVIDER !== 'assertiva' || (!!env.ASSERTIVA_CLIENT_ID && !!env.ASSERTIVA_CLIENT_SECRET),
    {
      message: 'A consulta de CPF pela Assertiva exige ASSERTIVA_CLIENT_ID e ASSERTIVA_CLIENT_SECRET',
      path: ['CPF_LOOKUP_PROVIDER'],
    },
  )
  .refine((env) => !(env.NODE_ENV === 'production' && env.SIGNATURE_PROVIDER === 'simulated'), {
    message: 'A assinatura simulada não vale em produção (use disabled)',
    path: ['SIGNATURE_PROVIDER'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.CNPJ_LOOKUP_PROVIDER === 'simulated'), {
    message: 'A consulta de CNPJ simulada não vale em produção (use brasilapi ou disabled)',
    path: ['CNPJ_LOOKUP_PROVIDER'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.CEP_LOOKUP_PROVIDER === 'simulated'), {
    message: 'A consulta de CEP simulada não vale em produção (use brasilapi ou disabled)',
    path: ['CEP_LOOKUP_PROVIDER'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.DOCUMENT_READER === 'simulated'), {
    message: 'A leitura de documentos simulada não vale em produção (use anthropic ou disabled)',
    path: ['DOCUMENT_READER'],
  })
  .refine((env) => env.DOCUMENT_READER !== 'anthropic' || !!env.ANTHROPIC_API_KEY, {
    message: 'A leitura de documentos pela Anthropic exige ANTHROPIC_API_KEY',
    path: ['DOCUMENT_READER'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.FISCAL_PROVIDER === 'simulated'), {
    message: 'O emissor de notas simulado não vale em produção (use disabled até o emissor nacional)',
    path: ['FISCAL_PROVIDER'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.RNDS_PROVIDER === 'simulated'), {
    message: 'O envio à RNDS simulado não vale em produção (use disabled até o credenciamento)',
    path: ['RNDS_PROVIDER'],
  })
  .refine(
    (env) => env.RNDS_PROVIDER !== 'fhir' || env.RNDS_ENVIRONMENT !== 'production' || env.RNDS_PRODUCTION_ENABLED,
    { message: 'A produção da RNDS exige RNDS_PRODUCTION_ENABLED=true', path: ['RNDS_ENVIRONMENT'] },
  )
  .refine(
    // A homologação grava no ambiente de testes do Ministério: nunca com o banco de pacientes reais.
    (env) =>
      env.RNDS_PROVIDER !== 'fhir' ||
      env.RNDS_ENVIRONMENT !== 'homologation' ||
      env.NODE_ENV !== 'production' ||
      /homolog/i.test(new URL(env.DATABASE_URL).pathname),
    {
      message: 'A homologação da RNDS exige um banco próprio, com "homolog" no nome',
      path: ['RNDS_ENVIRONMENT'],
    },
  )
  .refine((env) => !env.RNDS_AUTH_URL === !env.RNDS_SERVICES_URL, {
    message: 'RNDS_AUTH_URL e RNDS_SERVICES_URL vão juntas (as duas ou nenhuma)',
    path: ['RNDS_AUTH_URL'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.WHATSAPP_PROVIDER === 'simulated'), {
    message: 'O WhatsApp simulado não vale em produção (use disabled até a contratação)',
    path: ['WHATSAPP_PROVIDER'],
  })
  .refine(
    (env) =>
      env.WHATSAPP_PROVIDER !== 'meta' ||
      (!!env.WHATSAPP_PHONE_NUMBER_ID &&
        !!env.WHATSAPP_ACCESS_TOKEN &&
        !!env.WHATSAPP_APP_SECRET &&
        !!env.WHATSAPP_VERIFY_TOKEN),
    {
      message:
        'O WhatsApp oficial exige WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN, WHATSAPP_APP_SECRET e WHATSAPP_VERIFY_TOKEN',
      path: ['WHATSAPP_PROVIDER'],
    },
  )
  .refine((env) => !(env.NODE_ENV === 'production' && env.MAIL_PROVIDER === 'simulated'), {
    message: 'O e-mail simulado não vale em produção (use disabled até definir o SMTP)',
    path: ['MAIL_PROVIDER'],
  })
  .refine((env) => env.MAIL_PROVIDER !== 'smtp' || (!!env.SMTP_HOST && !!env.MAIL_FROM), {
    message: 'O envio por SMTP exige SMTP_HOST e MAIL_FROM',
    path: ['MAIL_PROVIDER'],
  })
  .refine((env) => !env.SMTP_USER === !env.SMTP_PASSWORD, {
    message: 'SMTP_USER e SMTP_PASSWORD vão juntos (os dois ou nenhum)',
    path: ['SMTP_USER'],
  })
  .superRefine(checkEnvironment)
  .transform(
    ({
      NODE_ENV,
      CPF_LOOKUP_PROVIDER,
      CNPJ_LOOKUP_PROVIDER,
      CEP_LOOKUP_PROVIDER,
      IBPT_PROVIDER,
      DOCUMENT_READER,
      FISCAL_PROVIDER,
      RNDS_PROVIDER,
      WHATSAPP_PROVIDER,
      SIGNATURE_PROVIDER,
      ...env
    }) => ({
      ...env,
      NODE_ENV: NODE_ENV ?? ('development' as const),
      CPF_LOOKUP_PROVIDER:
        CPF_LOOKUP_PROVIDER ?? (NODE_ENV === 'production' ? ('disabled' as const) : ('simulated' as const)),
      CNPJ_LOOKUP_PROVIDER:
        CNPJ_LOOKUP_PROVIDER ?? (NODE_ENV === 'production' ? ('brasilapi' as const) : ('simulated' as const)),
      CEP_LOOKUP_PROVIDER:
        CEP_LOOKUP_PROVIDER ?? (NODE_ENV === 'production' ? ('brasilapi' as const) : ('simulated' as const)),
      IBPT_PROVIDER: IBPT_PROVIDER ?? (NODE_ENV === 'production' ? ('ibpt' as const) : ('disabled' as const)),
      DOCUMENT_READER: DOCUMENT_READER ?? (NODE_ENV === 'production' ? ('disabled' as const) : ('simulated' as const)),
      FISCAL_PROVIDER: FISCAL_PROVIDER ?? (NODE_ENV === 'production' ? ('disabled' as const) : ('simulated' as const)),
      RNDS_PROVIDER: RNDS_PROVIDER ?? (NODE_ENV === 'production' ? ('disabled' as const) : ('simulated' as const)),
      SIGNATURE_PROVIDER:
        SIGNATURE_PROVIDER ?? (NODE_ENV === 'production' ? ('disabled' as const) : ('simulated' as const)),
      WHATSAPP_PROVIDER:
        WHATSAPP_PROVIDER ?? (NODE_ENV === 'production' ? ('disabled' as const) : ('simulated' as const)),
    }),
  );

export type Env = z.output<typeof EnvSchema>;

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    // Não imprime valores, apenas os nomes das variáveis inválidas.
    const fields = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Configuração de ambiente inválida — ${fields}`);
  }
  return parsed.data;
}

export function getEnv(): Env {
  cached ??= loadEnv();
  return cached;
}

/** Somente para testes. */
export function resetEnvCache(): void {
  cached = undefined;
}
