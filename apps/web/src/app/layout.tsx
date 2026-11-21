import type { Metadata } from "next";
import { Cabin } from "next/font/google";
import { connection } from "next/server";
import "./globals.css";
import { Providers } from "@/components/shell/providers";
import { getCspNonce } from "@/lib/security/nonce";

// Fonte institucional embutida no build pelo next/font, sem CDN em execução.
const cabin = Cabin({
  variable: "--font-cabin",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "SAÚDE LIVRE CRM",
    template: "%s · SAÚDE LIVRE CRM",
  },
  description: "Gestão integrada das clínicas Saúde Livre",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Toda página precisa ser renderizada por requisição para receber o nonce da CSP
  // (páginas estáticas teriam scripts bloqueados em produção). Não remova.
  await connection();
  return (
    <html lang="pt-BR" className={`${cabin.variable} h-full antialiased`} suppressHydrationWarning>
      <body className="min-h-full flex flex-col">
        <Providers nonce={await getCspNonce()}>{children}</Providers>
      </body>
    </html>
  );
}
