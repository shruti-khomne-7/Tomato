import { z } from 'zod';
import { locationSchema } from '../../shared/location.js';

const count = z.int().min(0).max(500).default(0);

export const createActorsSchema = z.object({
  riders: count,
  restaurants: count,
  customers: count,
  near: locationSchema.describe('Every restaurant is placed exactly here'),
  rider_capacity: z.int().min(1).max(20).default(2),
});
export type ActorRequest = z.infer<typeof createActorsSchema>;

const actor = z.object({ id: z.uuid(), token: z.string() });

export const actorsSchema = z.object({
  riders: z.array(actor.extend({ capacity: z.int() })),
  restaurants: z.array(actor),
  customers: z.array(actor),
});
