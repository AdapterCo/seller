import { APP_NAME } from "../../branding";
import { Company, Contact, LegalPage } from "./LegalPage";

export default function Privacy() {
  return (
    <LegalPage title="Política de privacidade">
      {(info) => (
        <>
          <p>
            Esta política explica quais dados pessoais o {APP_NAME} trata, para quê e por quanto tempo, de acordo com a Lei Geral de Proteção de Dados
            (Lei 13.709/2018).
          </p>

          <h2>1. Responsável</h2>
          <Company info={info} />
          <p>
            Somos controladores dos dados das pessoas que usam o {APP_NAME}. Para os dados de compradores que vêm do Mercado Livre, o controlador é a
            empresa cliente, e nós atuamos como operadores, seguindo as instruções dela.
          </p>

          <h2>2. Dados que tratamos</h2>
          <ul>
            <li>
              <strong>De quem usa o sistema:</strong> nome, e-mail, senha (guardada só em forma cifrada, sem possibilidade de leitura), endereço IP,
              navegador e registro de ações feitas no sistema.
            </li>
            <li>
              <strong>Das contas do Mercado Livre:</strong> identificação e apelido da conta, pedidos, envios, produtos, quantidades e valores. As etiquetas
              de envio geradas trazem nome e endereço do comprador.
            </li>
            <li>
              <strong>Do WhatsApp:</strong> número conectado pelo cliente e nome e telefone das pessoas cadastradas para receber avisos.
            </li>
          </ul>
          <p>Não pedimos nem guardamos a senha do Mercado Livre nem dados de cartão.</p>

          <h2>3. Para que usamos</h2>
          <ul>
            <li>Prestar o serviço: sincronizar pedidos, gerar etiquetas, listas de separação e relatórios, e enviar avisos.</li>
            <li>Manter a segurança: controlar o acesso, bloquear tentativas repetidas de senha e registrar quem fez cada ação.</li>
            <li>Cumprir obrigações legais e atender pedidos de autoridades.</li>
          </ul>
          <p>
            As bases legais são a execução do contrato com o cliente, o legítimo interesse em manter o serviço seguro e o cumprimento de obrigação legal.
            Não usamos os dados para publicidade nem os vendemos.
          </p>

          <h2>4. Com quem compartilhamos</h2>
          <ul>
            <li>Mercado Livre, para ler pedidos e baixar etiquetas das contas que o cliente conectou.</li>
            <li>WhatsApp, para entregar os avisos às pessoas que o cliente cadastrou.</li>
            <li>A empresa que nos fornece os servidores onde o sistema roda.</li>
            <li>Autoridades, quando a lei exigir.</li>
          </ul>

          <h2>5. Por quanto tempo guardamos</h2>
          <ul>
            <li>Arquivos de etiquetas e listas: pelo prazo escolhido pelo cliente, de 1 a 90 dias (7 dias por padrão).</li>
            <li>Registro de ações (auditoria): 1 ano.</li>
            <li>Registros técnicos de sincronização e de mensagens: 30 dias.</li>
            <li>Cópias de segurança: as 14 mais recentes, uma por dia.</li>
            <li>Dados da conta e pedidos: enquanto o cliente usar o serviço. Depois do encerramento, são apagados, e somem das cópias de segurança em até 14 dias.</li>
          </ul>

          <h2>6. Segurança</h2>
          <p>
            O acesso é feito só por conexão cifrada (HTTPS). As senhas são guardadas com Argon2id, as autorizações do Mercado Livre e do WhatsApp ficam
            cifradas no banco, e as cópias de segurança também são cifradas. Os dados de cada empresa ficam separados, e cada usuário só vê o que o seu
            papel permite.
          </p>

          <h2>7. Cookies</h2>
          <p>
            Usamos só um cookie, necessário para manter você conectado. O navegador também guarda suas preferências de tema e do menu lateral. Não usamos
            cookies de publicidade nem de rastreamento.
          </p>

          <h2>8. Seus direitos</h2>
          <p>
            Você pode pedir confirmação de que tratamos seus dados, acesso, correção, anonimização, portabilidade ou exclusão, informações sobre
            compartilhamento e revisão de decisões. Peça pelo contato <Contact info={info} />. Respondemos em até 15 dias.
          </p>
          <p>
            Se você é comprador de um vendedor que usa o {APP_NAME}, fale primeiro com o vendedor, que é o responsável pelos seus dados. Nós o ajudaremos
            a atender o pedido.
          </p>

          <h2>9. Mudanças nesta política</h2>
          <p>Quando esta política mudar, a data da versão no topo da página será atualizada e os administradores serão avisados.</p>
        </>
      )}
    </LegalPage>
  );
}
