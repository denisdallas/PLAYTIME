import dotenv from 'dotenv';
dotenv.config();

import express, { Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createServer as createViteServer } from 'vite';
import {
  chatRequestSchema,
  createConversationSchema,
  updateConversationSchema,
  workspaceContextSchema,
  artifactSchema,
  lillyExecutionRequestSchema,
  lillyExecutionApprovalSchema,
} from './src/lib/validation/index.ts';
import { PERSONA_REGISTRY, getPersona } from './src/lib/agents/persona-registry.ts';
import { assembleSystemPrompt } from './src/lib/ai/prompt-builder.ts';
import { getProviderStatus, openProviderStream } from './src/lib/ai/provider-router.ts';
import { dbService, initDatabaseConnection } from './src/lib/database/client.ts';
import { extractCodeBlocksFromMarkdown, createArtifactFromBlock } from './src/lib/services/artifact-service.ts';
import { Message, Conversation } from './src/types/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const port = parseInt(process.env.PORT || '3000', 10);

  app.use(express.json({ limit: '10mb' }));

  // Initialize database connection
  await initDatabaseConnection();

  // ----------------------------------------------------
  // SYSTEM STATUS ENDPOINT
  // ----------------------------------------------------
  app.get('/api/status', async (_req: Request, res: Response) => {
    const dbStatus = dbService.getStatus();
    res.json({
      database: dbStatus,
      providers: getProviderStatus(),
      personas: Object.keys(PERSONA_REGISTRY),
      timestamp: new Date().toISOString(),
    });
  });

  // ----------------------------------------------------
  // LILLY SIDECAR PROXY
  // Lilly remains a separate process/service. This adapter exposes only
  // bounded read-only reporting surfaces to the PLAYTIME UI.
  // ----------------------------------------------------
  const lillyUrl = (process.env.LILLY_URL || '').trim();
  const lillyToken = (process.env.LILLY_TOKEN || '').trim();

  const proxyLillyRead = async (req: Request, res: Response, sidecarPath: string) => {
    if (!lillyUrl) {
      return res.status(503).json({ error: 'Lilly is not configured. Set LILLY_URL.' });
    }

    try {
      const upstreamUrl = new URL(sidecarPath, lillyUrl);
      req.url.split('?')[1]?.split('&').forEach((part) => {
        const [key, value] = part.split('=');
        if (key && value) upstreamUrl.searchParams.set(key, decodeURIComponent(value));
      });

      const upstream = await fetch(upstreamUrl, {
        headers: lillyToken ? { Authorization: `Bearer ${lillyToken}` } : {},
        signal: AbortSignal.timeout(15000),
      });
      const contentType = upstream.headers.get('content-type') || 'application/json';
      res.status(upstream.status);
      res.setHeader('Content-Type', contentType);
      res.send(Buffer.from(await upstream.arrayBuffer()));
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Lilly sidecar is unavailable' });
    }
  };

  app.get('/api/lilly/status', (req, res) => proxyLillyRead(req, res, '/api/health'));
  app.get('/api/lilly/tasks', (req, res) => proxyLillyRead(req, res, '/api/tasks'));
  app.get('/api/lilly/findings', (req, res) => proxyLillyRead(req, res, '/api/exploration/findings'));
  app.get('/api/lilly/assets', (req, res) => proxyLillyRead(req, res, '/api/assets'));

  type LillyExecutionRequest = {
    id: string;
    title: string;
    goal: string;
    targets: string[];
    authorizationRef: string;
    timeoutSeconds: number;
    requestedAt: string;
    expiresAt: string;
  };
  const lillyExecutionRequests = new Map<string, LillyExecutionRequest>();

  const authorizedTargets = (process.env.LILLY_AUTHORIZED_TARGETS || '')
    .split(',')
    .map((target) => target.trim().toLowerCase())
    .filter(Boolean);

  const targetIsAuthorized = (target: string) => {
    const normalized = target.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    return authorizedTargets.some((authorized) => {
      if (authorized.startsWith('*.')) {
        const suffix = authorized.slice(1);
        return normalized.endsWith(suffix) && normalized !== suffix.slice(1);
      }
      return normalized === authorized;
    });
  };

  app.post('/api/lilly/executions/request', async (req: Request, res: Response) => {
    const parsed = lillyExecutionRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid execution request' });
    }
    if (process.env.LILLY_EXECUTION_ENABLED !== 'true') {
      return res.status(403).json({ error: 'Lilly execution is disabled. Set LILLY_EXECUTION_ENABLED=true only for an authorized environment.' });
    }
    if (!lillyUrl) {
      return res.status(503).json({ error: 'Lilly is not configured. Set LILLY_URL.' });
    }

    const unauthorized = parsed.data.targets.filter((target) => !targetIsAuthorized(target));
    if (authorizedTargets.length === 0) {
      return res.status(403).json({ error: 'No Lilly execution targets are authorized. Set LILLY_AUTHORIZED_TARGETS.' });
    }
    if (unauthorized.length > 0) {
      return res.status(403).json({ error: `Targets outside written authorization: ${unauthorized.join(', ')}` });
    }

    const now = Date.now();
    const requestRecord: LillyExecutionRequest = {
      id: randomUUID(),
      title: parsed.data.title,
      goal: parsed.data.goal,
      targets: parsed.data.targets,
      authorizationRef: parsed.data.authorizationRef,
      timeoutSeconds: parsed.data.timeoutSeconds,
      requestedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 15 * 60 * 1000).toISOString(),
    };
    lillyExecutionRequests.set(requestRecord.id, requestRecord);
    res.status(201).json({
      id: requestRecord.id,
      status: 'pending_human_approval',
      expiresAt: requestRecord.expiresAt,
      targets: requestRecord.targets,
    });
  });

  app.post('/api/lilly/executions/:id/approve', async (req: Request, res: Response) => {
    const parsed = lillyExecutionApprovalSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid approval' });
    }
    if (process.env.LILLY_EXECUTION_ENABLED !== 'true') {
      return res.status(403).json({ error: 'Lilly execution is disabled.' });
    }

    const requestRecord = lillyExecutionRequests.get(req.params.id);
    if (!requestRecord) {
      return res.status(404).json({ error: 'Execution request not found or already resolved.' });
    }
    if (Date.now() > Date.parse(requestRecord.expiresAt)) {
      lillyExecutionRequests.delete(requestRecord.id);
      return res.status(410).json({ error: 'Execution approval expired.' });
    }

    lillyExecutionRequests.delete(requestRecord.id);
    try {
      const upstreamUrl = new URL('/api/tasks', lillyUrl);
      const upstream = await fetch(upstreamUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(lillyToken ? { Authorization: `Bearer ${lillyToken}` } : {}),
        },
        body: JSON.stringify({
          name: requestRecord.title,
          description: `Human-authorized Lilly assessment. Authorization: ${requestRecord.authorizationRef}. Approved by: ${parsed.data.approvedBy}. Targets: ${requestRecord.targets.join(', ')}`,
          goal: requestRecord.goal,
          timeout_seconds: requestRecord.timeoutSeconds,
          plan_heartbeat_seconds: 600,
          seed_first_intent: true,
          coverage_enabled: true,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const payload = await upstream.text();
      res.status(upstream.status);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
      res.send(payload);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Lilly sidecar execution request failed' });
    }
  });

  // ----------------------------------------------------
  // CONVERSATIONS ENDPOINTS
  // ----------------------------------------------------
  app.get('/api/conversations', async (_req: Request, res: Response) => {
    try {
      const convs = await dbService.getConversations();
      // Attach message count
      const withCounts = await Promise.all(
        convs.map(async (c) => {
          const msgs = await dbService.getMessages(c.id);
          return {
            ...c,
            messageCount: msgs.length,
          };
        })
      );
      res.json(withCounts);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to fetch conversations' });
    }
  });

  app.post('/api/conversations', async (req: Request, res: Response) => {
    try {
      const parsed = createConversationSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid conversation payload' });
      }

      const id = `conv-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      const persona = getPersona(parsed.data.agentId);
      const title = parsed.data.title || `Investigation with ${persona.name.split(' ')[0]}`;
      const now = new Date().toISOString();

      const newConv: Conversation = {
        id,
        title,
        agentId: parsed.data.agentId,
        createdAt: now,
        updatedAt: now,
      };

      await dbService.saveConversation(newConv);
      res.status(201).json(newConv);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to create conversation' });
    }
  });

  app.get('/api/conversations/:id', async (req: Request, res: Response) => {
    try {
      const conv = await dbService.getConversation(req.params.id);
      if (!conv) {
        return res.status(404).json({ error: 'Conversation not found' });
      }
      const messages = await dbService.getMessages(conv.id);
      res.json({ conversation: conv, messages });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to fetch conversation' });
    }
  });

  app.patch('/api/conversations/:id', async (req: Request, res: Response) => {
    try {
      const parsed = updateConversationSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message });
      }

      const conv = await dbService.getConversation(req.params.id);
      if (!conv) {
        return res.status(404).json({ error: 'Conversation not found' });
      }

      if (parsed.data.title) conv.title = parsed.data.title;
      if (parsed.data.agentId) conv.agentId = parsed.data.agentId;

      await dbService.saveConversation(conv);
      res.json(conv);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update conversation' });
    }
  });

  app.delete('/api/conversations/:id', async (req: Request, res: Response) => {
    try {
      const deleted = await dbService.deleteConversation(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: 'Conversation not found' });
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to delete conversation' });
    }
  });

  // ----------------------------------------------------
  // WORKSPACE CONTEXT ENDPOINTS
  // ----------------------------------------------------
  app.get('/api/context', async (_req: Request, res: Response) => {
    try {
      const contexts = await dbService.getContexts();
      res.json(contexts);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to fetch context' });
    }
  });

  app.post('/api/context', async (req: Request, res: Response) => {
    try {
      const parsed = workspaceContextSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid context payload' });
      }

      const now = new Date().toISOString();
      const item = {
        id: parsed.data.id || `ctx-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        category: parsed.data.category,
        title: parsed.data.title,
        content: parsed.data.content,
        enabled: parsed.data.enabled,
        createdAt: now,
        updatedAt: now,
      };

      const saved = await dbService.saveContext(item);
      res.status(201).json(saved);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to save context' });
    }
  });

  app.delete('/api/context/:id', async (req: Request, res: Response) => {
    try {
      const deleted = await dbService.deleteContext(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: 'Context entry not found' });
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to delete context' });
    }
  });

  // ----------------------------------------------------
  // ARTIFACTS ENDPOINTS
  // ----------------------------------------------------
  app.get('/api/artifacts', async (req: Request, res: Response) => {
    try {
      const convId = typeof req.query.conversationId === 'string' ? req.query.conversationId : undefined;
      const artifacts = await dbService.getArtifacts(convId);
      res.json(artifacts);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to fetch artifacts' });
    }
  });

  app.get('/api/artifacts/:id', async (req: Request, res: Response) => {
    try {
      const artifact = await dbService.getArtifact(req.params.id);
      if (!artifact) {
        return res.status(404).json({ error: 'Artifact not found' });
      }
      res.json(artifact);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to fetch artifact' });
    }
  });

  app.post('/api/artifacts', async (req: Request, res: Response) => {
    try {
      const parsed = artifactSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid artifact payload' });
      }

      const now = new Date().toISOString();
      const artifact = {
        id: parsed.data.id || `art-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        conversationId: parsed.data.conversationId,
        agentId: parsed.data.agentId,
        title: parsed.data.title,
        fileName: parsed.data.fileName,
        fileType: parsed.data.fileType,
        mimeType: parsed.data.mimeType,
        content: parsed.data.content,
        createdAt: now,
        updatedAt: now,
      };

      const saved = await dbService.saveArtifact(artifact);
      res.status(201).json(saved);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to save artifact' });
    }
  });

  app.delete('/api/artifacts/:id', async (req: Request, res: Response) => {
    try {
      const deleted = await dbService.deleteArtifact(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: 'Artifact not found' });
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to delete artifact' });
    }
  });

  // ----------------------------------------------------
  // STREAMING CHAT ROUTE (SSE)
  // ----------------------------------------------------
  app.post('/api/chat', async (req: Request, res: Response) => {
    // 1. Zod request validation
    const parsed = chatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Validation error',
      });
    }

    const { conversationId, userMessage, selectedAgentPersonaId } = parsed.data;

    // 2. Resolve persona from server registry
    let persona;
    try {
      persona = getPersona(selectedAgentPersonaId);
    } catch (err: any) {
      return res.status(400).json({ error: err.message });
    }

    // 3. Load or create conversation
    let conv = await dbService.getConversation(conversationId);
    if (!conv) {
      conv = {
        id: conversationId,
        title: userMessage.slice(0, 48) || `Investigation with ${persona.name.split(' ')[0]}`,
        agentId: selectedAgentPersonaId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await dbService.saveConversation(conv);
    }

    // 4. Load prior messages & append user message
    const previousMessages = await dbService.getMessages(conversationId);
    const userMsgRecord: Message = {
      id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      conversationId,
      role: 'user',
      content: userMessage,
      createdAt: new Date().toISOString(),
    };
    await dbService.saveMessage(userMsgRecord);

    // 5. Retrieve active workspace context
    const allContexts = await dbService.getContexts();
    const activeContexts = allContexts.filter((c) => c.enabled);

    // 6. Assemble strict prompt
    const systemPrompt = assembleSystemPrompt({
      persona,
      enabledContexts: activeContexts,
    });

    // 7. Prepare SSE response headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (eventData: Record<string, any>) => {
      res.write(`data: ${JSON.stringify(eventData)}\n\n`);
    };

    const assistantMsgId = `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    sendEvent({
      type: 'start',
      conversationId,
      messageId: assistantMsgId,
      agentId: persona.id,
    });

    let clientDisconnected = false;
    req.on('close', () => {
      clientDisconnected = true;
    });

    let accumulatedContent = '';
    const startTime = Date.now();

    try {
      const recentHistory = previousMessages.slice(-20).map((message) => ({
        role: message.role === 'assistant' ? 'assistant' as const : 'user' as const,
        content: message.content,
      }));
      recentHistory.push({ role: 'user', content: userMessage });

      // The router probes the first token before returning, so recoverable provider
      // failures happen before any bytes are committed to the client.
      const providerStream = await openProviderStream({
        systemPrompt,
        messages: recentHistory,
      });
      sendEvent({ type: 'provider', ...providerStream.selection });

      for await (const textDelta of providerStream.chunks) {
        if (clientDisconnected) break;
        accumulatedContent += textDelta;
        sendEvent({
          type: 'content',
          delta: textDelta,
        });
      }

      const durationMs = Date.now() - startTime;

      // Extract code blocks automatically for artifact suggestion
      const extractedBlocks = extractCodeBlocksFromMarkdown(accumulatedContent);
      const extractedArtifactIds: string[] = [];

      // Auto-promote significant standalone code blocks
      for (const block of extractedBlocks) {
        const art = await createArtifactFromBlock(conversationId, persona.id, block);
        extractedArtifactIds.push(art.id);
      }

      // Persist assistant message
      const assistantMsg: Message = {
        id: assistantMsgId,
        conversationId,
        role: 'assistant',
        content: accumulatedContent,
        createdAt: new Date().toISOString(),
        metadata: {
          agentId: persona.id,
          durationMs,
          extractedArtifacts: extractedArtifactIds,
          interrupted: clientDisconnected,
        },
      };

      await dbService.saveMessage(assistantMsg);

      if (!clientDisconnected) {
        sendEvent({
          type: 'completion',
          messageId: assistantMsgId,
          content: accumulatedContent,
          metadata: assistantMsg.metadata,
        });
      }
    } catch (err: any) {
      console.error('[PLAYTIME Chat Error]', err);
      const errorMessage = err?.message || 'Model provider streaming error';

      if (accumulatedContent) {
        // Save partial response
        const partialMsg: Message = {
          id: assistantMsgId,
          conversationId,
          role: 'assistant',
          content: accumulatedContent,
          createdAt: new Date().toISOString(),
          metadata: {
            agentId: persona.id,
            interrupted: true,
          },
        };
        await dbService.saveMessage(partialMsg);
      }

      if (!clientDisconnected) {
        sendEvent({
          type: 'error',
          error: errorMessage,
        });
      }
    } finally {
      res.end();
    }
  });

  // ----------------------------------------------------
  // VITE DEV MIDDLEWARE / STATIC ASSETS
  // ----------------------------------------------------
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`[PLAYTIME] Running on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup failure:', err);
  process.exit(1);
});
