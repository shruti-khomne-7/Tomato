import { z } from 'zod';

export const paymentEventSchema = z
  .object({
    id: z.string().min(1).max(255).describe('Unique per event. A repeat changes nothing'),
    type: z.string().min(1).max(100),
    data: z.object({
      order_id: z.uuid(),
      amount: z.number().describe('In rupees. Must equal the order total'),
    }),
  })
  .meta({
    examples: [
      {
        id: 'evt_1001',
        type: 'payment.succeeded',
        data: { order_id: '0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11', amount: 209 },
      },
    ],
  });
export type PaymentEvent = z.infer<typeof paymentEventSchema>;

export const webhookHeadersSchema = z.looseObject({
  'x-signature': z
    .string()
    .describe('t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>'),
});

export const webhookResultSchema = z.object({
  event_id: z.string(),
  result: z
    .enum(['applied', 'duplicate', 'ignored'])
    .describe('ignored: another type of event, or the order was already paid'),
});
export type WebhookResult = z.infer<typeof webhookResultSchema>['result'];
