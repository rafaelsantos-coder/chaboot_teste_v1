# WAMD real em produção

A Fila WAMD usa o padrão WhatsApp Multi Device por QR Code via Evolution API/Baileys.

## O que acontece depois de ler o QR

- A Evolution API muda o estado da instância para `open`.
- O backend consulta `GET /instance/connectionState/{instance}`.
- Se o estado for `open`, a fila muda para `connected`.
- O backend tenta detectar o número conectado pelo retorno da Evolution ou por eventos de webhook.
- A fila fica disponível na Inbox para iniciar e receber conversas.

## Eventos esperados

- `QRCODE_UPDATED`: atualiza QR.
- `CONNECTION_UPDATE`: ativa/desativa sessão.
- `MESSAGES_UPSERT`: registra mensagens recebidas/enviadas.
- `SEND_MESSAGE`: registra mensagens enviadas, quando disponível.

## Endpoints internos

- `POST /api/wamd/queues`
- `POST /api/wamd/instances/:queueId/create`
- `GET /api/wamd/instances/:queueId/qr`
- `GET /api/wamd/instances/:queueId/status`
- `POST /api/wamd/instances/:queueId/send-text`
- `POST /api/webhooks/evolution`

## Limites

WAMD/QR Code não é canal oficial da Meta. Use para atendimento manual/receptivo e mensagens individuais. Campanhas e disparos devem ir para a API oficial Meta/Cloud API.
