import { StandardSchemaValidationPipe, VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import type { Env } from './core/config/env.js';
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
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(new StandardSchemaValidationPipe());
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
  return SwaggerModule.createDocument(app, config);
}

/** Expõe o documento OpenAPI (JSON) apenas fora de produção. */
export function mountOpenApi(app: NestExpressApplication, env: Env): void {
  if (env.NODE_ENV === 'production') return;
  const document = buildOpenApiDocument(app);
  SwaggerModule.setup('api/docs', app, document, { ui: false, jsonDocumentUrl: 'api/openapi.json' });
}
