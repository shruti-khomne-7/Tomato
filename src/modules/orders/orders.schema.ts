import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { type Location, locationSchema } from '../../shared/location.js';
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

/**
 * The brief does not name the fields of an order, so common other names work too. The first is
 * ours. Everything after createOrder only sees that one.
 */
const NAMES = {
  restaurant: ['restaurant_id', 'restaurantId'],
  delivery: ['delivery', 'dropoff', 'drop', 'delivery_location', 'deliveryLocation'],
  quantity: ['quantity', 'qty'],
  price: ['price', 'unit_price', 'unitPrice'],
} as const;

/** Refuses a field that is missing under all its names, or sent twice with different values. */
function checkNames(
  sent: Record<string, unknown>,
  names: readonly [string, ...string[]],
  context: z.RefinementCtx,
  { isRequired }: { isRequired: boolean },
): void {
  const [used, ...others] = names.filter((name) => sent[name] !== undefined);
  if (used === undefined) {
    if (isRequired) context.addIssue({ code: 'custom', path: [names[0]], message: 'is required' });
    return;
  }
  for (const other of others) {
    if (!isDeepStrictEqual(sent[used], sent[other])) {
      const message = `must be the same as ${used} when both are sent`;
      context.addIssue({ code: 'custom', path: [other], message });
    }
  }
}

/** Anything with a lat or lng is meant as coordinates. A written address, for example, is not. */
const isMeantAsCoordinates = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && ('lat' in value || 'lng' in value);

/**
 * Where to deliver. Coordinates must be on the map. Anything else has no effect, like any other
 * field we do not know, and the order goes to the restaurant's own location.
 */
const deliverySchema = z
  .unknown()
  .superRefine((value, context) => {
    if (!isMeantAsCoordinates(value)) return;
    for (const issue of locationSchema.safeParse(value).error?.issues ?? []) {
      context.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
  })
  // For the docs, which cannot see the check above.
  .meta({ type: 'object', properties: z.toJSONSchema(locationSchema).properties });

type DeliveryName = (typeof NAMES.delivery)[number];
function sentDeliveries(order: Partial<Record<DeliveryName, unknown>>) {
  const places = NAMES.delivery.map((name) => [name, order[name]] as const);
  return Object.fromEntries(
    places.filter(([, value]) => isMeantAsCoordinates(value)),
  ) as Partial<Record<DeliveryName, Location>>;
}

const otherNameFor = (name: string) => `Another name for ${name}`;

/** An item as customers send it. */
const sentItemSchema = z
  .looseObject({
    name: itemSchema.shape.name,
    quantity: quantitySchema.optional().describe('Defaults to 1. May also be called qty'),
    price: rupeesSchema
      .optional()
      .describe('Price of one, in rupees. May also be called unit_price or unitPrice'),
    qty: quantitySchema.optional().describe(otherNameFor('quantity')),
    unit_price: rupeesSchema.optional().describe(otherNameFor('price')),
    unitPrice: rupeesSchema.optional().describe(otherNameFor('price')),
  })
  .superRefine((item, context) => {
    checkNames(item, NAMES.quantity, context, { isRequired: false });
    checkNames(item, NAMES.price, context, { isRequired: true });
  })
  .meta({ required: ['name', 'price'] });
type SentItem = z.infer<typeof sentItemSchema>;

const quantityOf = ({ quantity, qty }: SentItem) => quantity ?? qty ?? 1;
const priceOf = ({ price, unit_price, unitPrice }: SentItem) => price ?? unit_price ?? unitPrice;

function sentTotalPaise(items: SentItem[]): number {
  return items.reduce((sum, item) => sum + toPaise(priceOf(item) ?? 0) * quantityOf(item), 0);
}
/** A missing price is reported by itself, not as a total of 0 as well. */
const hasAllPrices = (items: SentItem[]) => items.every((item) => priceOf(item) !== undefined);

const EXAMPLE_ID = '7817a3d6-2dd8-4030-982e-6277e805d7fc';
const exampleItems = [
  { name: 'Masala dosa', quantity: 2, price: 89.5 },
  { name: 'Filter coffee', quantity: 1, price: 30 },
];

// Loose, so unknown fields are accepted and have no effect on the order. They are kept only to
// compare two requests with one Idempotency-Key, because any changed body must be a 409.
export const createOrderSchema = z
  .looseObject({
    restaurant_id: z.uuid().optional().describe('May also be called restaurantId'),
    items: z
      .array(sentItemSchema)
      .min(1)
      .max(100)
      .refine((items) => !hasAllPrices(items) || sentTotalPaise(items) > 0, {
        error: 'must cost more than 0 in total',
      })
      .refine((items) => sentTotalPaise(items) <= MAX_TOTAL_PAISE, 'must cost 1,000,000 or less'),
    delivery: deliverySchema
      .optional()
      .describe(
        "Coordinates. Without them, for example with a written address, the restaurant's own location is used. May also be called dropoff, drop, delivery_location or deliveryLocation",
      ),
    restaurantId: z.uuid().optional().describe(otherNameFor('restaurant_id')),
    dropoff: deliverySchema.optional().describe(otherNameFor('delivery')),
    drop: deliverySchema.optional().describe(otherNameFor('delivery')),
    delivery_location: deliverySchema.optional().describe(otherNameFor('delivery')),
    deliveryLocation: deliverySchema.optional().describe(otherNameFor('delivery')),
  })
  .superRefine((order, context) => {
    checkNames(order, NAMES.restaurant, context, { isRequired: true });
    checkNames(sentDeliveries(order), NAMES.delivery, context, { isRequired: false });
  })
  .meta({
    // For the docs. The main names are enough for everybody who reads them.
    required: ['restaurant_id', 'items'],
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

function withMainItemNames(sent: SentItem) {
  const { qty, unit_price, unitPrice, ...item } = sent;
  const price = item.price ?? unit_price ?? unitPrice;
  if (price === undefined) throw new Error('An item without a price passed the validation');
  return { ...item, quantity: item.quantity ?? qty ?? 1, price };
}

/** The same order under our names only, so every spelling is one and the same request. */
export function withMainNames(sent: CreateOrder) {
  const { restaurantId, ...order } = sent;
  const restaurant_id = order.restaurant_id ?? restaurantId;
  if (restaurant_id === undefined) throw new Error('An order without a restaurant was validated');
  const [delivery] = Object.values(sentDeliveries(order));
  const isDelivery = (name: string) => NAMES.delivery.some((other) => other === name);
  const rest = Object.entries(order).filter(([name]) => !isDelivery(name));
  // Not used for the order. Kept because a changed address with the same Idempotency-Key is a
  // changed request, like a change in any other field we do not know.
  const notCoordinates = NAMES.delivery
    .map((name) => order[name])
    .filter((value) => value !== undefined && !isMeantAsCoordinates(value));
  return {
    ...Object.fromEntries(rest),
    restaurant_id,
    items: sent.items.map(withMainItemNames),
    ...(delivery && { delivery }),
    ...(notCoordinates.length > 0 && { notCoordinates }),
  };
}

export function totalPaise(items: { quantity: number; price: number }[]): number {
  return items.reduce((sum, { quantity, price }) => sum + toPaise(price) * quantity, 0);
}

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
