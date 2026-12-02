import { useCallback, useEffect, useState } from "react";
import { api } from "../services/api";
import { Alert, Button, Card, Loading, formatDateTime } from "./ui";

interface Connection {
  available: boolean;
  status: "DISCONNECTED" | "CONNECTING" | "QR" | "CONNECTED" | "DISCONNECTING";
  phone: string | null;
  qr: string | null;
  lastError: string | null;
  connectedAt: string | null;
}

const PATH = "/whatsapp/connection";

/** Conexão do WhatsApp da organização por QR Code (só administrador). */
export function WhatsAppConnection({ timeZone, onChange }: { timeZone?: string; onChange: () => void }) {
  const [conn, setConn] = useState<Connection | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setConn(await api<Connection>("GET", PATH));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const status = conn?.status;
  const waiting = status === "CONNECTING" || status === "QR" || status === "DISCONNECTING";
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), waiting ? 3_000 : 20_000);
    return () => clearInterval(timer);
  }, [load, waiting]);
  useEffect(() => {
    if (status) onChange();
  }, [status, onChange]);

  async function send(method: "POST" | "DELETE") {
    setBusy(true);
    try {
      await api(method, PATH, method === "POST" ? { body: { acknowledgeRisk: true } } : {});
      setAccepted(false);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (conn && !conn.available) return null;
  const stop = (label: string) => (
    <Button variant="secondary" loading={busy} onClick={() => void send("DELETE")}>
      {label}
    </Button>
  );

  return (
    <Card title="Conexão">
      {error ? <Alert>{error}</Alert> : null}
      {!conn && !error ? <Loading /> : null}
      {conn?.lastError ? <Alert>{conn.lastError}</Alert> : null}

      {status === "DISCONNECTED" ? (
        <>
          <p>
            Use um chip só para o sistema. Esta conexão não é oficial e o WhatsApp pode bloquear o número. Não conecte o número principal da loja.
          </p>
          <label className="check">
            <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /> Vou usar um chip separado e entendo o risco de bloqueio
          </label>
          <div className="form-actions">
            <Button loading={busy} disabled={!accepted} onClick={() => void send("POST")}>
              Conectar WhatsApp
            </Button>
          </div>
        </>
      ) : null}

      {status === "QR" && conn?.qr ? (
        <div className="wa-qr">
          <img src={conn.qr} alt="QR Code para conectar o WhatsApp" width="264" height="264" />
          <div>
            <ol>
              <li>Abra o WhatsApp no celular do chip separado.</li>
              <li>Toque em Dispositivos conectados e em Conectar dispositivo.</li>
              <li>Aponte a câmera para este código.</li>
            </ol>
            <p className="muted small">O código muda sozinho.</p>
            {stop("Cancelar")}
          </div>
        </div>
      ) : null}

      {status === "CONNECTING" || (status === "QR" && !conn?.qr) ? (
        <>
          <Loading label="Conectando…" />
          {stop("Cancelar")}
        </>
      ) : null}

      {status === "DISCONNECTING" ? <Loading label="Desconectando…" /> : null}

      {status === "CONNECTED" ? (
        <div className="row">
          <p>
            <strong>{conn?.phone ?? "Número conectado"}</strong>
            {conn?.connectedAt ? `, conectado em ${formatDateTime(conn.connectedAt, timeZone)}` : ""}
          </p>
          {stop("Desconectar")}
        </div>
      ) : null}
    </Card>
  );
}
