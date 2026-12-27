import type { ReactNode } from 'react';
import { Clipboard, Person, Scooter, Shop } from '../ui/Drawings.js';
import { RIDER_NAMES } from './names.js';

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
  {
    path: '/restaurant',
    name: 'Restaurant',
    tab: 'Restaurant',
    does: 'Accept orders, cook, mark them ready, cancel',
    drawing: <Shop size={44} />,
  },
  ...RIDER_NAMES.map((rider, index) => ({
    path: `/rider/${index + 1}`,
    name: `Rider ${index + 1}, ${rider}`,
    tab: `Rider ${index + 1}`,
    does: `Go online, get offers, accept, deliver`,
    drawing: <Scooter size={56} />,
  })),
  {
    path: '/operations',
    name: 'Operations',
    tab: 'Operations',
    does: 'See which orders are late, and why. Only looking',
    drawing: <Clipboard size={44} />,
  },
];
