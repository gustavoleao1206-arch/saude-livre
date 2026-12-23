"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, ZoomIn, ZoomOut } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { PageBox } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useObjectUrl } from "@/features/finance/documents/preview";
import { SupplyError, useLoad } from "@/features/sales/shared";
import { cn } from "cn";
import { openPdf } from "./pdf";

/** Aonde ir no documento, e o que destacar lá. Um objeto novo repete a ida, mesmo para o mesmo trecho. */
export interface PdfTarget {
  page: number;
  boxes: readonly PageBox[];
}
const ZOOMS = [0.75, 1, 1.25, 1.5, 2, 2.5];
const GAP = 12;

/** O PDF em páginas corridas, com o trecho escolhido em destaque. */
export function PdfViewer({
  load,
  name,
  target,
  className,
}: {
  /** Busca o arquivo; muda quando o documento muda. */
  load: () => Promise<Blob>;
  name: string;
  target?: PdfTarget | null;
  className?: string;
}) {
  const file = useLoad(load);
  const [pdf, setPdf] = useState<{ blob: Blob; doc?: PDFDocumentProxy; sizes: number[]; failed?: boolean }>();
  const blob = file.data;
  useEffect(() => {
    if (!blob) return;
    let live = true;
    let close: (() => void) | undefined;
    void openPdf(blob)
      .then(async (opened) => {
        if (!live) return opened.close();
        close = opened.close;
        const sizes: number[] = [];
        for (let n = 1; n <= opened.doc.numPages; n++) {
          const view = (await opened.doc.getPage(n)).getViewport({ scale: 1 });
          sizes.push(view.height / view.width);
        }
        if (live) setPdf({ blob, doc: opened.doc, sizes });
      })
      .catch(() => {
        if (live) setPdf({ blob, sizes: [], failed: true });
      });
    return () => {
      live = false;
      close?.();
    };
  }, [blob]);
  const current = pdf?.blob === blob ? pdf : undefined;
  return (
    <div className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-muted", className)}>
      {file.error ? (
        <div className="p-4">
          <SupplyError error={file.error} reload={file.reload} />
        </div>
      ) : current?.failed ? (
        <div className="space-y-3 p-4 text-sm">
          <p role="alert">Não foi possível mostrar este PDF aqui. Baixe o arquivo para conferir.</p>
          <DownloadLink file={blob} name={name} label="Baixar o PDF" />
        </div>
      ) : current?.doc && blob ? (
        <Pages
          key={current.sizes.length}
          doc={current.doc}
          sizes={current.sizes}
          name={name}
          blob={blob}
          target={target}
        />
      ) : (
        <div role="status" className="flex-1 space-y-3 p-4">
          <span className="sr-only">Abrindo o documento…</span>
          <div className="mx-auto aspect-[1/1.4] w-full animate-pulse rounded bg-card motion-reduce:animate-none" />
        </div>
      )}
    </div>
  );
}

function DownloadLink({ file, name, label }: { file?: Blob; name: string; label?: string }) {
  const url = useObjectUrl(file);
  if (!url) return null;
  return (
    <Button
      asChild
      variant={label ? "outline" : "ghost"}
      size={label ? undefined : "icon"}
      className={label ? "" : "size-9"}
    >
      <a href={url} download={name} aria-label={label ? undefined : `Baixar ${name}`}>
        <Download aria-hidden="true" />
        {label}
      </a>
    </Button>
  );
}

function Pages({
  doc,
  sizes,
  name,
  blob,
  target,
}: {
  doc: PDFDocumentProxy;
  /** A altura de cada página em relação à largura. */
  sizes: readonly number[];
  name: string;
  blob: Blob;
  target?: PdfTarget | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(1);
  const pageWidth = Math.floor(width * zoom);
  const topOf = useCallback(
    (n: number) => sizes.slice(0, n - 1).reduce((sum, ratio) => sum + Math.round(pageWidth * ratio) + GAP, GAP),
    [sizes, pageWidth],
  );
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(el.clientWidth - GAP * 2, 0));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const go = useCallback(
    (n: number, y = 0) => {
      const el = box.current;
      if (!el) return;
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const top = topOf(n) + (sizes[n - 1] ?? 1) * pageWidth * y - (y > 0 ? el.clientHeight / 3 : 0);
      el.scrollTo({ top: Math.max(top, 0), behavior: calm ? "auto" : "smooth" });
    },
    [topOf, sizes, pageWidth],
  );
  // O destaque pedido antes de o documento abrir, ou com a área ainda escondida, espera a largura existir.
  const shown = useRef<PdfTarget | null>(null);
  useEffect(() => {
    if (!target || !pageWidth || shown.current === target) return;
    shown.current = target;
    const first = [...target.boxes].sort((a, b) => a.y - b.y)[0];
    go(target.page, first?.y ?? 0);
  }, [target, pageWidth, go]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    const middle = el.scrollTop + el.clientHeight / 3;
    let n = 1;
    while (n < sizes.length && topOf(n + 1) <= middle) n++;
    setPage(n);
  };
  const at = ZOOMS.indexOf(zoom);
  return (
    <>
      <div className="flex min-w-0 items-center gap-1 border-b bg-card px-2 py-1 text-sm">
        <Button
          variant="ghost"
          size="icon"
          className="size-9"
          aria-label="Página anterior"
          disabled={page <= 1}
          onClick={() => go(page - 1)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <span className="whitespace-nowrap tabular-nums" aria-live="polite">
          {page} de {sizes.length}
          <span className="sr-only"> páginas</span>
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="size-9"
          aria-label="Próxima página"
          disabled={page >= sizes.length}
          onClick={() => go(page + 1)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
        <span className="min-w-0 flex-1 truncate px-2 text-center text-xs text-muted-foreground" title={name}>
          {name}
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="size-9"
          aria-label="Diminuir"
          disabled={at <= 0}
          onClick={() => setZoom(ZOOMS[at - 1]!)}
        >
          <ZoomOut aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-9"
          aria-label="Aumentar"
          disabled={at >= ZOOMS.length - 1}
          onClick={() => setZoom(ZOOMS[at + 1]!)}
        >
          <ZoomIn aria-hidden="true" />
        </Button>
        <DownloadLink file={blob} name={name} />
      </div>
      <div
        ref={box}
        role="region"
        aria-label={`Páginas de ${name}`}
        tabIndex={0}
        onScroll={onScroll}
        className="relative min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <div className="mx-auto flex flex-col" style={{ width: pageWidth || undefined, gap: GAP, paddingBlock: GAP }}>
          {pageWidth > 0 &&
            sizes.map((ratio, i) => (
              <Page
                key={i}
                doc={doc}
                number={i + 1}
                width={pageWidth}
                height={Math.round(pageWidth * ratio)}
                name={name}
                root={box}
                boxes={target?.page === i + 1 ? target.boxes : []}
              />
            ))}
        </div>
      </div>
    </>
  );
}

/** Cada página só ocupa memória perto da área à vista. */
function Page({
  doc,
  number,
  width,
  height,
  name,
  root,
  boxes,
}: {
  doc: PDFDocumentProxy;
  number: number;
  width: number;
  height: number;
  name: string;
  root: React.RefObject<HTMLDivElement | null>;
  boxes: readonly PageBox[];
}) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(number <= 2);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!holder.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setNear(!!entry?.isIntersecting), {
      root: root.current,
      rootMargin: "100% 0px",
    });
    observer.observe(holder.current);
    return () => observer.disconnect();
  }, [root]);
  useEffect(() => {
    const el = canvas.current;
    if (!near || !el) return;
    let task: RenderTask | undefined;
    let live = true;
    void doc
      .getPage(number)
      .then(async (page) => {
        if (!live) return;
        setFailed(false);
        const scale = (width / page.getViewport({ scale: 1 }).width) * Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale });
        el.width = Math.floor(viewport.width);
        el.height = Math.floor(viewport.height);
        task = page.render({ canvas: el, viewport });
        // Desenhada ou cancelada, a página solta as imagens dela: contrato escaneado ocupa muita memória.
        await task.promise.finally(() => page.cleanup());
      })
      // A página que saiu da vista cancela o desenho: não é uma falha.
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      task?.cancel();
      el.width = 0;
      el.height = 0;
    };
  }, [doc, number, near, width]);
  return (
    <div ref={holder} className="relative shrink-0 bg-white shadow-sm" style={{ width, height }}>
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Página ${number} de ${name}`}
        className="block size-full"
        style={{ width, height }}
      />
      {failed && (
        <p role="alert" className="absolute inset-x-4 top-4 rounded-lg bg-warning-soft p-3 text-sm text-warning">
          Não foi possível desenhar a página {number}. Baixe o PDF para conferir.
        </p>
      )}
      {boxes.map((b, i) => (
        <span
          key={i}
          aria-hidden="true"
          data-highlight
          className="absolute rounded-sm bg-[#C4962A]/30 ring-2 ring-[#C4962A]"
          style={{
            left: `${b.x * 100 - 0.6}%`,
            top: `${b.y * 100 - 0.25}%`,
            width: `${b.w * 100 + 1.2}%`,
            height: `${b.h * 100 + 0.5}%`,
          }}
        />
      ))}
    </div>
  );
}
