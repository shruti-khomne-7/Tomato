import type { Cast, VisitOrder } from '../../../src/modules/demo/visits.schema.js';
import { Link, usePath } from '../router.js';
import { riderName } from './names.js';
import { ROLES } from './roles.js';
import { useVisit } from './VisitProvider.js';

interface Next {
  text: string;
  path: string;
}

/** Whose turn it is with the newest open order. */
export function nextStep(orders: VisitOrder[], cast: Cast): Next {
  const order = orders.find(({ status }) => status !== 'DELIVERED' && status !== 'CANCELLED');
  const riderPath = (id: string | undefined) => {
    const index = cast.riders.findIndex((rider) => rider.id === id);
    return { name: `${riderName(index)} (Rider ${index + 1})`, path: `/rider/${index + 1}` };
  };
  if (!order) return { text: 'Start with an order from the customer', path: '/customer' };
  if (!order.paid) return { text: 'The customer still has to pay', path: '/customer' };
  if (order.status === 'PLACED') {
    return { text: 'A paid order waits for the restaurant to accept it', path: '/restaurant' };
  }
  if (order.status === 'ACCEPTED') {
    return { text: 'The restaurant is cooking and marks it ready', path: '/restaurant' };
  }
  if (order.rider_id !== null) {
    const { name, path } = riderPath(order.rider_id);
    const does = order.status === 'READY' ? 'collects the food' : 'brings the food';
    return { text: `${name} ${does}`, path };
  }
  const offer = order.offers.find(({ status }) => status === 'PENDING');
  if (!offer) return { text: 'Looking for a free rider within 5 km', path: '/rider/1' };
  const { name, path } = riderPath(offer.rider_id);
  return { text: `${name} has 30 seconds to accept the offer`, path };
}

/** Leads through the order from role to role. Hidden where the visitor is already right. */
export function NextStep() {
  const { visit, orders } = useVisit();
  const here = usePath();
  if (!visit || !orders || !ROLES.some(({ path }) => path === here)) return null;
  const { text, path } = nextStep(orders, visit.cast);
  const role = ROLES.find((one) => one.path === path);
  if (!role || path === here) return null;
  return (
    <div className="next-step">
      <p role="status">
        <strong>Next:</strong> {text}
      </p>
      <Link className="button" href={path}>
        Be {role.path.startsWith('/rider') ? role.tab : `the ${role.name.toLowerCase()}`}
      </Link>
    </div>
  );
}
