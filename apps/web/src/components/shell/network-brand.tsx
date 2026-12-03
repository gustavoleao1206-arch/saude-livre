import type { Brand } from "@sl/contracts";

/** As URLs da API são relativas à própria origem; recusa URLs externas e de protocolo relativo. */
export function brandImageSource(url: string | null) {
  if (!url?.startsWith("/")) return undefined;
  try {
    const parsed = new URL(url, "https://brand.invalid");
    return parsed.origin === "https://brand.invalid" ? parsed.pathname + parsed.search : undefined;
  } catch {
    return undefined;
  }
}
export function NetworkBrand({ brand }: { brand: Brand }) {
  const src = brandImageSource(brand.logoUrl);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- Imagem da API, da mesma origem. */}
      {src && <img src={src} alt="" className="h-12 w-auto max-w-40 object-contain" />}
      <span className="min-w-0 max-w-full break-words font-semibold">{brand.name}</span>
    </div>
  );
}
