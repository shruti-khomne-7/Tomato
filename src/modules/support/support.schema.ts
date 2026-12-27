import { z } from 'zod';
import { orderStatusSchema } from '../orders/orders.schema.js';
import { DELAY_REASONS } from './delay.js';

const questionSchema = z.string().trim().min(1).max(500);
const EXAMPLE_ID = '0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11';

export const askSchema = z
  .object({
    question: questionSchema.optional(),
    message: questionSchema.optional().describe('Another name for question'),
    order_id: z
      .uuid()
      .optional()
      .describe('Defaults to your latest order. May also be called orderId'),
    // Ignoring this name would quietly answer about another order.
    orderId: z.uuid().optional().describe('Another name for order_id'),
  })
  .refine((body) => (body.question ?? body.message) !== undefined, {
    path: ['question'],
    error: 'is required',
  })
  .refine(({ order_id, orderId }) => !order_id || !orderId || order_id === orderId, {
    path: ['orderId'],
    error: 'must be the same as order_id when both are sent',
  })
  .meta({
    examples: [
      { question: 'Where is my order?' },
      { question: 'Why is it late?', order_id: EXAMPLE_ID },
    ],
  });

export const answerSchema = z
  .object({
    answer: z.string(),
    order_id: z.uuid().nullable().describe('Null when you have no orders'),
    status: orderStatusSchema.nullable(),
    eta_minutes: z.int().nullable(),
    eta_at: z.iso.datetime().nullable(),
    delay_reason: z.enum(DELAY_REASONS).nullable(),
    late_minutes: z.int().nullable(),
    source: z.enum(['ai', 'template']).describe('Who wrote the answer. The facts never come from AI'),
  })
  .meta({
    examples: [
      {
        answer: 'Your order is on the way. It should arrive in about 7 minutes.',
        order_id: EXAMPLE_ID,
        status: 'PICKED_UP',
        eta_minutes: 7,
        eta_at: '2026-12-26T09:06:55.000Z',
        delay_reason: 'NOT_LATE',
        late_minutes: 0,
        source: 'ai',
      },
    ],
  });

const lateReasonSchema = z.enum(DELAY_REASONS).exclude(['NOT_LATE']);

export const lateOrdersSchema = z
  .object({
    total: z.int(),
    counts: z.record(lateReasonSchema, z.int()),
    orders: z.array(
      z.object({
        order_id: z.uuid(),
        status: orderStatusSchema,
        reason: lateReasonSchema,
        late_minutes: z.int(),
        promised_at: z.iso.datetime(),
        eta_at: z.iso.datetime().nullable(),
      }),
    ),
  })
  .meta({
    examples: [
      {
        total: 1,
        counts: {
          PAYMENT_PENDING: 0,
          RESTAURANT_SLOW_TO_ACCEPT: 0,
          KITCHEN_SLOW: 1,
          NO_RIDER_FOUND: 0,
          RIDER_OFFLINE: 0,
          RIDER_SLOW: 0,
        },
        orders: [
          {
            order_id: EXAMPLE_ID,
            status: 'ACCEPTED',
            reason: 'KITCHEN_SLOW',
            late_minutes: 12,
            promised_at: '2026-12-26T08:40:00.000Z',
            eta_at: '2026-12-26T08:52:00.000Z',
          },
        ],
      },
    ],
  });
