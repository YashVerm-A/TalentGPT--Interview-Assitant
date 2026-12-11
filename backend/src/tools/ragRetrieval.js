/**
 * Tool 1 — rag_retrieval
 * Semantic search over the authenticated user's resume. The actual vector
 * search lives behind ctx.rag (Python FAISS service or JS fallback).
 */
import { z } from 'zod';
import { truncate } from '../utils/text.js';

export const ragRetrievalTool = {
  name: 'rag_retrieval',
  description:
    "Search the user's uploaded resume using cosine similarity over TF-IDF vectors. Use this before making any claim about the user's experience, projects, skills or achievements.",
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to look for in the resume.' },
      top_k: {
        type: 'integer',
        minimum: 1,
        maximum: 10,
        description: 'Number of chunks to return (default 4).'
      }
    },
    required: ['query']
  },
  schema: z.object({
    query: z.string().min(1).max(2000),
    top_k: z.number().int().min(1).max(10).default(4)
  }),
  async execute({ query, top_k }, ctx) {
    const result = await ctx.rag.search(ctx.userId, query, top_k);
    const chunks = (result.chunks || []).map((chunk) => ({
      chunk_index: chunk.index ?? chunk.chunk_index ?? null,
      score: Math.round((chunk.score ?? 0) * 10000) / 10000,
      text: truncate(chunk.text ?? '', 1600)
    }));
    return {
      query,
      backend: result.backend || 'unknown',
      count: chunks.length,
      chunks,
      note:
        chunks.length === 0
          ? 'No resume content matched. The user may not have uploaded a resume yet.'
          : undefined
    };
  }
};
