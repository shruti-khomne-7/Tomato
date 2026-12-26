import { z } from 'zod';

const EXAMPLE = {
  offer_id: '5b1c0a52-8c0e-4f0e-9a53-0c8f6b0c7d11',
  order_id: '0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11',
};

export const riderOffersSchema = z
  .object({ offers: z.array(z.object({ offer_id: z.uuid(), order_id: z.uuid() })) })
  .meta({ examples: [{ offers: [EXAMPLE] }] });

export const offerParamsSchema = z.object({ id: z.uuid(), offerId: z.uuid() });
