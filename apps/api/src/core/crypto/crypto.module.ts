import { Global, Module } from '@nestjs/common';
import { FiscalCertificateCipher } from './fiscal-certificate.js';
import { FiscalDocumentCipher } from './fiscal-document.js';
import { FiscalIbptTokenCipher } from './fiscal-ibpt.js';
import { PackageTermCipher } from './package-term.js';
import { PaymentKeyCipher } from './payment-key.js';
import { BlindIndex, PiiCipher } from './pii.js';
import { SecretBox } from './secret-box.js';

/**
 * Cifragem de segredos (TOTP), de identificadores pessoais, da chave PIX de devolução (ADR-0009) e do certificado A1
 * e o XML das notas (ADR-0020), do token do IBPT (ADR-0049) e do termo do pacote (ADR-0065), com o índice cego.
 */
@Global()
@Module({
  providers: [
    SecretBox,
    PiiCipher,
    BlindIndex,
    PaymentKeyCipher,
    FiscalCertificateCipher,
    FiscalDocumentCipher,
    FiscalIbptTokenCipher,
    PackageTermCipher,
  ],
  exports: [
    SecretBox,
    PiiCipher,
    BlindIndex,
    PaymentKeyCipher,
    FiscalCertificateCipher,
    FiscalDocumentCipher,
    FiscalIbptTokenCipher,
    PackageTermCipher,
  ],
})
export class CryptoModule {}
