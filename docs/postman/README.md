# Coleção Postman

1. Importe a coleção e o ambiente desta pasta; preencha `email` e `password` **somente no seu Postman**.
2. Execute `auth → POST /auth/login`: o cookie fica no Postman e o CSRF é salvo no ambiente.
3. Preencha IDs de caminho e valores `<...>`. Os corpos trazem só os campos obrigatórios.

`origin` deve ser igual ao `APP_URL`. Em produção, `baseUrl` e `origin` usam o domínio HTTPS.
As requisições alteram dados reais do ambiente apontado.

Gerada do OpenAPI; não edite à mão. Para atualizar:
`pnpm --filter @adapter/api exec vitest run test/postman.test.ts -u`
