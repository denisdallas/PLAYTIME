import { PERSONA_REGISTRY, getPersona } from '@/src/lib/agents/persona-registry';
import { assembleSystemPrompt } from '@/src/lib/ai/prompt-builder';
import { openProviderStream } from '@/src/lib/ai/provider-router';
import { dbService } from '@/src/lib/database/client';
import { createArtifactFromBlock, extractCodeBlocksFromMarkdown } from '@/src/lib/services/artifact-service';
import { chatRequestSchema } from '@/src/lib/validation';
import { Conversation, Message } from '@/src/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const parsed = chatRequestSchema.safeParse(await req.json());
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message || 'Validation error' },
        { status: 400 }
      );
    }

    const { conversationId, userMessage, selectedAgentPersonaId } = parsed.data;
    const persona = getPersona(selectedAgentPersonaId);

    let conversation = await dbService.getConversation(conversationId);
    if (!conversation) {
      conversation = {
        id: conversationId,
        title: userMessage.slice(0, 48) || `Session with ${PERSONA_REGISTRY[persona.id].name.split(' ')[0]}`,
        agentId: persona.id,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await dbService.saveConversation(conversation);
    }

    const previousMessages = await dbService.getMessages(conversationId);
    const userMessageRecord: Message = {
      id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      conversationId,
      role: 'user',
      content: userMessage,
      createdAt: new Date().toISOString(),
    };
    await dbService.saveMessage(userMessageRecord);

    const enabledContexts = (await dbService.getContexts()).filter((context) => context.enabled);
    const systemPrompt = assembleSystemPrompt({ persona, enabledContexts });
    const recentHistory = previousMessages.slice(-20).map((message) => ({
      role: message.role === 'assistant' ? 'assistant' as const : 'user' as const,
      content: message.content,
    }));
    recentHistory.push({ role: 'user', content: userMessage });

    const providerStream = await openProviderStream({
      systemPrompt,
      messages: recentHistory,
    });

    const encoder = new TextEncoder();
    const assistantMessageId = `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    let accumulatedContent = '';
    const startedAt = Date.now();

    const readable = new ReadableStream({
      async start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({
          type: 'start',
          conversationId,
          messageId: assistantMessageId,
          agentId: persona.id,
        })}\n\n`));

        try {
          for await (const delta of providerStream.chunks) {
            accumulatedContent += delta;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({
              type: 'content',
              delta,
            })}\n\n`));
          }

          const extractedArtifactIds: string[] = [];
          for (const block of extractCodeBlocksFromMarkdown(accumulatedContent)) {
            const artifact = await createArtifactFromBlock(conversationId, persona.id, block);
            extractedArtifactIds.push(artifact.id);
          }

          const assistantMessage: Message = {
            id: assistantMessageId,
            conversationId,
            role: 'assistant',
            content: accumulatedContent,
            createdAt: new Date().toISOString(),
            metadata: {
              agentId: persona.id,
              durationMs: Date.now() - startedAt,
              extractedArtifacts: extractedArtifactIds,
              interrupted: false,
            },
          };
          await dbService.saveMessage(assistantMessage);

          controller.enqueue(encoder.encode(`data: ${JSON.stringify({
            type: 'completion',
            messageId: assistantMessageId,
            content: accumulatedContent,
            metadata: assistantMessage.metadata,
          })}\n\n`));
        } catch (error) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({
            type: 'error',
            error: error instanceof Error ? error.message : 'Model provider streaming error',
          })}\n\n`));
        } finally {
          controller.close();
        }
      },
    });

    return new Response(readable, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Internal Server Error' },
      { status: 500 }
    );
  }
}
