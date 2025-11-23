# Temporal Social

Aplicação de rede social simples utilizando:

- Postgres (tabelas temporais / system-versioned) para dados relacionais e histórico
- Memgraph (compatível com bolt/Neo4j) para grafo social (amizades, seguidores)
- Node.js + Express

## Etapas

1. Scaffold do projeto ✅
2. Server Express + health endpoint
3. Conexão Postgres
4. Conexão Memgraph
5. Migrações temporais (posts, usuários)
6. Docker Compose (Postgres + Memgraph) ✅
7. Endpoints CRUD + consultas grafo

## Requisitos de Ambiente

- Node.js >= 18
- Postgres >= 15 (para funcionalidades temporais avançadas)
- Memgraph ou Neo4j (utilizando Bolt) — preferimos Memgraph
- WSL2 (para rodar serviços via Docker no Windows)

## Execução

Instalar dependências:

```bash
npm install
```

API endpoints (MVP):

```bash
# Users
POST /users            # { username }
GET  /users/:id

# Social graph
POST /follow           # { followerId, followeeId }

# Posts
POST /posts            # { userId, content }

# Timeline
GET  /timeline/:userId
```

Subir serviços (Postgres + Memgraph):

```bash
## Autenticação por senha

Agora o sistema suporta login com senha:

1. Endpoint de registro: `POST /users { username, password }` cria novo usuário.
2. Endpoint de login: `POST /auth/login { username, password }` valida credenciais.
3. A tela `public/login.html` tenta login primeiro; se o usuário não existir cria automaticamente.

Campos novos:
- `users.password_hash` (armazenado com bcryptjs, custo 10).

Fluxos de erro:
- 400: faltam usuário ou senha.
- 401: senha incorreta.
- 404: usuário não encontrado (tela tenta registro).
- 409: já existe ao tentar registrar.

Para aplicar migração e instalar dependências:

```

npm install
npm run migrate

```

Depois subir serviços (Postgres + Memgraph):

```

docker compose up -d
npm run dev

```

Abra `http://localhost:3000/` para a tela de login.

```

Rodar migrações Postgres:

```bash
npm run migrate
```

Iniciar API:

```bash
npm run dev
```

Health endpoints:

```bash
GET /health
GET /health/pg
GET /health/graph
GET /health/influx
```

Mais instruções serão adicionadas conforme avançamos.

## InfluxDB (opcional)

Se você já instalou o InfluxDB via WSL (ou Docker), é possível habilitar a telemetria de eventos no app. Nada quebra se o Influx não estiver configurado: os writes são "best-effort" e ignorados quando desabilitado.

### Variáveis de ambiente

Adicione ao seu `.env` (veja `.env.example`):

```bash
INFLUX_URL=http://localhost:8086
INFLUX_TOKEN=SEU_TOKEN
INFLUX_ORG=SUA_ORG
INFLUX_BUCKET=temporal_social
```

No Windows com WSL: garanta que o Influx esteja escutando em `0.0.0.0:8086` ou exporte a porta do Docker para a máquina host. A URL `http://localhost:8086` deve responder do Windows.

### O que é registrado

O backend escreve pontos no measurement `social_events` com as seguintes ações:

- `register` (tags: userId; fields: username)
- `login` (tags: userId; fields: count)
- `follow` / `unfollow` (fields: followerId, followeeId)
- `post_created` (tags: userId; fields: postId, content_len)
- `like` / `unlike` (fields: postId, userId)
- `comment` (fields: postId, userId, commentId, content_len)

Health do Influx:

```bash
GET /health/influx
```

Se `enabled: true` e `status: ok`, os eventos serão aceitos. Caso contrário, a API segue funcionando normalmente sem o Influx.
