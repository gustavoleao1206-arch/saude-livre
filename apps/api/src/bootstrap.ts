import { VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import {
  CATALOG_IMAGE_MAX_BYTES,
  CATALOG_IMAGE_TYPES,
  CONTRACT_DOCUMENT_MAX_BYTES,
  CONTRACT_DOCUMENT_TYPE,
  DATA_IMPORT_FILE_TYPES,
  DATA_IMPORT_MAX_BYTES,
  BANK_STATEMENT_FILE_TYPE,
  BANK_STATEMENT_MAX_BYTES,
  BOLETO_DRAFT_FILE_MAX_BYTES,
  BOLETO_DRAFT_FILE_TYPES,
  DOCUMENT_READING_FILE_TYPES,
  DOCUMENT_READING_MAX_BYTES,
  FINANCE_TITLE_FILE_MAX_BYTES,
  FINANCE_TITLE_FILE_TYPES,
  FISCAL_IBPT_FILE_MAX_BYTES,
  FISCAL_IBPT_FILE_TYPE,
  NFE_DOCUMENT_FILE_TYPE,
  NFE_DOCUMENT_MAX_BYTES,
  STOCK_ATTACHMENT_MAX_BYTES,
  STOCK_ATTACHMENT_TYPES,
  STOCK_RECEIPT_DRAFT_MAX_BYTES,
} from '@sl/contracts';
import { Logger } from 'nestjs-pino';
import type { Env } from './core/config/env.js';
import { ContractValidationPipe } from './core/errors/validation.js';
import { APP_VERSION } from './version.js';

/** Configuração HTTP compartilhada por main.ts, testes e exportação do OpenAPI. */
export function configureApp(app: NestExpressApplication, env: Env): NestExpressApplication {
  app.useLogger(app.get(Logger));
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(
    helmet({
      // A API só serve JSON: nada de recursos ativos.
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
      },
      frameguard: { action: 'deny' },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  // Respostas da API carregam dados da sessão (e, no cadastro do MFA, o segredo): nada de cache.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Cookies de sessão e de dispositivo confiável (sem assinatura: o token é aleatório e o banco
  // guarda só o HMAC).
  app.use(cookieParser());
  // (ADR-0019) O webhook do WhatsApp confere a assinatura sobre o corpo CRU: só esta rota lê o corpo como bytes (o
  // JSON dela é lido depois da assinatura). Registrado antes do leitor de JSON do Nest, que então não relê o corpo.
  app.use('/api/v1/webhooks/whatsapp', express.raw({ type: () => true, limit: '512kb' }));
  // (M15d, ADR-0029) O logotipo da rede chega como a própria imagem: leitor cru só nesta rota e só para os tipos aceitos
  // (o serviço confere os bytes e o limite de 200 KB; acima de 256 KB, o leitor recusa com 413).
  app.use(
    '/api/v1/settings/brand/logo',
    express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '256kb' }),
  );
  // (ADR-0060) A foto da apresentação chega como a própria imagem, só nesta rota e só nos tipos aceitos: até 500 KB
  // (acima, 413). O serviço confere os bytes.
  app.use(
    '/api/v1/catalog/products/:id/image',
    express.raw({ type: [...CATALOG_IMAGE_TYPES], limit: CATALOG_IMAGE_MAX_BYTES }),
  );
  // (ADR-0033) A planilha chega como o próprio arquivo, só nas duas rotas de envio e só nos dois tipos aceitos: até
  // 5 MB (acima, o leitor recusa com 413). O corpo nunca vai para o log (o pino só registra método, caminho e status).
  app.use(
    ['/api/v1/imports/patients', '/api/v1/imports/suppliers'],
    express.raw({ type: [...DATA_IMPORT_FILE_TYPES], limit: DATA_IMPORT_MAX_BYTES }),
  );
  // (ADR-0037) A conta a pagar e a nota do recebimento de estoque chegam como o próprio PDF ou foto, só nas rotas da
  // leitura e só nos tipos aceitos: até 5 MB (acima, 413). Ficam só na memória da requisição; o corpo nunca vai para o
  // log.
  app.use(
    ['/api/v1/finance/titles/read-document', '/api/v1/stock/receipts/read-document'],
    express.raw({ type: [...DOCUMENT_READING_FILE_TYPES], limit: DOCUMENT_READING_MAX_BYTES }),
  );
  // (ADR-0045 etapa 4) Os arquivos do estoque (laudo, manifesto, certificado) chegam como o próprio arquivo, só nesta rota
  // e só nos tipos aceitos: até 5 MB (acima, 413). O serviço confere a assinatura do conteúdo; o corpo nunca vai para o
  // log.
  app.use(
    '/api/v1/stock/attachments',
    express.raw({ type: [...STOCK_ATTACHMENT_TYPES], limit: STOCK_ATTACHMENT_MAX_BYTES }),
  );
  // (ADR-0049 etapa 2) A tabela CSV do IBPT chega como o próprio arquivo, só nesta rota e só nesse tipo: até 5 MB
  // (acima, 413). Só a linha do serviço do CNPJ é guardada.
  app.use(
    '/api/v1/fiscal/settings/:legalEntityId/ibpt/import',
    express.raw({ type: FISCAL_IBPT_FILE_TYPE, limit: FISCAL_IBPT_FILE_MAX_BYTES }),
  );
  // (ADR-0054) O XML da NF-e de entrada chega como o próprio arquivo, só nesta rota e só nesse tipo: até 2 MB (acima,
  // 413). O serviço lê sem DTD e guarda cifrado; o corpo nunca vai para o log.
  app.use('/api/v1/fiscal/nfe-documents', express.raw({ type: NFE_DOCUMENT_FILE_TYPE, limit: NFE_DOCUMENT_MAX_BYTES }));
  // (ADR-0061) A conferência de uma nota grande passa dos 100 KB do leitor padrão: até 512 KB, só nesta rota (acima, 413).
  // O leitor vai dentro de outra função porque o Nest deixa de registrar o dele quando já encontra um `jsonParser`.
  const receiptDraftBody = express.json({ limit: STOCK_RECEIPT_DRAFT_MAX_BYTES });
  app.use('/api/v1/stock/receipt-drafts', (req: Request, res: Response, next: NextFunction) => {
    receiptDraftBody(req, res, next);
  });
  // (ADR-0059) O extrato OFX do banco, só nesta rota e só nesse tipo: até 2 MB (acima, 413). O arquivo não é guardado.
  app.use(
    '/api/v1/finance/bank-reconciliation/statements',
    express.raw({ type: BANK_STATEMENT_FILE_TYPE, limit: BANK_STATEMENT_MAX_BYTES }),
  );
  // (ADR-0064) O arquivo original da conta a pagar, só nesta rota e só nestes tipos: até 5 MB (acima, 413).
  app.use(
    '/api/v1/finance/titles/:id/attachments',
    express.raw({ type: [...FINANCE_TITLE_FILE_TYPES], limit: FINANCE_TITLE_FILE_MAX_BYTES }),
  );
  // (ADR-0071) O arquivo da conferência de boletos, só nesta rota e só nestes tipos: até 5 MB (acima, 413). O rascunho com
  // muitos boletos passa dos 100 KB do leitor padrão: até 512 KB, só na conferência.
  app.use(
    '/api/v1/finance/boleto-drafts/:id/files',
    express.raw({ type: [...BOLETO_DRAFT_FILE_TYPES], limit: BOLETO_DRAFT_FILE_MAX_BYTES }),
  );
  const boletoDraftBody = express.json({ limit: '512kb' });
  app.use('/api/v1/finance/boleto-drafts', (req: Request, res: Response, next: NextFunction) => {
    boletoDraftBody(req, res, next);
  });
  // (ADR-0067) O PDF do contrato ou do anexo, só nesta rota e só nesse tipo: até 15 MB (acima, 413). O corpo nunca vai
  // para o log. A revisão de uma tabela grande passa dos 100 KB do leitor padrão: até 1 MB, só na importação.
  app.use(
    '/api/v1/company-contract-imports/files',
    express.raw({ type: CONTRACT_DOCUMENT_TYPE, limit: CONTRACT_DOCUMENT_MAX_BYTES }),
  );
  const contractImportBody = express.json({ limit: '1mb' });
  app.use('/api/v1/company-contract-imports', (req: Request, res: Response, next: NextFunction) => {
    contractImportBody(req, res, next);
  });
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  // Esquemas dos contratos (@Body/@Query/@Param({ schema })) → `validation_failed` (Problem).
  app.useGlobalPipes(new ContractValidationPipe());
  app.enableShutdownHooks();
  // CORS desabilitado de propósito: o frontend acessa a API pela mesma origem (proxy do Next).
  return app;
}

export function buildOpenApiDocument(app: NestExpressApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('SAÚDE LIVRE CRM — API')
    .setDescription('Contrato oficial da API. Gerado a partir do código; não edite manualmente.')
    .setVersion(APP_VERSION)
    .build();
  return withProblemMediaType(SwaggerModule.createDocument(app, config));
}

const PROBLEM_REF = '#/components/schemas/Problem';

/**
 * Respostas de erro (`Problem`) saem como `application/problem+json` (RFC 9457). O documento
 * publica os dois tipos: o real e `application/json`, que o cliente tipado do web
 * (openapi-fetch) usa para tipar o `error`.
 */
function withProblemMediaType(document: OpenAPIObject): OpenAPIObject {
  for (const pathItem of Object.values(document.paths)) {
    for (const operation of Object.values(pathItem as Record<string, unknown>)) {
      const responses = (operation as { responses?: Record<string, { content?: Record<string, unknown> }> })?.responses;
      for (const response of Object.values(responses ?? {})) {
        const json = response.content?.['application/json'] as { schema?: { $ref?: string } } | undefined;
        if (json?.schema?.$ref === PROBLEM_REF) {
          response.content = { 'application/problem+json': json, 'application/json': json };
        }
      }
    }
  }
  return document;
}

/** Expõe o documento OpenAPI (JSON) apenas fora de produção (e nunca com o web em HTTPS). */
export function mountOpenApi(app: NestExpressApplication, env: Env): void {
  if (env.NODE_ENV === 'production' || env.APP_ORIGIN.startsWith('https:')) return;
  const document = buildOpenApiDocument(app);
  SwaggerModule.setup('api/docs', app, document, { ui: false, jsonDocumentUrl: 'api/openapi.json' });
}
