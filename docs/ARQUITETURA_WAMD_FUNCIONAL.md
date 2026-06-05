# Arquitetura funcional da Fila WAMD

## Conceito

A fila WAMD não conversa diretamente com o WhatsApp. Ela conversa com um adaptador técnico, que neste MVP é o `EvolutionAPIAdapter`.

```text
Usuário logado
  ↓
Permissão de fila
  ↓
Fila WAMD
  ↓
Canal WhatsApp Multi Device
  ↓
Instância Evolution API / Baileys
  ↓
QR Code
  ↓
WhatsApp conectado
```

## Entidades principais

### Queue

Representa a fila operacional.

Campos principais:

- `id`
- `type = WAMD`
- `name`
- `ownerUser`
- `visibility`
- `multiAttendance`
- `allowChatbot`
- `activeService`
- `bulkBlocked`
- `status`
- `number`

### Channel

Representa o canal técnico da fila.

Campos principais:

- `id`
- `queueId`
- `type = whatsapp_multi_device`
- `adapter = EvolutionAPIAdapter`
- `instanceName`
- `status`
- `number`

### Conversation

Representa uma conversa aberta com cliente.

### Message

Representa cada mensagem recebida ou enviada.

## Fluxo de conexão

1. Usuário cria a fila.
2. Backend cria queue e channel.
3. Usuário clica em criar instância.
4. Backend chama `POST /instance/create` na Evolution API.
5. Usuário clica em QR Code.
6. Backend chama `GET /instance/connect/{instance}`.
7. Usuário lê o QR no WhatsApp.
8. Backend consulta `GET /instance/connectionState/{instance}`.
9. Quando conectado, a fila fica ativa.

## Fluxo de mensagens

### Envio

```text
Frontend → Backend → Evolution API → WhatsApp → Cliente
```

Endpoint interno:

```text
POST /api/wamd/instances/:queueId/send-text
```

Endpoint Evolution:

```text
POST /message/sendText/{instance}
```

### Recebimento

```text
Cliente → WhatsApp → Evolution API → Webhook BotDesk → Banco → Inbox
```

Endpoint interno:

```text
POST /api/webhooks/evolution
```

O backend também emite eventos SSE em tempo real por:

```text
GET /api/events
```
