import type { ReactNode } from "react";
import { Link } from "react-router";
import { BrandMark, Wordmark } from "../../branding";
import { Skeleton } from "../../components/shared";
import { usePublicInfo, versionDate, type PublicInfo } from "./info";

/** Moldura das páginas públicas de termos e privacidade. */
export function LegalPage({ title, children }: { title: string; children: (info: PublicInfo) => ReactNode }) {
  const info = usePublicInfo();
  return (
    <main className="min-h-dvh bg-background px-4 py-8 text-text sm:py-12">
      <div className="mx-auto w-full max-w-3xl">
      <Link to="/login" className="mb-8 inline-flex items-center gap-2.5">
        <BrandMark className="size-8" />
        <Wordmark className="text-xl" onSurface />
      </Link>
      <article className="rounded-xl border border-border bg-surface p-6 sm:p-10 [&_a]:text-primary [&_a]:underline [&_h2]:mt-8 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_li]:mt-1.5 [&_p]:mt-3 [&_p]:leading-relaxed [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:leading-relaxed">
        <h1 className="text-2xl font-bold">{title}</h1>
        {info.data ? (
          <>
            <p className="text-[13px] text-muted">Versão em vigor desde {versionDate(info.data.termsVersion)}.</p>
            {children(info.data)}
          </>
        ) : info.error ? (
          <p>Não foi possível carregar a página. Recarregue para tentar de novo.</p>
        ) : (
          <Skeleton className="mt-6 h-96" />
        )}
      </article>
      <nav aria-label="Páginas legais" className="mt-6 flex justify-center gap-5 text-sm text-muted">
        <Link to="/termos" className="hover:text-text">
          Termos de uso
        </Link>
        <Link to="/privacidade" className="hover:text-text">
          Política de privacidade
        </Link>
      </nav>
      </div>
    </main>
  );
}

/** Identificação da empresa responsável; enquanto não configurada, diz isso em vez de inventar. */
export function Company({ info }: { info: PublicInfo }) {
  if (!info.legal) return <p>Os dados da empresa responsável ainda não foram publicados.</p>;
  const { companyName, document, contactEmail } = info.legal;
  return (
    <p>
      {companyName}, inscrita no CNPJ {document}. Contato: <a href={`mailto:${contactEmail}`}>{contactEmail}</a>.
    </p>
  );
}

export function Contact({ info }: { info: PublicInfo }) {
  return info.legal ? <a href={`mailto:${info.legal.contactEmail}`}>{info.legal.contactEmail}</a> : <>o contato informado no início desta página</>;
}
