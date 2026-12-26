import type { Role } from '../auth/tokens.js';
import type { OrderStatus } from './orders.schema.js';

/**
 * The whole state machine: for each role, the statuses it may set and the statuses it may set
 * them from. Anything not listed is refused.
 */
const TRANSITIONS: Record<Role, Partial<Record<OrderStatus, readonly OrderStatus[]>>> = {
  customer: { CANCELLED: ['PLACED'] },
  restaurant: {
    ACCEPTED: ['PLACED'],
    READY: ['ACCEPTED'],
    CANCELLED: ['PLACED', 'ACCEPTED', 'READY'],
  },
  rider: { PICKED_UP: ['READY'], DELIVERED: ['PICKED_UP'] },
  admin: { CANCELLED: ['PLACED', 'ACCEPTED', 'READY'] },
};

export type TransitionCheck = 'allowed' | 'wrong-role' | 'illegal';

export function checkTransition(role: Role, from: OrderStatus, to: OrderStatus): TransitionCheck {
  const allowedFrom = TRANSITIONS[role][to];
  if (!allowedFrom) return 'wrong-role';
  return allowedFrom.includes(from) ? 'allowed' : 'illegal';
}
