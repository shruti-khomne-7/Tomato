/** What it takes to follow an order. */
export interface Ticket {
  orderId: string;
  token: string;
  isDemo: boolean;
}

/** Reads `#order=...&token=...`. The part after # is never sent to any server. */
export function readTicket(hash: string): Ticket | null {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  const orderId = fields.get('order');
  const token = fields.get('token');
  if (!orderId || !token) return null;
  return { orderId, token, isDemo: fields.has('demo') };
}

export function writeTicket({ orderId, token, isDemo }: Ticket): string {
  return `#${new URLSearchParams({ order: orderId, token, ...(isDemo && { demo: '1' }) }).toString()}`;
}
