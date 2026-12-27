import type { ReactNode } from 'react';
import { Person } from '../ui/Drawings.js';

export interface RoleLink {
  path: string;
  name: string;
  /** Short enough for a tab on a phone. */
  tab: string;
  does: string;
  drawing: ReactNode;
}

/** The sample logins, in the order in which an order meets them. */
export const ROLES: RoleLink[] = [
  {
    path: '/customer',
    name: 'Customer',
    tab: 'Customer',
    does: 'Order food, pay, follow the rider, ask support',
    drawing: <Person size={44} />,
  },
];
