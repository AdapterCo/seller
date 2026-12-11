import { APP_NAME } from "../../branding";
import { Company, Contact, LegalPage } from "./LegalPage";

export default function Terms() {
  return (
    <LegalPage title="Termos de uso">
      {(info) => (
        <>
          <h2>1. Quem oferece o serviço</h2>
          <Company info={info} />
          <p>
            Estes termos valem para o uso do {APP_NAME} por empresas (cliente) e pelas pessoas que elas cadastram (usuários). Ao criar uma conta ou usar o
            serviço, o cliente aceita estes termos e a <a href="/privacidade">política de privacidade</a>.
          </p>

          <h2>2. O que o serviço faz</h2>
          <p>
            O {APP_NAME} lê os pedidos e envios das contas do Mercado Livre que o cliente conectar e, com eles, gera etiquetas de envio em lote, listas de
            separação, relatórios de vendas e avisos pelo WhatsApp. O serviço não altera anúncios, preços nem estoque no Mercado Livre.
          </p>
          <p>O {APP_NAME} não é oferecido, patrocinado nem mantido pelo Mercado Livre ou pelo WhatsApp.</p>

          <h2>3. Conta e acesso</h2>
          <ul>
            <li>Quem cria a conta da empresa passa a ser o administrador dela e responde pelos usuários que convidar e pelos papéis que der a cada um.</li>
            <li>Cada usuário deve ter acesso próprio. Senhas são pessoais e não devem ser compartilhadas.</li>
            <li>O cliente deve avisar pelo contato acima se suspeitar de acesso indevido.</li>
          </ul>

          <h2>4. Contas do Mercado Livre</h2>
          <ul>
            <li>A conexão é feita na tela de autorização do próprio Mercado Livre. O {APP_NAME} nunca pede a senha do Mercado Livre.</li>
            <li>O cliente só deve conectar contas que tenha direito de usar.</li>
            <li>A autorização pode ser desfeita a qualquer momento, no {APP_NAME} ou nas configurações de segurança do Mercado Livre.</li>
            <li>O funcionamento depende da disponibilidade e das regras do Mercado Livre, que podem mudar sem aviso.</li>
          </ul>

          <h2>5. WhatsApp</h2>
          <ul>
            <li>O cliente conecta um número de WhatsApp próprio e escolhe quem recebe os avisos.</li>
            <li>O cliente é responsável por ter autorização das pessoas cadastradas para receber mensagens e por seguir as regras de uso do WhatsApp.</li>
            <li>Etiquetas só devem ser enviadas a pessoas da própria operação do cliente.</li>
          </ul>

          <h2>6. Uso permitido</h2>
          <p>O cliente não pode:</p>
          <ul>
            <li>usar o serviço para fins ilegais ou para enviar mensagens não solicitadas;</li>
            <li>tentar acessar dados de outras empresas, testar falhas de segurança sem autorização por escrito ou sobrecarregar o serviço;</li>
            <li>copiar, revender ou repassar o acesso ao serviço sem autorização.</li>
          </ul>

          <h2>7. Dados</h2>
          <p>
            Os dados de pedidos, envios e etiquetas pertencem ao cliente. Nós os tratamos só para prestar o serviço, como descrito na{" "}
            <a href="/privacidade">política de privacidade</a>. Arquivos de etiquetas ficam guardados pelo prazo que o cliente escolher nas configurações
            (de 1 a 90 dias) e depois são apagados.
          </p>

          <h2>8. Disponibilidade</h2>
          <p>
            Trabalhamos para manter o serviço funcionando sempre, com cópias de segurança diárias, mas podem ocorrer interrupções por manutenção, falhas
            ou indisponibilidade de serviços de terceiros. Sempre que possível, manutenções programadas são avisadas com antecedência.
          </p>

          <h2>9. Preço e pagamento</h2>
          <p>As condições comerciais, como plano, valor e forma de pagamento, são combinadas com cada cliente à parte.</p>

          <h2>10. Responsabilidades</h2>
          <p>
            O cliente continua responsável pela conferência das etiquetas, pelos envios e pelo cumprimento das regras do Mercado Livre. Não respondemos
            por perdas causadas por informações erradas vindas do Mercado Livre, por uso indevido das contas pelo cliente ou por falhas de serviços de
            terceiros.
          </p>

          <h2>11. Encerramento</h2>
          <p>
            O cliente pode encerrar o uso a qualquer momento, pedindo pelo contato <Contact info={info} />. Podemos suspender o acesso em caso de
            descumprimento destes termos. Após o encerramento, os dados são apagados conforme a política de privacidade.
          </p>

          <h2>12. Mudanças nestes termos</h2>
          <p>
            Quando estes termos mudarem, a data da versão no topo da página será atualizada e os administradores serão avisados. Continuar usando o
            serviço depois do aviso significa aceitar a nova versão.
          </p>

          <h2>13. Lei aplicável</h2>
          <p>Estes termos seguem a lei brasileira.</p>
        </>
      )}
    </LegalPage>
  );
}
