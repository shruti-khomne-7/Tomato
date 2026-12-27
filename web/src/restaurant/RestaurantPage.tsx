import { useEffect, useState } from 'react';
import type { VisitOrder } from '../../../src/modules/demo/visits.schema.js';
import type { OrderStatus } from '../../../src/modules/orders/orders.schema.js';
import { Link } from '../router.js';
import { RESTAURANT_NAME, riderName } from '../visit/names.js';
import { setStatus } from '../visit/playOrder.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import './restaurant.css';

const COLUMNS: { title: string; empty: string; holds: OrderStatus[] }[] = [
  { title: 'New', empty: 'No new orders', holds: ['PLACED'] },
  { title: 'Cooking', empty: 'Nothing on the stove', holds: ['ACCEPTED'] },
  { title: 'Ready', empty: 'Nothing waiting for a rider', holds: ['READY'] },
  { title: 'On the way', empty: 'No rider is out', holds: ['PICKED_UP'] },
  { title: 'Finished', empty: 'Nothing finished yet', holds: ['DELIVERED', 'CANCELLED'] },
];

const time = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short' });

export function RestaurantPage() {
  const { orders, isConnected } = useOpenVisit();
  useEffect(() => {
    document.title = 'Restaurant | Tomato';
  }, []);

  return (
    <div className="page kitchen">
      <h1>{RESTAURANT_NAME}, orders</h1>
      {!orders && (
        <p className="soft" role="status">
          {isConnected ? 'Reading the orders.' : 'The server is not answering. Trying again.'}
        </p>
      )}
      {orders?.length === 0 && (
        <p>
          No orders yet. <Link href="/customer">Place one as the customer</Link>, and it appears here.
        </p>
      )}
      {orders && orders.length > 0 && (
        <div className="columns">
          {COLUMNS.map(({ title, empty, holds }) => {
            const tickets = orders.filter(({ status }) => holds.includes(status));
            return (
              <section key={title} aria-labelledby={`column-${title}`}>
                <h2 id={`column-${title}`}>
                  {title} <span className="soft">{tickets.length}</span>
                </h2>
                <ul>
                  {tickets.length === 0 && <li className="soft">{empty}</li>}
                  {tickets.map((order) => (
                    <Ticket key={order.id} order={order} all={orders} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Two orders that one rider collects here on the same trip. */
const isBatched = (order: VisitOrder, all: VisitOrder[]) =>
  order.rider_id !== null &&
  order.status !== 'DELIVERED' &&
  all.some(
    (other) =>
      other.id !== order.id && other.rider_id === order.rider_id && other.status === order.status,
  );

function whatIsHappening(order: VisitOrder, riders: { id: string }[]): string {
  const name = (id: string | null | undefined) => riderName(riders.findIndex((one) => one.id === id));
  switch (order.status) {
    case 'PLACED':
      return order.paid ? 'Paid' : 'Not paid yet';
    case 'ACCEPTED':
      return 'In the kitchen';
    case 'READY': {
      if (order.rider_id) return `${name(order.rider_id)} comes to collect it`;
      const offer = order.offers.find(({ status }) => status === 'PENDING');
      return offer ? `Offered to ${name(offer.rider_id)}` : 'Looking for a rider';
    }
    case 'PICKED_UP':
      return `${name(order.rider_id)} has it`;
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'Cancelled';
  }
}

function Ticket({ order, all }: { order: VisitOrder; all: VisitOrder[] }) {
  const { visit, refresh, playing } = useOpenVisit();
  const [busy, setBusy] = useState<OrderStatus | null>(null);
  const [refused, setRefused] = useState<{ status: number; problem: string } | null>(null);

  const move = async (status: OrderStatus) => {
    if (busy) return;
    setBusy(status);
    setRefused(null);
    const reply = await setStatus(order.id, status, visit.cast.restaurant.token);
    if (!reply.ok) setRefused({ status: reply.status, problem: reply.problem ?? '' });
    await refresh();
    setBusy(null);
  };
  const button = (status: OrderStatus, label: string, isMain: boolean) => (
    <button
      type="button"
      className={`button ${isMain ? 'button-main' : ''}`}
      aria-disabled={busy !== null}
      onClick={() => void move(status)}
    >
      {busy === status ? 'One moment' : label}
    </button>
  );
  const isOpen = order.status !== 'DELIVERED' && order.status !== 'CANCELLED';

  return (
    <li className="ticket">
      <p className="ticket-head">
        <strong>#{order.id.slice(0, 4)}</strong>
        <span>{time.format(new Date(order.created_at))}</span>
      </p>
      <ul className="ticket-items">
        {order.items.map(({ name, quantity }) => (
          <li key={name}>
            {quantity} × {name}
          </li>
        ))}
      </ul>
      <p>
        ₹{order.total}. {whatIsHappening(order, visit.cast.riders)}{' '}
        {isBatched(order, all) && <span className="tag tag-batch">Batched</span>}
      </p>
      {playing === order.id && <p className="soft">Being played for you</p>}
      {isOpen && (
        <div className="ticket-buttons">
          {order.status === 'PLACED' && button('ACCEPTED', 'Accept', true)}
          {order.status === 'ACCEPTED' && button('READY', 'Mark ready', true)}
          {button('CANCELLED', 'Cancel', false)}
        </div>
      )}
      <div role="alert">
        {refused && (
          <div className="notice">
            <p>
              <strong>Refused, {refused.status}.</strong> {refused.problem}
            </p>
            {order.status === 'PICKED_UP' && (
              <p>The rider already has the food. Cancelling is only possible before pick-up.</p>
            )}
            {order.status === 'PLACED' && !order.paid && (
              <p>The kitchen only starts after the payment provider confirms the payment.</p>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
