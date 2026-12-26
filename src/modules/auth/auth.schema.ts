import { z } from 'zod';
import { locationSchema } from '../../shared/location.js';

const account = {
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  password: z.string().min(8).max(128),
};

// Strict, so a rider who sends a capacity is told no instead of being silently ignored.
export const registerSchema = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('customer'), ...account }),
  z.strictObject({ role: z.literal('restaurant'), ...account, location: locationSchema }),
  z.strictObject({ role: z.literal('rider'), ...account }),
]);
export type Registration = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.string().min(1).max(254),
  password: z.string().min(1).max(128),
});

export const userSchema = z.object({
  id: z.uuid(),
  role: z.enum(['customer', 'restaurant', 'rider', 'admin']),
  name: z.string(),
});
export type User = z.infer<typeof userSchema>;

export const sessionSchema = z.object({
  token: z.string().describe('Send as "Authorization: Bearer <token>". Valid for 24 hours'),
  user: userSchema,
});
