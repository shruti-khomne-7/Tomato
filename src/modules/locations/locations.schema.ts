import { z } from 'zod';
import { locationSchema } from '../../shared/location.js';

const examplePosition = { lat: 18.5204, lng: 73.8567 };

export const pingRequestSchema = locationSchema.meta({ examples: [examplePosition] });

export const riderParamsSchema = z.object({ id: z.uuid() });

export const riderSchema = z
  .object({
    id: z.uuid(),
    online: z.boolean().describe('False after 60 seconds without a ping'),
    last_seen_at: z.iso.datetime().nullable().describe('Null if not seen in the last 24 hours'),
    position: locationSchema.nullable().describe('The last known position, even when offline'),
  })
  .meta({
    examples: [
      {
        id: 'ee6870dc-b44a-41b7-8ce7-8c56ca8570c2',
        online: true,
        last_seen_at: '2026-12-26T09:00:00.000Z',
        position: examplePosition,
      },
    ],
  });
export type RiderStatus = z.infer<typeof riderSchema>;
