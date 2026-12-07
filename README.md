# Lucro

Plataforma privada de gestão de produtos, custos e lucratividade.

## Requisitos

- Node.js 24+
- Variáveis já configuradas em `.env`

## Executar

```bash
npm install
npm run build
npm start
```

A aplicação será disponível em `http://localhost:3000`.

## Implantação na Vercel

O projeto inclui um Node.js Function em `api/index.js`, rewrites para `/api/*` e fallback da SPA para acesso direto a rotas, além de `npm run vercel-build`. A função usa Node.js 24.x e pode executar por até 60 segundos.

Configure no ambiente Vercel, para cada ambiente de implantação:

- `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID` e `CLOUDFLARE_API_TOKEN` para a persistência D1.
- `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` para cache.
- `GROQ_API_KEY` e `GROQ_MODEL` para o Luxus e `GROQ_TRANSCRIPTION_MODEL` (opcional) para transcrição.

Não coloque `.env`, banco legado ou credenciais no bundle; `.vercelignore` exclui esses arquivos. O armazenamento de áudio em funções Vercel está limitado a 4 MB por causa do limite de payload da plataforma; localmente continua limitado a 20 MB.

## Persistência

Todos os dados da aplicação são persistidos no Cloudflare D1 por meio da API HTTP. Configure `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID` e `CLOUDFLARE_API_TOKEN` no ambiente. O servidor valida a conexão com D1 antes de abrir a porta e não inicia (nem usa SQLite como fallback) se a configuração ou o serviço estiver indisponível. As tabelas `users`, `sessions`, `categories`, `products`, `costs`, `activity`, `ai_threads` e `conversations` precisam existir no banco.

Com o servidor parado, para importar uma única vez os dados de um banco SQLite legado, execute após configurar D1:

```bash
node scripts/import-d1.js --import [caminho/para/lucro.sqlite]
```

O importador abre o arquivo local em modo somente leitura, preserva IDs e relações, importa todas as linhas em um batch transacional e só prossegue se as tabelas D1 estiverem vazias e os esquemas forem compatíveis. O SQLite original não é removido nem alterado. O importador nunca registra conteúdo de linhas ou credenciais.

Outras integrações configuradas no `.env` são usadas pelo backend:

- Luxus: assistente pessoal de gestão, usando o modelo configurado no ambiente.
- Mensagens de voz: o chat pode gravar e transcrever áudio com `GROQ_API_KEY`. A transcrição usa `GROQ_TRANSCRIPTION_MODEL` quando definida (padrão: `whisper-large-v3-turbo`); áudios em outros idiomas também são traduzidos para português do Brasil com o modelo configurado. A mensagem mostra as duas versões recolhidas/expansíveis e é enviada ao Luxus como texto; o assistente responde somente por escrito. Gravações são limitadas a 20 MB.
- Conversas do Luxus: cada conversa e suas mensagens ficam separadas por usuário e podem ser abertas pelo Histórico ou excluídas individualmente. Alterações em produtos mostram uma única prévia; as autorizações ficam no Upstash com TTL e são consumidas atomicamente, para funcionarem entre instâncias serverless e não serem reutilizadas.
- Catálogo: administradores podem excluir todos os produtos com uma prévia que informa a quantidade e confirmação explícita. A operação remove os custos relacionados em transação e registra a quantidade no histórico de atividades.
- Upstash Redis: cache com fallback; confirmações de alterações e exclusões em lote exigem Redis disponível, expiram automaticamente e são consumidas com `GETDEL` para evitar repetição em instâncias serverless.
- Cloudflare: credenciais protegidas no backend.