# Sulnet BotDesk Pro v16 — Teste no Render

Este pacote já está pronto para subir como **Web Service Node.js** no Render.

## O que roda no Render

- Frontend da ferramenta em `frontend/index.html`.
- Backend Express em `src/server.js`.
- APIs da Fila WAMD.
- Webhook `/api/webhooks/evolution` para receber eventos da Evolution API.
- Salvamento simples em JSON em `data/database.json` para ambiente de teste.

## Subir no Render

1. Crie um repositório no GitHub.
2. Envie todos os arquivos deste pacote para o repositório.
3. No Render, escolha **New + → Web Service**.
4. Conecte o repositório.
5. Use:
   - Runtime: `Node`
   - Build Command: `npm install`
   - Start Command: `npm start`
6. Configure as variáveis de ambiente.

O Render usa variáveis de ambiente para configurar serviços e proteger segredos, como API keys. Não coloque a chave da Evolution API dentro do código. Use o painel de Environment do Render.

## Variáveis de ambiente

### Teste sem WhatsApp real

```env
USE_MOCK=true
EVOLUTION_BASE_URL=https://sua-evolution-api.onrender.com
EVOLUTION_API_KEY=qualquer-coisa
PUBLIC_WEBHOOK_URL=
DATA_FILE=./data/database.json
```

### Teste com WhatsApp real via Evolution API

```env
USE_MOCK=false
EVOLUTION_BASE_URL=https://url-da-sua-evolution-api
EVOLUTION_API_KEY=sua-chave-da-evolution
PUBLIC_WEBHOOK_URL=https://seu-app-render.onrender.com/api/webhooks/evolution
DATA_FILE=./data/database.json
```

Se `PUBLIC_WEBHOOK_URL` ficar vazio, o backend tenta montar automaticamente usando `RENDER_EXTERNAL_HOSTNAME`.

## URLs úteis depois de publicar

- Aplicação: `https://seu-app.onrender.com/`
- Health check: `https://seu-app.onrender.com/health`
- Estado interno: `https://seu-app.onrender.com/api/state`
- Webhook Evolution: `https://seu-app.onrender.com/api/webhooks/evolution`

## Aviso importante sobre persistência

Este pacote usa arquivo JSON para facilitar o teste. Em Render, o armazenamento local pode ser reiniciado em novos deploys. Para produção, o correto é trocar para PostgreSQL.

## Evolution API

Para QR real, a Evolution API precisa estar rodando em uma URL pública acessível pelo Render. Este app não sobe a Evolution API junto; ele apenas se conecta nela.

