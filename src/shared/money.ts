import { z } from 'zod';

/** Rupees with at most two decimals. Rounding first hides floating point noise like 0.29 * 100. */
function hasWholePaise(rupees: number): boolean {
  return Math.abs(rupees * 100 - Math.round(rupees * 100)) < 1e-6;
}

export const rupeesSchema = z
  .number()
  .min(0)
  .max(1_000_000)
  .refine(hasWholePaise, 'must have at most two decimals');

/** The API speaks rupees. Sums and comparisons use whole paise, where they are exact. */
export const toPaise = (rupees: number): number => Math.round(rupees * 100);
export const toRupees = (paise: number): number => paise / 100;
