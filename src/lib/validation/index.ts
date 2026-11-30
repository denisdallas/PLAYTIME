import { z } from 'zod';

export const chatRequestSchema = z.object({
  conversationId: z.string().min(1, 'conversationId is required'),
  userMessage: z.string().min(1, 'userMessage cannot be empty').max(50000, 'userMessage exceeds limit of 50,000 characters'),
  selectedAgentPersonaId: z.enum(['secops', 'coder', 'data-pm', 'writer', 'researcher', 'lilly']),
  globalWorkspaceContext: z.array(z.any()).optional(),
  temperature: z.number().min(0).max(2).optional(),
});

export const createConversationSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  agentId: z.enum(['secops', 'coder', 'data-pm', 'writer', 'researcher', 'lilly']),
});

export const updateConversationSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  agentId: z.enum(['secops', 'coder', 'data-pm', 'writer', 'researcher', 'lilly']).optional(),
});

export const workspaceContextSchema = z.object({
  id: z.string().optional(),
  category: z.enum([
    'Project Information',
    'Technology Stack',
    'Architecture',
    'Database',
    'Cybersecurity',
    'Infrastructure',
    'Development Rules',
    'General Instructions',
  ]),
  title: z.string().min(1, 'Title is required').max(200),
  content: z.string().min(1, 'Content cannot be empty').max(20000),
  enabled: z.boolean().default(true),
});

export const artifactSchema = z.object({
  id: z.string().optional(),
  conversationId: z.string().min(1),
  agentId: z.enum(['secops', 'coder', 'data-pm', 'writer', 'researcher', 'lilly']),
  title: z.string().min(1, 'Title is required').max(200),
  fileName: z.string().min(1, 'File name is required').max(150),
  fileType: z.string().min(1),
  mimeType: z.string().min(1),
  content: z.string(),
});

export const lillyExecutionRequestSchema = z.object({
  title: z.string().trim().min(3).max(200),
  goal: z.string().trim().min(10).max(5000),
  targets: z.array(z.string().trim().min(1).max(253)).min(1).max(25),
  authorizationRef: z.string().trim().min(5).max(500),
  humanAuthorized: z.literal(true),
  timeoutSeconds: z.number().int().min(60).max(3600),
});

export const lillyExecutionApprovalSchema = z.object({
  approvedBy: z.string().trim().min(2).max(200),
  confirmation: z.literal('I AUTHORIZE THIS APPROVED ASSESSMENT'),
});
