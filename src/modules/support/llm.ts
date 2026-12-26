import { z } from 'zod';

/**
 * One part of a message. Unknown fields are kept, because Gemini wants its own parts back
 * unchanged, including the "thoughtSignature" it adds to them.
 */
const partSchema = z.looseObject({
  text: z.string().optional(),
  functionCall: z
    .looseObject({
      id: z.string().optional(),
      name: z.string(),
      args: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  functionResponse: z
    .object({
      id: z.string().optional(),
      name: z.string(),
      response: z.record(z.string(), z.unknown()),
    })
    .optional(),
});
export interface Message {
  role: 'user' | 'model';
  parts: z.infer<typeof partSchema>[];
}

export interface Tool {
  name: string;
  description: string;
  parameters: object;
}

export interface LlmRequest {
  instructions: string;
  tools: Tool[];
  messages: Message[];
  /** Makes the model call a tool instead of answering from nothing. */
  mustUseTool: boolean;
  signal: AbortSignal;
}

/** Tests use a fake one. */
export interface Llm {
  reply: (request: LlmRequest) => Promise<Message>;
}

export class LlmError extends Error {
  override readonly name = 'LlmError';

  constructor(
    message: string,
    readonly rateLimited = false,
  ) {
    super(message);
  }
}

const responseSchema = z.object({
  candidates: z
    .array(z.object({ content: z.object({ parts: z.array(partSchema).default([]) }).optional() }))
    .min(1),
});

/** https://ai.google.dev/api/generate-content */
export class Gemini implements Llm {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly baseUrl = 'https://generativelanguage.googleapis.com',
  ) {}

  async reply({ instructions, tools, messages, mustUseTool, signal }: LlmRequest) {
    const response = await fetch(`${this.baseUrl}/v1beta/models/${this.model}:generateContent`, {
      method: 'POST',
      // In a header, never in the URL, because URLs end up in logs.
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: instructions }] },
        tools: [{ functionDeclarations: tools }],
        toolConfig: { functionCallingConfig: { mode: mustUseTool ? 'ANY' : 'AUTO' } },
        generationConfig: { maxOutputTokens: 1024 },
        contents: messages,
      }),
      signal,
    });
    if (!response.ok) {
      // Only the status. The body could repeat what we sent.
      await response.body?.cancel();
      throw new LlmError(`Gemini answered ${response.status}`, response.status === 429);
    }
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) throw new LlmError('Gemini sent an answer in an unknown format');
    const parts = parsed.data.candidates[0]?.content?.parts ?? [];
    return { role: 'model' as const, parts };
  }
}
