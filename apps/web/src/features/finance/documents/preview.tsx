"use client";
import { ExternalLinkIcon, FileTextIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

/** Um endereço temporário do arquivo, só nesta tela; sai da memória ao trocar ou fechar. */
export function useObjectUrl(file: Blob | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file || typeof URL.createObjectURL !== "function") return;
    const next = URL.createObjectURL(file);
    // O endereço só existe no navegador e precisa ser liberado: nasce e morre com o efeito.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
      setUrl(undefined);
    };
  }, [file]);
  return url;
}

/**
 * O documento ao lado dos campos. PDF no leitor do navegador; foto com aproximação. Só tipos que a API conferiu ou que a
 * tela acabou de receber: um arquivo de outro tipo mostra só o nome.
 */
export function DocumentPreview({ file, name, page }: { file: Blob; name: string; page?: number | null }) {
  const url = useObjectUrl(file);
  const [zoom, setZoom] = useState(false);
  const pdf = file.type === "application/pdf" || (!file.type && /\.pdf$/i.test(name));
  const image = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
  return (
    <figure className="flex min-w-0 flex-col gap-3">
      <figcaption className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium" title={name}>
          {name}
        </span>
        {image && (
          <Button type="button" variant="outline" size="sm" aria-pressed={zoom} onClick={() => setZoom((z) => !z)}>
            {zoom ? <ZoomOutIcon aria-hidden="true" /> : <ZoomInIcon aria-hidden="true" />}
            {zoom ? "Ajustar" : "Aproximar"}
          </Button>
        )}
        {(pdf || image) && url && (
          <Button asChild variant="outline" size="sm">
            <a href={url} target="_blank" rel="noreferrer">
              <ExternalLinkIcon aria-hidden="true" />
              Abrir em outra aba
            </a>
          </Button>
        )}
      </figcaption>
      {pdf ? (
        url && (
          <iframe
            // O leitor do navegador só vai à página pedida quando abre: outra página, outro quadro.
            key={page ?? 1}
            title={`Arquivo ${name}${page ? `, página ${String(page)}` : ""}`}
            src={`${url}#${page ? `page=${String(page)}&` : ""}toolbar=0&navpanes=0&view=FitH`}
            className="h-[60dvh] w-full rounded-lg border bg-muted"
          />
        )
      ) : image ? (
        <div
          role="region"
          aria-label="Imagem do documento"
          tabIndex={0}
          className="max-h-[60dvh] overflow-auto rounded-lg border bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- arquivo local da pessoa, em memória: nada a otimizar. */}
          {url && <img src={url} alt={`Arquivo ${name}`} className={zoom ? "max-w-none" : "mx-auto w-full"} />}
        </div>
      ) : (
        <p className="rounded-lg border bg-muted p-4 text-sm text-muted-foreground">
          Este tipo de arquivo não tem visualização aqui. Os dados lidos estão ao lado.
        </p>
      )}
    </figure>
  );
}
