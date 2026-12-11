import { Lock, ShieldCheck, Users } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { APP_NAME, BrandMark, Wordmark } from "../../branding";
import { buttonVariants } from "../../components/ui/button";
import { usePublicInfo } from "../legal/info";

const STEPS = [
  ["Conecte sua conta do Mercado Livre", "A autorização é feita na tela do próprio Mercado Livre. Você não informa senha aqui, e os pedidos aparecem sozinhos."],
  ["Gere o lote de etiquetas", "Escolha os envios prontos e baixe um único PDF com todas as etiquetas, na ordem certa para imprimir."],
  ["Separe e despache", "A lista de separação soma os produtos do lote. Depois de imprimir, marque o lote e acompanhe o que falta."],
] as const;

const CTA = "min-h-12 px-6 text-base";

const TRUST = [
  { Icon: ShieldCheck, title: "Só leitura no Mercado Livre", text: "O sistema lê pedidos e envios. Não altera anúncios, preços nem estoque." },
  { Icon: Lock, title: "Tudo cifrado", text: "Senhas com Argon2id, autorizações cifradas no banco, conexão HTTPS e cópias de segurança diárias cifradas." },
  { Icon: Users, title: "Cada empresa separada", text: "Os dados de cada empresa ficam isolados, e cada pessoa da equipe só vê o que o papel dela permite." },
];

function Shot({ src, alt, width = 1280, height = 800, className }: { src: string; alt: string; width?: number; height?: number; className?: string }) {
  return <img src={src} alt={alt} width={width} height={height} decoding="async" className={`block h-auto w-full rounded-lg border border-border shadow-sm ${className ?? ""}`} />;
}

function Feature({ title, children, image, alt, flip }: { title: string; children: ReactNode; image: string; alt: string; flip?: boolean }) {
  return (
    <div className={`grid items-center gap-8 md:gap-12 ${flip ? "md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : "md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"}`}>
      <div className={flip ? "md:order-2" : undefined}>
        <h3 className="text-xl font-bold">{title}</h3>
        <div className="mt-3 max-w-[52ch] leading-relaxed text-muted">{children}</div>
      </div>
      <Shot src={image} alt={alt} className={flip ? "md:order-1" : undefined} />
    </div>
  );
}

export default function Landing() {
  const info = usePublicInfo();
  const signup = info.data?.signupEnabled;
  return (
    <div className="min-h-dvh bg-background text-text">
      <header className="bg-sidebar text-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Link to="/apresentacao" className="flex items-center gap-2.5">
            <BrandMark className="size-8" />
            <Wordmark className="text-lg" />
          </Link>
          <Link to="/login" className="text-sm font-medium text-white/80 hover:text-white">
            Entrar
          </Link>
        </div>

        <div className="mx-auto max-w-6xl px-4 pt-10 sm:px-6 sm:pt-16">
          <h1 className="max-w-[22ch] text-3xl font-bold tracking-tight text-balance sm:text-5xl sm:leading-[1.1]">Do pedido à etiqueta impressa, sem abrir pedido por pedido.</h1>
          <p className="mt-5 max-w-[60ch] text-base leading-relaxed text-white/75 sm:text-lg">
            O {APP_NAME} reúne as vendas das suas contas do Mercado Livre, gera as etiquetas de envio em um só PDF, monta a lista de separação e avisa a
            expedição pelo WhatsApp.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            {signup ? (
              <Link to="/cadastro" className={buttonVariants({ className: CTA })}>
                Criar conta da empresa
              </Link>
            ) : null}
            <Link to="/login" className={buttonVariants({ variant: signup ? "secondary" : "primary", className: CTA })}>
              Entrar
            </Link>
          </div>

          <div className="relative mt-12 pb-10 sm:mt-16 sm:pb-0">
            <img
              src="/apresentacao/expedicao.jpg"
              alt="Central de expedição com os envios prontos para gerar etiquetas"
              width={1280}
              height={800}
              className="block h-auto w-full rounded-t-xl border border-b-0 border-white/10 sm:w-[88%]"
            />
            <img
              src="/apresentacao/expedicao-celular.jpg"
              alt="A mesma tela de expedição no celular"
              width={390}
              height={844}
              className="absolute right-0 bottom-0 hidden h-auto w-[22%] rounded-2xl border-4 border-sidebar shadow-2xl sm:block"
            />
          </div>
        </div>
      </header>

      <main>
        <section aria-labelledby="como" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20">
          <h2 id="como" className="text-2xl font-bold sm:text-3xl">
            Como funciona
          </h2>
          <ol className="mt-8 grid gap-8 md:grid-cols-3">
            {STEPS.map(([title, text], i) => (
              <li key={title} className="border-t-2 border-primary pt-4">
                <span className="text-sm font-semibold text-primary">Passo {i + 1}</span>
                <h3 className="mt-1 text-lg font-bold">{title}</h3>
                <p className="mt-2 leading-relaxed text-muted">{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="telas" className="border-y border-border bg-surface">
          <div className="mx-auto flex max-w-6xl flex-col gap-16 px-4 py-16 sm:px-6 sm:py-20 md:gap-24">
            <h2 id="telas" className="sr-only">
              Telas do sistema
            </h2>
            <Feature title="Lote com tudo o que a expedição precisa" image="/apresentacao/lote.jpg" alt="Detalhe de um lote com o PDF de etiquetas e a lista de separação">
              <p>
                Cada lote guarda o PDF das etiquetas, a lista de separação em PDF e planilha, e mostra se algum envio falhou e por quê. Precisa imprimir de
                novo? A reimpressão fica registrada com o motivo.
              </p>
            </Feature>
            <Feature title="Separação somada por produto" image="/apresentacao/separacao.jpg" alt="Lista de separação com produtos, variações e quantidades" flip>
              <p>Em vez de ler etiqueta por etiqueta, quem separa recebe a soma de cada produto e variação, com os pedidos de onde ela veio.</p>
            </Feature>
            <Feature title="Avisos no WhatsApp da equipe" image="/apresentacao/whatsapp.jpg" alt="Tela do WhatsApp com destinatários e histórico de envios">
              <p>
                Conecte o WhatsApp da empresa por QR Code, cadastre quem recebe e agende resumos e etiquetas para os horários de coleta. O histórico mostra
                o que foi enviado.
              </p>
            </Feature>
            <Feature title="O dia de vendas em uma tela" image="/apresentacao/visao-geral.jpg" alt="Visão geral com vendas do período e situação das etiquetas" flip>
              <p>Pedidos, unidades e faturamento do período, o que falta imprimir e a última sincronização com o Mercado Livre.</p>
            </Feature>
            <p className="text-center text-sm text-muted">Telas reais do sistema, com dados de exemplo.</p>
          </div>
        </section>

        <section aria-labelledby="seguranca" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20">
          <h2 id="seguranca" className="text-2xl font-bold sm:text-3xl">
            Seus dados protegidos
          </h2>
          <ul className="mt-8 grid gap-8 md:grid-cols-3">
            {TRUST.map(({ Icon, title, text }) => (
              <li key={title} className="flex gap-3">
                <Icon className="mt-0.5 size-6 flex-none text-primary" aria-hidden />
                <div>
                  <h3 className="font-bold">{title}</h3>
                  <p className="mt-1 leading-relaxed text-muted">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-sm text-muted sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>{info.data?.legal ? `${info.data.legal.companyName}, CNPJ ${info.data.legal.document}` : APP_NAME}</p>
          <nav aria-label="Páginas legais" className="flex gap-5">
            <Link to="/termos" className="hover:text-text">
              Termos de uso
            </Link>
            <Link to="/privacidade" className="hover:text-text">
              Política de privacidade
            </Link>
          </nav>
        </div>
        <p className="mx-auto max-w-6xl px-4 pb-8 text-xs text-muted sm:px-6">O {APP_NAME} não é oferecido nem mantido pelo Mercado Livre ou pelo WhatsApp.</p>
      </footer>
    </div>
  );
}
