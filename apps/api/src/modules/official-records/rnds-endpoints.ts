/**
 * Endereços oficiais da RNDS (ADR-0066; fontes em `docs/envio-datasus/FONTES.md`): autenticação única por ambiente, e os
 * serviços de saúde (EHR) únicos na homologação e um por UF na produção. O endereço de homologação é o do aviso de
 * 09/07/2024, que substituiu o domínio antigo.
 */
export type RndsEnvironment = 'homologation' | 'production';

const UFS = 'AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO'.split(' ');

export interface RndsEndpoints {
  /** Serviço do token (GET com o certificado). */
  readonly tokenUrl: string;
  /** Base dos serviços, sem barra no fim: `…/api`. */
  readonly servicesUrl: string;
}

const isLocal = (url: URL): boolean => ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);

/** Só https em `*.saude.gov.br`; http só em endereço local (os testes usam um servidor falso). */
export function assertRndsUrl(raw: string): URL {
  const url = new URL(raw);
  const local = isLocal(url);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    throw new Error('O envio à RNDS só usa https (http só em endereço local, nos testes)');
  if (url.username || url.password || url.hash || (!local && !url.hostname.endsWith('.saude.gov.br')))
    throw new Error('Endereço RNDS inválido');
  return url;
}

/** Os endereços do ambiente e da UF. `override` só aceita endereço local. */
export function rndsEndpoints(
  environment: RndsEnvironment,
  uf: string,
  override: { tokenUrl?: string | undefined; servicesUrl?: string | undefined } = {},
): RndsEndpoints {
  if (override.tokenUrl || override.servicesUrl) {
    if (!override.tokenUrl || !override.servicesUrl) throw new Error('Informe os dois endereços locais da RNDS');
    for (const raw of [override.tokenUrl, override.servicesUrl])
      if (!isLocal(assertRndsUrl(raw))) throw new Error('Endereço próprio da RNDS só vale na máquina local');
    return { tokenUrl: override.tokenUrl, servicesUrl: override.servicesUrl.replace(/\/+$/, '') };
  }
  if (environment === 'homologation')
    return {
      tokenUrl: 'https://ehr-auth-hmg.saude.gov.br/api/token',
      servicesUrl: 'https://ehr-services-hmg.saude.gov.br/api',
    };
  if (!UFS.includes(uf)) throw new Error('UF sem endereço da RNDS');
  return {
    tokenUrl: 'https://ehr-auth.saude.gov.br/api/token',
    servicesUrl: `https://${uf.toLowerCase()}-ehr-services.saude.gov.br/api`,
  };
}
