import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { connection } from "next/server";
import "./globals.css";

// Fonte provisória (embutida no build pelo next/font, sem CDN em execução).
const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin"],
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
    <html lang="pt-BR" className={`${inter.variable} h-full antialiased`} suppressHydrationWarning>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
