import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * A marca do ENDEREÇO para a tela de login (M15d, ADR-0029), antes de haver sessão ou rede: as funções SECURITY
 * DEFINER `public_brand_by_host` e `public_brand_logo_by_host` devolvem só o nome de exibição e o logotipo, nunca o id
 * da rede. Fica no núcleo, como o `AuthLookupService` (ADR-0008): é o único outro caminho sem `app.tenant_id`.
 */
@Injectable()
export class PublicBrandLookup {
  constructor(private readonly prisma: PrismaService) {}

  async brandByHost(host: string): Promise<{ name: string; logoSha256: string | null } | null> {
    const [row] = await this.prisma.$queryRaw<{ name: string; logo_sha256: string | null }[]>`
      SELECT name, logo_sha256 FROM public_brand_by_host(${host})`;
    return row ? { name: row.name, logoSha256: row.logo_sha256 } : null;
  }

  async logoByHost(host: string): Promise<{ contentType: string; data: Uint8Array; sha256: string } | null> {
    const [row] = await this.prisma.$queryRaw<{ content_type: string; data: Uint8Array; sha256: string }[]>`
      SELECT content_type, data, sha256 FROM public_brand_logo_by_host(${host})`;
    return row ? { contentType: row.content_type, data: row.data, sha256: row.sha256 } : null;
  }
}
