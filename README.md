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
- `GROQ_API_KEY` e `GROQ_MODEL` para o Luxus, `GROQ_FALLBACK_MODELS` (opcional; modelos separados por vírgula) para fallbacks e `GROQ_TRANSCRIPTION_MODEL` (opcional) para transcrição.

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
- Ações do Luxus: consulta produtos, detalhes, custos, margens, lucros e indicadores com dados reais do catálogo. Pode preparar criação (nome, custo e preço obrigatórios), edição de preço/composição, duplicação e exclusão de produtos; alterações só são persistidas após confirmação na interface e verificação no D1. Conversas podem ser excluídas individualmente ou limpas mediante confirmação explícita. Não há uma tabela independente de despesas: análises financeiras usam os custos associados aos produtos.
- Mensagens de voz: o chat pode gravar e transcrever áudio com `GROQ_API_KEY`. A transcrição usa `GROQ_TRANSCRIPTION_MODEL` quando definida (padrão: `whisper-large-v3-turbo`); áudios em outros idiomas também são traduzidos para português do Brasil com o modelo configurado. A mensagem mostra as duas versões recolhidas/expansíveis e é enviada ao Luxus como texto; o assistente responde somente por escrito. Gravações são limitadas a 20 MB.
- Conversas do Luxus: cada conversa e suas mensagens ficam separadas por usuário e podem ser abertas pelo Histórico. As autorizações ficam no Upstash com TTL e são consumidas atomicamente, para funcionarem entre instâncias serverless e não serem reutilizadas.
- Catálogo: administradores podem excluir todos os produtos com uma prévia que informa a quantidade e confirmação explícita. A operação remove os custos relacionados em transação e registra a quantidade no histórico de atividades.
- Upstash Redis: cache com fallback; confirmações de alterações e exclusões em lote exigem Redis disponível, expiram automaticamente e são consumidas com `GETDEL` para evitar repetição em instâncias serverless.
- Cloudflare: credenciais protegidas no backend.

## Monitoramento da IA

Administradores autenticados podem abrir **Monitoramento da IA** pelo menu lateral ou acessar `/ai-monitoring`. Os endpoints administrativos exigem sessão válida e `is_admin`; os registros não ficam acessíveis a usuários comuns.

Cada tentativa real à Groq gera um registro remoto em Cloudflare D1 com modelo solicitado/retornado, status HTTP, duração, uso de tokens informado pelo provedor, funcionalidade, IDs de requisição/operação, fallback, entrega da resposta final e mensagem de erro sanitizada. Uma falha ao gravar telemetria é informada nos logs de execução da Vercel e não substitui nem interrompe a resposta do provedor. O conteúdo da conversa, áudio, chaves e dados pessoais não são copiados para os logs. Os eventos de transcrição Whisper e tradução têm funcionalidades próprias e filtros separados. Quando o provedor não informa tokens (por exemplo, em algumas respostas de áudio), esses campos ficam vazios em vez de estimados.

A tabela e os índices de monitoramento são criados automaticamente em D1 no início local ou no primeiro uso da função Vercel. Colunas ausentes em uma tabela de monitoramento preexistente são adicionadas de forma compatível, sem apagar registros. Os logs mantêm 90 dias; registros expirados são removidos durante a gravação, e consultas do painel limitam os resultados ao mesmo período. O painel atualiza automaticamente a cada 30 segundos, mostra consumo diário de tokens e erros frequentes, e mantém estados explícitos de carregamento, vazio e falha da API.

`GROQ_MODEL` define o modelo principal. Sem `GROQ_FALLBACK_MODELS`, o Luxus tenta, em ordem, `openai/gpt-oss-20b` e `openai/gpt-oss-safeguard-20b`; a variável pode substituir essa lista usando IDs separados por vírgula. São feitas no máximo três tentativas por etapa, sem repetir o mesmo modelo. Chave inválida e acesso negado não acionam fallback, pois trocar de modelo não corrige esses erros. O painel indica disponibilidade a partir de chamadas reais; ele não faz chamadas de teste ao provedor. Um ID não utilizado ainda aparece como “nenhuma chamada registrada”, não como confirmação de disponibilidade.

Chamadas de ferramentas usam no máximo três rodadas de inferência para permitir que Luxus consulte o catálogo, identifique o produto e então prepare uma alteração sem repetição ilimitada. Os argumentos são validados no backend; alterações e exclusões só são aplicadas depois do botão Confirmar. A confirmação consulta e valida o estado persistido antes de informar sucesso. Texto do modelo que contenha protocolo ou parâmetros internos de ferramentas não é exibido como resposta ao usuário.