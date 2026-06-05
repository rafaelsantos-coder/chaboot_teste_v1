import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'database.json');
const PORT = Number(process.env.PORT || 3333);
const USE_MOCK = String(process.env.USE_MOCK ?? 'true').toLowerCase() === 'true';
const EVOLUTION_BASE_URL = (process.env.EVOLUTION_BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const EVOLUTION_API_KEY = process.env.EVOLUTION_API_KEY || '';
const DEFAULT_PUBLIC_WEBHOOK_URL = process.env.RENDER_EXTERNAL_HOSTNAME ? `https://${process.env.RENDER_EXTERNAL_HOSTNAME}/api/webhooks/evolution` : `http://localhost:${PORT}/api/webhooks/evolution`;
const PUBLIC_WEBHOOK_URL = process.env.PUBLIC_WEBHOOK_URL || DEFAULT_PUBLIC_WEBHOOK_URL;

const app = express();
app.use(cors());
app.use(express.json({ limit: '30mb' }));
app.use(express.urlencoded({ extended: true, limit: '30mb' }));

const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
app.use(express.static(FRONTEND_DIR));

const sseClients = new Set();

async function readDb() {
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    const db = JSON.parse(raw);
    db.queues ||= [];
    db.channels ||= [];
    db.conversations ||= [];
    db.messages ||= [];
    return db;
  } catch {
    return { queues: [], channels: [], conversations: [], messages: [] };
  }
}

async function writeDb(db) {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(db, null, 2));
}

function id(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function normalizeInstanceName(text) {
  return String(text || 'fila_wamd')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 44) || `fila_${Date.now()}`;
}

function emit(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

function now() { return new Date().toISOString(); }

async function evolutionFetch(method, route, body) {
  const url = `${EVOLUTION_BASE_URL}${route}`;
  const headers = {
    apikey: EVOLUTION_API_KEY,
    'Content-Type': 'application/json'
  };
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!response.ok) {
    const err = new Error(`Evolution API ${method} ${route} retornou HTTP ${response.status}`);
    err.status = response.status;
    err.details = json;
    throw err;
  }
  return json;
}

function makeMockQr(instanceName) {
  const qrCodeString = `MOCK-WAMD:${instanceName}:${Date.now()}`;
  const qrBase64 = Buffer.from(qrCodeString).toString('base64');
  return {
    pairingCode: 'SULNET',
    code: qrCodeString,
    qrcode: {
      code: qrCodeString,
      base64: `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="260" height="260"><rect width="100%" height="100%" fill="white"/><rect x="20" y="20" width="70" height="70" fill="black"/><rect x="170" y="20" width="70" height="70" fill="black"/><rect x="20" y="170" width="70" height="70" fill="black"/><text x="130" y="135" text-anchor="middle" font-size="16" font-family="Arial">QR MOCK</text><text x="130" y="160" text-anchor="middle" font-size="11" font-family="Arial">${instanceName}</text></svg>`).toString('base64')}`,
      rawBase64: qrBase64
    }
  };
}

async function upsertConversationFromMessage({ instanceName, remoteJid, number, pushName, messageText, direction, raw }) {
  const db = await readDb();
  const channel = db.channels.find(c => c.instanceName === instanceName);
  const queue = channel ? db.queues.find(q => q.id === channel.queueId) : null;
  const cleanNumber = number || String(remoteJid || '').replace(/@.+$/, '');
  let conversation = db.conversations.find(c => c.instanceName === instanceName && c.number === cleanNumber);
  if (!conversation) {
    conversation = {
      id: id('conv'),
      instanceName,
      queueId: queue?.id || null,
      channelId: channel?.id || null,
      number: cleanNumber,
      name: pushName || cleanNumber,
      status: 'open',
      assignedTo: queue?.ownerUser || null,
      createdAt: now(),
      updatedAt: now()
    };
    db.conversations.unshift(conversation);
  } else {
    conversation.updatedAt = now();
    if (pushName && (!conversation.name || conversation.name === conversation.number)) conversation.name = pushName;
  }

  const message = {
    id: id('msg'),
    conversationId: conversation.id,
    queueId: conversation.queueId,
    channelId: conversation.channelId,
    instanceName,
    number: cleanNumber,
    direction,
    from: direction === 'in' ? cleanNumber : 'platform',
    text: messageText || '',
    type: 'text',
    raw: raw || null,
    createdAt: now()
  };
  db.messages.push(message);
  await writeDb(db);
  emit('conversation', conversation);
  emit('message', message);
  return { conversation, message };
}

function parseEvolutionWebhook(payload) {
  const data = payload?.data || payload;
  const key = data?.key || data?.message?.key || payload?.key || {};
  const messageObj = data?.message || payload?.message || data?.messages?.[0] || {};
  const text =
    messageObj?.conversation ||
    messageObj?.extendedTextMessage?.text ||
    messageObj?.imageMessage?.caption ||
    messageObj?.videoMessage?.caption ||
    data?.text ||
    payload?.text ||
    payload?.messageText ||
    '';
  const remoteJid = key?.remoteJid || data?.remoteJid || data?.key?.remoteJid || payload?.remoteJid || data?.from;
  const fromMe = Boolean(key?.fromMe || data?.fromMe || payload?.fromMe);
  const pushName = data?.pushName || data?.senderName || payload?.pushName || payload?.senderName || '';
  const instanceName = payload?.instance || payload?.instanceName || data?.instance || data?.instanceName || payload?.sender || 'unknown_instance';
  const number = String(remoteJid || data?.number || payload?.number || '').replace(/@.+$/, '');
  return { instanceName, remoteJid, number, pushName, text, fromMe };
}


function cleanWhatsNumber(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  return raw
    .replace(/@s\.whatsapp\.net|@c\.us|@lid|@g\.us/gi, '')
    .replace(/[^0-9]/g, '')
    .replace(/^0+/, '');
}

function extractNumberFromAny(payload) {
  const candidates = [];
  function walk(obj, depth = 0) {
    if (!obj || depth > 5) return;
    if (typeof obj === 'string' || typeof obj === 'number') {
      const cleaned = cleanWhatsNumber(obj);
      if (cleaned.length >= 10 && cleaned.length <= 15) candidates.push(cleaned);
      return;
    }
    if (Array.isArray(obj)) return obj.slice(0, 20).forEach(x => walk(x, depth + 1));
    if (typeof obj !== 'object') return;
    for (const [key, value] of Object.entries(obj)) {
      const k = key.toLowerCase();
      if (['ownerjid','owner','sender','number','phone','phoneid','jid','remotejid','id','waid'].includes(k) || k.includes('jid') || k.includes('number')) {
        const cleaned = cleanWhatsNumber(value);
        if (cleaned.length >= 10 && cleaned.length <= 15) candidates.push(cleaned);
      }
      if (typeof value === 'object') walk(value, depth + 1);
    }
  }
  walk(payload);
  // Prefer Brazilian numbers when present, then longest reasonable value.
  const unique = [...new Set(candidates)].filter(n => n && !/^123456/.test(n));
  return unique.find(n => n.startsWith('55') && n.length >= 12) || unique.sort((a,b)=>b.length-a.length)[0] || '';
}

function extractConnectionState(payload) {
  const data = payload?.data || payload || {};
  const value = data?.state || data?.connection || data?.status || data?.instance?.state || payload?.state || payload?.connectionState || '';
  return String(value || '').toLowerCase();
}

async function fetchEvolutionInstanceDetails(instanceName) {
  if (USE_MOCK) return null;
  const encoded = encodeURIComponent(instanceName);
  const routes = [
    `/instance/fetchInstances?instanceName=${encoded}`,
    `/instance/fetchInstances`,
    `/instance/find/${encoded}`
  ];
  for (const route of routes) {
    try {
      const result = await evolutionFetch('GET', route);
      const list = Array.isArray(result) ? result : (Array.isArray(result?.instances) ? result.instances : [result]);
      const found = list.find(item => {
        const name = item?.instance?.instanceName || item?.instanceName || item?.name || item?.id;
        return !name || String(name) === String(instanceName);
      }) || result;
      return found;
    } catch (_err) {
      // Try the next known endpoint. Evolution deployments vary by version.
    }
  }
  return null;
}

async function updateQueueConnectionByInstance(instanceName, { connected, number = '', raw = null, sessionLabel = '' } = {}) {
  const db = await readDb();
  const channel = db.channels.find(c => c.instanceName === instanceName);
  if (!channel) return null;
  const queue = db.queues.find(q => q.id === channel.queueId);
  if (!queue) return null;
  const detectedNumber = cleanWhatsNumber(number) || cleanWhatsNumber(extractNumberFromAny(raw)) || queue.number || channel.number || '';
  if (connected) {
    queue.status = 'connected';
    queue.session = sessionLabel || 'Conectada';
    channel.status = 'connected';
    if (detectedNumber) {
      queue.number = detectedNumber;
      channel.number = detectedNumber;
    }
  } else {
    queue.status = 'awaiting_qr';
    queue.session = sessionLabel || 'Aguardando QR';
    channel.status = 'awaiting_qr';
  }
  queue.updatedAt = channel.updatedAt = now();
  await writeDb(db);
  emit('queue', queue);
  emit('channel', channel);
  return { queue, channel };
}

app.get('/health', async (_req, res) => {
  res.json({ ok: true, mode: USE_MOCK ? 'mock' : 'evolution', evolutionBaseUrl: EVOLUTION_BASE_URL, publicWebhookUrl: PUBLIC_WEBHOOK_URL, dataFile: DATA_FILE, time: now() });
});

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, time: now() })}\n\n`);
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
});

app.get('/api/state', async (_req, res) => {
  res.json(await readDb());
});

app.post('/api/wamd/queues', async (req, res) => {
  const { name, ownerUser, visibility = 'owner', multiAttendance = true, allowChatbot = false, activeService = true } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Informe o nome da fila.' });
  const db = await readDb();
  const instanceName = normalizeInstanceName(req.body.instanceName || name);
  const queue = {
    id: id('queue'),
    type: 'WAMD',
    name: String(name).trim(),
    ownerUser: ownerUser || 'Administrador',
    visibility,
    multiAttendance: Boolean(multiAttendance),
    allowChatbot: Boolean(allowChatbot),
    activeService: Boolean(activeService),
    bulkBlocked: true,
    status: 'draft',
    number: '',
    session: 'not_created',
    createdAt: now(),
    updatedAt: now()
  };
  const channel = {
    id: id('channel'),
    queueId: queue.id,
    type: 'whatsapp_multi_device',
    adapter: USE_MOCK ? 'MockEvolutionAdapter' : 'EvolutionAPIAdapter',
    instanceName,
    status: 'not_created',
    number: '',
    createdAt: now(),
    updatedAt: now()
  };
  db.queues.unshift(queue);
  db.channels.unshift(channel);
  await writeDb(db);
  emit('queue', queue);
  res.status(201).json({ queue, channel });
});

app.get('/api/wamd/queues', async (_req, res) => {
  const db = await readDb();
  res.json({ queues: db.queues, channels: db.channels });
});

app.post('/api/wamd/instances/:queueId/create', async (req, res) => {
  const db = await readDb();
  const queue = db.queues.find(q => q.id === req.params.queueId);
  if (!queue) return res.status(404).json({ error: 'Fila não encontrada.' });
  const channel = db.channels.find(c => c.queueId === queue.id);
  if (!channel) return res.status(404).json({ error: 'Canal da fila não encontrado.' });

  try {
    let result;
    if (USE_MOCK) {
      result = { instance: { instanceName: channel.instanceName, status: 'created' }, qrcode: makeMockQr(channel.instanceName).qrcode };
    } else {
      result = await evolutionFetch('POST', '/instance/create', {
        instanceName: channel.instanceName,
        qrcode: true,
        integration: 'WHATSAPP-BAILEYS',
        webhook: {
          enabled: true,
          url: PUBLIC_WEBHOOK_URL,
          byEvents: false,
          base64: true,
          events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'SEND_MESSAGE', 'CONNECTION_UPDATE', 'QRCODE_UPDATED', 'LOGOUT_INSTANCE']
        }
      });
    }
    channel.status = 'created';
    queue.status = 'awaiting_qr';
    queue.session = 'Aguardando QR';
    channel.updatedAt = queue.updatedAt = now();
    await writeDb(db);
    emit('queue', queue);
    res.json({ ok: true, queue, channel, result });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, details: err.details || null });
  }
});

app.get('/api/wamd/instances/:queueId/qr', async (req, res) => {
  const db = await readDb();
  const queue = db.queues.find(q => q.id === req.params.queueId);
  if (!queue) return res.status(404).json({ error: 'Fila não encontrada.' });
  const channel = db.channels.find(c => c.queueId === queue.id);
  if (!channel) return res.status(404).json({ error: 'Canal da fila não encontrado.' });
  try {
    const result = USE_MOCK ? makeMockQr(channel.instanceName) : await evolutionFetch('GET', `/instance/connect/${encodeURIComponent(channel.instanceName)}`);
    queue.status = 'awaiting_qr';
    queue.session = 'Aguardando QR';
    channel.status = 'awaiting_qr';
    channel.lastQrAt = now();
    queue.updatedAt = channel.updatedAt = now();
    await writeDb(db);
    emit('queue', queue);
    res.json({ ok: true, queue, channel, qr: result });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, details: err.details || null });
  }
});

app.get('/api/wamd/instances/:queueId/status', async (req, res) => {
  const db = await readDb();
  const queue = db.queues.find(q => q.id === req.params.queueId);
  if (!queue) return res.status(404).json({ error: 'Fila não encontrada.' });
  const channel = db.channels.find(c => c.queueId === queue.id);
  if (!channel) return res.status(404).json({ error: 'Canal da fila não encontrado.' });
  try {
    let result;
    if (USE_MOCK) {
      result = { instance: { instanceName: channel.instanceName, state: channel.status === 'connected' ? 'open' : channel.status } };
    } else {
      result = await evolutionFetch('GET', `/instance/connectionState/${encodeURIComponent(channel.instanceName)}`);
    }

    const state = String(result?.instance?.state || result?.state || result?.connectionState || '').toLowerCase();
    const connected = ['open', 'connected', 'connect', 'online'].includes(state);
    let details = null;
    let detectedNumber = cleanWhatsNumber(extractNumberFromAny(result));
    if (connected && !detectedNumber) {
      details = await fetchEvolutionInstanceDetails(channel.instanceName);
      detectedNumber = cleanWhatsNumber(extractNumberFromAny(details));
    }
    if (connected) {
      queue.status = 'connected';
      queue.session = 'Conectada';
      channel.status = 'connected';
      if (detectedNumber) {
        queue.number = detectedNumber;
        channel.number = detectedNumber;
      }
    } else if (['close', 'closed', 'disconnected', 'logout'].includes(state)) {
      queue.status = 'disconnected';
      queue.session = 'Desconectada';
      channel.status = 'disconnected';
    }
    queue.updatedAt = channel.updatedAt = now();
    await writeDb(db);
    if (connected) emit('queue', queue);
    res.json({ ok: true, connected, number: queue.number || channel.number || detectedNumber || '', queue, channel, result, details });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, details: err.details || null });
  }
});

app.post('/api/wamd/instances/:queueId/mock-connect', async (req, res) => {
  const db = await readDb();
  const queue = db.queues.find(q => q.id === req.params.queueId);
  if (!queue) return res.status(404).json({ error: 'Fila não encontrada.' });
  const channel = db.channels.find(c => c.queueId === queue.id);
  if (!channel) return res.status(404).json({ error: 'Canal da fila não encontrado.' });
  const number = req.body?.number || '5517999990001';
  queue.status = 'connected';
  queue.session = 'Conectada';
  queue.number = number;
  channel.status = 'connected';
  channel.number = number;
  queue.updatedAt = channel.updatedAt = now();
  await writeDb(db);
  emit('queue', queue);
  res.json({ ok: true, queue, channel });
});

app.post('/api/wamd/instances/:queueId/disconnect', async (req, res) => {
  const db = await readDb();
  const queue = db.queues.find(q => q.id === req.params.queueId);
  if (!queue) return res.status(404).json({ error: 'Fila não encontrada.' });
  const channel = db.channels.find(c => c.queueId === queue.id);
  if (!channel) return res.status(404).json({ error: 'Canal da fila não encontrado.' });
  try {
    let result = { ok: true, mode: 'mock' };
    if (!USE_MOCK) result = await evolutionFetch('DELETE', `/instance/logout/${encodeURIComponent(channel.instanceName)}`);
    queue.status = 'disconnected';
    queue.session = 'Desconectada';
    channel.status = 'disconnected';
    queue.updatedAt = channel.updatedAt = now();
    await writeDb(db);
    emit('queue', queue);
    res.json({ ok: true, queue, channel, result });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, details: err.details || null });
  }
});

app.post('/api/wamd/instances/:queueId/send-text', async (req, res) => {
  const { number, text } = req.body || {};
  if (!number || !text) return res.status(400).json({ error: 'Informe número e mensagem.' });
  const db = await readDb();
  const queue = db.queues.find(q => q.id === req.params.queueId);
  if (!queue) return res.status(404).json({ error: 'Fila não encontrada.' });
  const channel = db.channels.find(c => c.queueId === queue.id);
  if (!channel) return res.status(404).json({ error: 'Canal da fila não encontrado.' });
  if (queue.status !== 'connected' && !USE_MOCK) return res.status(409).json({ error: 'A fila ainda não está conectada.' });
  try {
    let result = { ok: true, mode: 'mock' };
    if (!USE_MOCK) {
      result = await evolutionFetch('POST', `/message/sendText/${encodeURIComponent(channel.instanceName)}`, { number, text });
    }
    const saved = await upsertConversationFromMessage({
      instanceName: channel.instanceName,
      number,
      pushName: number,
      messageText: text,
      direction: 'out',
      raw: result
    });
    res.json({ ok: true, result, ...saved });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, details: err.details || null });
  }
});

app.post('/api/wamd/instances/:queueId/mock-incoming', async (req, res) => {
  const { number = '5517997318292', name = 'Cliente teste', text = 'Olá, preciso de atendimento.' } = req.body || {};
  const db = await readDb();
  const queue = db.queues.find(q => q.id === req.params.queueId);
  if (!queue) return res.status(404).json({ error: 'Fila não encontrada.' });
  const channel = db.channels.find(c => c.queueId === queue.id);
  const saved = await upsertConversationFromMessage({ instanceName: channel.instanceName, number, pushName: name, messageText: text, direction: 'in', raw: { mock: true } });
  res.json({ ok: true, ...saved });
});

app.post('/api/webhooks/evolution', async (req, res) => {
  try {
    const event = String(req.body?.event || '').toLowerCase();
    const instanceName = req.body?.instance || req.body?.instanceName || req.body?.data?.instance || req.body?.sender || '';

    if (event.includes('qrcode')) {
      const db = await readDb();
      const channel = db.channels.find(c => c.instanceName === instanceName);
      if (channel) {
        channel.lastQr = req.body?.data?.qrcode || req.body?.qrcode || null;
        channel.status = 'awaiting_qr';
        const queue = db.queues.find(q => q.id === channel.queueId);
        if (queue) { queue.status = 'awaiting_qr'; queue.session = 'Aguardando QR'; queue.updatedAt = now(); }
        channel.updatedAt = now();
        await writeDb(db);
        emit('queue', queue);
        emit('qr', { instanceName, qrcode: channel.lastQr });
      }
      return res.json({ ok: true, event: 'qrcode.updated' });
    }

    if (event.includes('connection') || event.includes('logout') || event.includes('status')) {
      const state = extractConnectionState(req.body);
      const connected = ['open', 'connected', 'connect', 'online'].includes(state);
      const disconnected = ['close', 'closed', 'disconnected', 'logout'].includes(state) || event.includes('logout');
      if (instanceName && (connected || disconnected)) {
        const updated = await updateQueueConnectionByInstance(instanceName, {
          connected,
          number: extractNumberFromAny(req.body),
          raw: req.body,
          sessionLabel: connected ? 'Conectada via QR' : 'Desconectada'
        });
        return res.json({ ok: true, event: 'connection.update', state, connected, updated });
      }
    }

    const parsed = parseEvolutionWebhook(req.body);
    if (!parsed.instanceName || !parsed.number) {
      emit('webhook_raw', req.body);
      return res.json({ ok: true, ignored: true, reason: 'payload sem instância/número reconhecido' });
    }
    const saved = await upsertConversationFromMessage({
      instanceName: parsed.instanceName,
      remoteJid: parsed.remoteJid,
      number: parsed.number,
      pushName: parsed.pushName,
      messageText: parsed.text,
      direction: parsed.fromMe ? 'out' : 'in',
      raw: req.body
    });
    res.json({ ok: true, parsed, ...saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/reset', async (_req, res) => {
  await writeDb({ queues: [], channels: [], conversations: [], messages: [] });
  emit('reset', { ok: true });
  res.json({ ok: true });
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Sulnet BotDesk WAMD backend v16 Render rodando em http://localhost:${PORT}`);
  console.log(`Modo: ${USE_MOCK ? 'MOCK' : 'EVOLUTION REAL'} | Evolution: ${EVOLUTION_BASE_URL}`);
});
