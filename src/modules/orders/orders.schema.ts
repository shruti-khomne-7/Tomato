import { z } from 'zod';
import { locationSchema } from '../../shared/location.js';
import { rupeesSchema, toPaise } from '../../shared/money.js';

export const orderStatusSchema = z.enum([
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
]);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

const MAX_TOTAL_PAISE = toPaise(1_000_000);

const quantitySchema = z.int().min(1).max(100);

const itemSchema = z.object({
  name: z.string().trim().min(1).max(200),
  quantity: quantitySchema,
  price: rupeesSchema.describe('Price of one, in rupees'),
});

/** An item as customers send it. */
const sentItemSchema = itemSchema
  .extend({
    quantity: quantitySchema.optional().describe('Defaults to 1'),
    qty: quantitySchema.optional().describe('Another name for quantity'),
  })
  .loose()
  .refine(({ quantity, qty }) => quantity === undefined || qty === undefined || quantity === qty, {
    path: ['qty'],
    error: 'must be the same as quantity when both are sent',
  });
type SentItem = z.infer<typeof sentItemSchema>;

const quantityOf = ({ quantity, qty }: SentItem): number => quantity ?? qty ?? 1;

/** From here on there is only `quantity`, so both spellings are the same order. */
export function withQuantity({ qty, ...item }: SentItem) {
  return { ...item, quantity: quantityOf({ ...item, qty }) };
}

export function totalPaise(items: SentItem[]): number {
  return items.reduce((sum, item) => sum + toPaise(item.price) * quantityOf(item), 0);
}

const EXAMPLE_ID = '7817a3d6-2dd8-4030-982e-6277e805d7fc';
const exampleItems = [
  { name: 'Masala dosa', quantity: 2, price: 89.5 },
  { name: 'Filter coffee', quantity: 1, price: 30 },
];

// Loose, so unknown fields are accepted and have no effect on the order. They are kept only to
// compare two requests with one Idempotency-Key, because any changed body must be a 409.
export const createOrderSchema = z
  .looseObject({
    restaurant_id: z.uuid(),
    items: z
      .array(sentItemSchema)
      .min(1)
      .max(100)
      .refine((items) => totalPaise(items) > 0, 'must cost more than 0 in total')
      .refine((items) => totalPaise(items) <= MAX_TOTAL_PAISE, 'must cost 1,000,000 or less'),
    delivery: locationSchema.optional().describe("Defaults to the restaurant's own location"),
  })
  .meta({
    examples: [
      {
        restaurant_id: EXAMPLE_ID,
        items: exampleItems,
        delivery: { lat: 18.5308, lng: 73.8475 },
      },
      { restaurant_id: EXAMPLE_ID, items: exampleItems },
    ],
  });
export type CreateOrder = z.infer<typeof createOrderSchema>;

export const createOrderHeadersSchema = z.looseObject({
  'idempotency-key': z
    .string()
    .trim()
    .min(1)
    .max(255)
    .describe('Any unique text. Send the same one again to retry safely'),
});

export const changeStatusSchema = z
  .object({ status: orderStatusSchema })
  .meta({ examples: [{ status: 'ACCEPTED' }] });

export const orderParamsSchema = z.object({ id: z.uuid() });

const orderFields = {
  id: z.uuid(),
  status: orderStatusSchema,
  total: z.number().describe('In rupees, worked out by the server'),
  paid: z.boolean(),
  customer_id: z.uuid(),
  restaurant_id: z.uuid(),
  rider_id: z.uuid().nullable(),
  items: z.array(itemSchema),
  delivery: locationSchema,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime().describe('When the status last changed'),
  promised_at: z.iso.datetime().describe('Delivery is late after this time'),
};

const exampleOrder = {
  id: '0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11',
  status: 'PLACED',
  total: 209,
  paid: false,
  customer_id: '13683fe5-e545-4911-8f3e-cdd8811d3a9d',
  restaurant_id: EXAMPLE_ID,
  rider_id: null,
  items: exampleItems,
  delivery: { lat: 18.5308, lng: 73.8475 },
  created_at: '2026-12-26T08:00:00.000Z',
  updated_at: '2026-12-26T08:00:00.000Z',
  promised_at: '2026-12-26T08:40:00.000Z',
};

export const orderSchema = z.object(orderFields).meta({ examples: [exampleOrder] });
export type Order = z.infer<typeof orderSchema>;

export const trackedOrderSchema = z
  .object({
    ...orderFields,
    restaurant_location: locationSchema,
    rider_location: locationSchema
      .extend({ online: z.boolean(), last_seen_at: z.iso.datetime() })
      .nullable()
      .describe('Only while a rider is assigned to this order'),
    eta_seconds: z.int().min(0).nullable().describe('Null once the order is finished'),
    eta_minutes: z.int().min(0).nullable(),
    eta_at: z.iso.datetime().nullable(),
  })
  .meta({
    examples: [
      {
        ...exampleOrder,
        restaurant_location: { lat: 18.5204, lng: 73.8567 },
        rider_location: null,
        eta_seconds: 1677,
        eta_minutes: 28,
        eta_at: '2026-12-26T08:27:57.000Z',
      },
    ],
  });
export type TrackedOrder = z.infer<typeof trackedOrderSchema>;
