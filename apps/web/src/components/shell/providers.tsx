"use client";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
export function Providers({ children, nonce }: { children: React.ReactNode; nonce?: string }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem nonce={nonce}>
      <TooltipProvider delayDuration={200}>
        {children}
        <Toaster closeButton position="bottom-right" aria-label="Notificações do sistema" />
      </TooltipProvider>
    </ThemeProvider>
  );
}
