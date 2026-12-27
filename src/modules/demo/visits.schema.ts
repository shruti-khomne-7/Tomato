import { z } from 'zod';
import { locationSchema } from '../../shared/location.js';
import { orderStatusSchema } from '../orders/orders.schema.js';
import { RESTAURANTS_AT } from './town.js';

const personSchema = z.object({ id: z.uuid(), token: z.string() });

export const castSchema = z.object({
  customer: personSchema,
  restaurant: personSchema.describe('The first of the restaurants'),
  restaurants: z.array(personSchema.extend({ location: locationSchema })),
  riders: z.array(personSchema),
  restaurant_location: locationSchema,
});
export type Cast = z.infer<typeof castSchema>;

export const newVisitSchema = z.object({
  key: z.string().describe('Opens the routes under /api/demo/visit, and nothing else'),
  cast: castSchema,
});

export const castRequestSchema = z.object({
  riders: z.int().min(0).max(3).default(3),
  capacity: z.int().min(1).max(2).default(2),
  restaurants: z.int().min(1).max(RESTAURANTS_AT.length).default(1),
});

export const visitStateSchema = z.object({
  now: z.iso.datetime(),
  orders: z.array(
    z.object({
      id: z.uuid(),
      status: orderStatusSchema,
      total: z.number(),
      paid: z.boolean(),
      customer_id: z.uuid(),
      restaurant_id: z.uuid(),
      rider_id: z.uuid().nullable(),
      items: z.array(z.object({ name: z.string(), quantity: z.int() })),
      delivery: locationSchema,
      created_at: z.iso.datetime(),
      promised_at: z.iso.datetime(),
      history: z.array(z.object({ status: orderStatusSchema, at: z.iso.datetime() })),
      offers: z.array(
        z.object({
          offer_id: z.uuid(),
          rider_id: z.uuid(),
          status: z.enum(['PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED']),
          expires_at: z.iso.datetime(),
        }),
      ),
    }),
  ),
  riders: z.array(
    z.object({
      id: z.uuid(),
      online: z.boolean(),
      last_seen_at: z.iso.datetime().nullable(),
      location: locationSchema.nullable(),
    }),
  ),
});
export type VisitState = z.infer<typeof visitStateSchema>;
export type VisitOrder = VisitState['orders'][number];

/** What the demo needs from the surge report for ops. A server without surges has no such report. */
export const opsSurgeSchema = z.object({
  enabled: z.boolean(),
  surges: z.array(
    z.object({
      restaurant_location: locationSchema,
      started_at: z.iso.datetime(),
      radius_km: z.number(),
      waiting_orders: z.int(),
    }),
  ),
});
export const visitSurgeSchema = z.object({
  available: z.boolean().describe('False when this server has no surges, or they are switched off'),
  surges: z.array(
    z.object({
      restaurant_id: z.uuid(),
      started_at: z.iso.datetime(),
      radius_km: z.number(),
      waiting_orders: z.int(),
    }),
  ),
});
export type VisitSurge = z.infer<typeof visitSurgeSchema>;

export const rushStateSchema = z.object({
  phase: z.enum(['running', 'done', 'failed']),
  seconds: z.int(),
  riders: z.int(),
  orders: z.int(),
  placed: z.int(),
  delivered: z.int(),
  double_assignments: z.int(),
  riders_over_capacity: z.int(),
});
export type RushState = z.infer<typeof rushStateSchema>;

export const paymentKindSchema = z.enum(['valid', 'forged', 'old']);
export type PaymentKind = z.infer<typeof paymentKindSchema>;

export const paymentRequestSchema = z.object({
  order_id: z.uuid(),
  kind: paymentKindSchema.default('valid'),
});

export const paymentEvidenceSchema = z.object({
  request: z.object({
    method: z.literal('POST'),
    path: z.string(),
    signature: z.string(),
    body: z.unknown(),
  }),
  response: z.object({ status: z.int(), body: z.unknown() }),
});
export type PaymentEvidence = z.infer<typeof paymentEvidenceSchema>;
