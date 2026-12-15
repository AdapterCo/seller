import { linearTiming, TransitionSeries } from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, continueRender, delayRender, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";

// Fonte do próprio app (Inter), carregada antes do primeiro quadro.
const fontHandle = delayRender("fonte Inter");
new FontFace("Inter", `url(${staticFile("inter.woff2")}) format("woff2")`, { weight: "100 900" })
  .load()
  .then((f) => {
    document.fonts.add(f);
    continueRender(fontHandle);
  });

const C = { bg: "#0b1220", panel: "#111b2e", line: "#263b60", text: "#f1f5f9", muted: "#aab6cc", blue: "#2861e5", sky: "#8cb0ff", pain: "#f87171" };
const FADE = 15;
const font: CSSProperties = { fontFamily: "Inter, sans-serif", color: C.text };

/** Entrada suave (sobe e aparece) a partir de `delay` quadros. */
function useEnter(delay = 0) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: frame - delay, fps, config: { damping: 200 } });
  return { opacity: p, transform: `translateY(${(1 - p) * 40}px)` };
}

function Rise({ delay = 0, children, style }: { delay?: number; children: ReactNode; style?: CSSProperties }) {
  return <div style={{ ...useEnter(delay), ...style }}>{children}</div>;
}

function Stage({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return <AbsoluteFill style={{ ...font, background: C.bg, padding: "0 160px", justifyContent: "center", ...style }}>{children}</AbsoluteFill>;
}

function Logo({ size = 96 }: { size?: number }) {
  return <Img src={staticFile("logo.svg")} style={{ width: size, height: size }} />;
}

function Wordmark({ size = 72 }: { size?: number }) {
  return (
    <span style={{ fontSize: size, fontWeight: 800, letterSpacing: -1.5 }}>
      Adapter<span style={{ color: C.sky }}>Seller</span>
    </span>
  );
}

const Abertura = () => (
  <Stage>
    <Rise>
      <p style={{ fontSize: 44, color: C.muted, margin: 0 }}>Você vende no Mercado Livre?</p>
    </Rise>
    <Rise delay={18}>
      <h1 style={{ fontSize: 104, fontWeight: 800, letterSpacing: -3, margin: "16px 0 0", lineHeight: 1.05 }}>Então conhece esta rotina.</h1>
    </Rise>
  </Stage>
);

const PAINS = [
  "Abrir pedido por pedido para imprimir cada etiqueta",
  "Separar produtos lendo etiqueta por etiqueta",
  "Descobrir depois que um envio ficou para trás",
  "Mandar print atrás de print no WhatsApp da expedição",
];

function Pain({ text, delay }: { text: string; delay: number }) {
  return (
    <Rise delay={delay} style={{ display: "flex", alignItems: "center", gap: 32, padding: "26px 0", borderTop: `2px solid ${C.line}` }}>
      <span style={{ flex: "none", width: 56, height: 56, borderRadius: 28, border: `4px solid ${C.pain}`, color: C.pain, display: "grid", placeItems: "center", fontSize: 34, fontWeight: 800 }}>✕</span>
      <span style={{ fontSize: 50, fontWeight: 600 }}>{text}</span>
    </Rise>
  );
}

const Dores = () => (
  <Stage>
    <Rise>
      <h2 style={{ fontSize: 64, fontWeight: 800, margin: "0 0 32px", letterSpacing: -1.5 }}>O dia a dia sem sistema</h2>
    </Rise>
    {PAINS.map((p, i) => (
      <Pain key={p} text={p} delay={30 + i * 55} />
    ))}
  </Stage>
);

const Virada = () => {
  const frame = useCurrentFrame();
  const glow = interpolate(frame, [0, 40], [0, 1], { extrapolateRight: "clamp" });
  return (
    <Stage style={{ alignItems: "center", textAlign: "center", background: `radial-gradient(circle at 50% 45%, rgba(40,97,229,${0.35 * glow}), ${C.bg} 60%)` }}>
      <Rise style={{ display: "flex", alignItems: "center", gap: 28 }}>
        <Logo size={120} />
        <Wordmark size={110} />
      </Rise>
      <Rise delay={20}>
        <p style={{ fontSize: 52, color: C.muted, margin: "40px 0 0", maxWidth: 1300 }}>Do pedido à etiqueta impressa, sem abrir pedido por pedido.</p>
      </Rise>
    </Stage>
  );
};

/** Tela real com leve aproximação e legenda à esquerda. */
function Beneficio({ image, title, text }: { image: string; title: string; text: string }) {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const zoom = interpolate(frame, [0, durationInFrames], [1, 1.07]);
  const shot = useEnter(8);
  return (
    <AbsoluteFill style={{ ...font, background: C.bg, flexDirection: "row", alignItems: "center", padding: "0 0 0 120px", gap: 80 }}>
      <div style={{ width: 560, flex: "none" }}>
        <Rise>
          <div style={{ width: 72, height: 6, borderRadius: 3, background: C.blue, marginBottom: 36 }} />
        </Rise>
        <Rise delay={6}>
          <h2 style={{ fontSize: 62, fontWeight: 800, lineHeight: 1.1, letterSpacing: -1.5, margin: 0 }}>{title}</h2>
        </Rise>
        <Rise delay={16}>
          <p style={{ fontSize: 34, lineHeight: 1.45, color: C.muted, margin: "28px 0 0" }}>{text}</p>
        </Rise>
      </div>
      <div style={{ ...shot, flex: 1, height: 820, overflow: "hidden", borderRadius: "20px 0 0 20px", border: `2px solid ${C.line}`, borderRight: "none", boxShadow: "0 40px 120px rgba(0,0,0,.5)" }}>
        <Img src={staticFile(image)} style={{ width: 1312, height: 820, objectFit: "cover", objectPosition: "left top", transform: `scale(${zoom})`, transformOrigin: "30% 30%" }} />
      </div>
    </AbsoluteFill>
  );
}

const TRUST = [
  ["Só leitura no Mercado Livre", "Não altera anúncios, preços nem estoque."],
  ["Tudo cifrado", "Senhas, autorizações e cópias de segurança."],
  ["Cada empresa separada", "Cada pessoa vê só o que o papel dela permite."],
];

const Confianca = () => (
  <Stage>
    <Rise>
      <h2 style={{ fontSize: 64, fontWeight: 800, margin: "0 0 56px", letterSpacing: -1.5 }}>E com os seus dados protegidos</h2>
    </Rise>
    <div style={{ display: "flex", gap: 48 }}>
      {TRUST.map(([title, text], i) => (
        <Rise key={title} delay={20 + i * 18} style={{ flex: 1, borderTop: `6px solid ${C.blue}`, paddingTop: 28 }}>
          <h3 style={{ fontSize: 40, fontWeight: 700, margin: 0 }}>{title}</h3>
          <p style={{ fontSize: 30, color: C.muted, margin: "14px 0 0", lineHeight: 1.4 }}>{text}</p>
        </Rise>
      ))}
    </div>
  </Stage>
);

const Convite = () => (
  <Stage style={{ alignItems: "center", textAlign: "center" }}>
    <Rise style={{ display: "flex", alignItems: "center", gap: 28 }}>
      <Logo size={110} />
      <Wordmark size={100} />
    </Rise>
    <Rise delay={20}>
      <p style={{ fontSize: 48, color: C.muted, margin: "44px 0 0" }}>Menos tempo na etiqueta, mais tempo vendendo.</p>
    </Rise>
    <Rise delay={40}>
      <p style={{ fontSize: 46, fontWeight: 700, margin: "56px 0 0", padding: "22px 44px", borderRadius: 16, background: C.blue }}>seller.adapterco.com.br/apresentacao</p>
    </Rise>
  </Stage>
);

const SCENES: [number, ReactNode][] = [
  [90, <Abertura />],
  [360, <Dores />],
  [120, <Virada />],
  [240, <Beneficio image="expedicao.jpg" title="Todos os envios prontos em uma tela" text="As vendas de todas as contas chegam sozinhas, já separadas entre prontas, aguardando e com problema." />],
  [240, <Beneficio image="lote.jpg" title="Um PDF com todas as etiquetas" text="Escolha os envios, gere o lote e imprima de uma vez. Reimpressões ficam registradas com o motivo." />],
  [240, <Beneficio image="separacao.jpg" title="Separação somada por produto" text="Quem separa recebe a quantidade de cada produto e variação, sem ler etiqueta por etiqueta." />],
  [240, <Beneficio image="whatsapp.jpg" title="A expedição avisada no WhatsApp" text="Resumos e etiquetas chegam para a equipe certa, no horário da coleta, com histórico do que foi enviado." />],
  [180, <Confianca />],
  [210, <Convite />],
];

export const TOTAL = SCENES.reduce((s, [d]) => s + d, 0) - FADE * (SCENES.length - 1);

export const Apresentacao = () => (
  <AbsoluteFill style={{ background: C.bg }}>
    <TransitionSeries>
      {SCENES.flatMap(([duration, scene], i) => [
        ...(i > 0 ? [<TransitionSeries.Transition key={`t${i}`} presentation={fade()} timing={linearTiming({ durationInFrames: FADE })} />] : []),
        <TransitionSeries.Sequence key={`s${i}`} durationInFrames={duration}>
          {scene}
        </TransitionSeries.Sequence>,
      ])}
    </TransitionSeries>
  </AbsoluteFill>
);
