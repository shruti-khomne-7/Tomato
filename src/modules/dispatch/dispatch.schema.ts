import { z } from 'zod';
import { locationSchema } from '../../shared/location.js';

const EXAMPLE = {
  offer_id: '5b1c0a52-8c0e-4f0e-9a53-0c8f6b0c7d11',
  order_id: '0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11',
};

export const riderOffersSchema = z
  .object({ offers: z.array(z.object({ offer_id: z.uuid(), order_id: z.uuid() })) })
  .meta({ examples: [{ offers: [EXAMPLE] }] });

export const offerParamsSchema = z.object({ id: z.uuid(), offerId: z.uuid() });

export const surgeReportSchema = z
  .object({
    enabled: z.boolean().describe('False when SURGE_ENABLED is off'),
    active: z.boolean().describe('True while at least one restaurant is in a surge'),
    surges: z.array(
      z.object({
        restaurant_location: locationSchema,
        started_at: z.iso.datetime(),
        radius_km: z.number().describe('How far riders are looked for right now'),
        waiting_orders: z.int().describe('READY orders nearby without an offer'),
        free_places_nearby: z.int().describe('Orders that riders in the normal radius could take'),
      }),
    ),
  })
  .meta({
    examples: [
      {
        enabled: true,
        active: true,
        surges: [
          {
            restaurant_location: { lat: 18.5204, lng: 73.8567 },
            started_at: '2026-12-27T14:30:00.000Z',
            radius_km: 7,
            waiting_orders: 9,
            free_places_nearby: 0,
          },
        ],
      },
    ],
  });
export type SurgeReport = z.infer<typeof surgeReportSchema>;
