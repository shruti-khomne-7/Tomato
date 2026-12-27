import { type CSSProperties, useEffect, useState } from 'react';
import type { VisitOrder, VisitSurge } from '../../../src/modules/demo/visits.schema.js';
import type { LateOrders, LateReason } from '../../../src/modules/support/late-orders.js';
import { call } from '../api.js';
import { Link } from '../router.js';
import { HOME } from '../town/plan.js';
import type { Pin, TownRider, TownView } from '../town/Stage.js';
import { TownMap } from '../town/TownMap.js';
import { inColours, KITCHENS, kitchenAt, kitchenIndex, pointOf, riderName } from '../visit/names.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import './operations.css';

const POLL_MS = 2_000;
const time = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short' });
const clock = (iso: string) => time.format(new Date(iso));

const REASONS: Record<LateReason, string> = {
  PAYMENT_PENDING: 'Nobody has paid yet',
  RESTAURANT_SLOW_TO_ACCEPT: 'The restaurant took too long to accept',
  KITCHEN_SLOW: 'The kitchen took too long',
  NO_RIDER_FOUND: 'No rider took it in time',
  RIDER_OFFLINE: 'The rider has gone silent',
  RIDER_SLOW: 'The ride takes too long',
};

const STATUS: Record<VisitOrder['status'], string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Cooking',
  READY: 'Ready',
  PICKED_UP: 'On the way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

interface Reports {
  'late-orders': LateOrders;
  surge: VisitSurge;
}

/** Reads one report again and again while the page is open. */
function useReport<Name extends keyof Reports>(key: string, name: Name) {
  const [report, setReport] = useState<Reports[Name] | null>(null);
  const [isLost, setIsLost] = useState(false);
  useEffect(() => {
    let isActive = true;
    const look = async () => {
      const reply = await call<Reports[Name]>('GET', `/api/demo/visit/${name}`, { token: key });
      if (!isActive) return;
      setIsLost(!reply.ok);
      if (reply.ok) setReport(reply.body);
    };
    void look();
    const timer = window.setInterval(() => void look(), POLL_MS);
    return () => {
      isActive = false;
      window.clearInterval(timer);
    };
  }, [key, name]);
  return { report, isLost };
}

export function OperationsPage() {
  const { visit, state } = useOpenVisit();
  const { report, isLost } = useReport(visit.key, 'late-orders');
  const { report: surge } = useReport(visit.key, 'surge');
  useEffect(() => {
    document.title = 'Operations | Tomato';
  }, []);

  if (!report) {
    return (
      <div className="page">
        <h1>Operations</h1>
        <p className="soft" role="status">
          {isLost ? 'The server is not answering. Trying again.' : 'Reading the orders.'}
        </p>
      </div>
    );
  }
  const mine = visit.cast.customer.id;
  const orders = state?.orders ?? [];
  // The guided demos have towns of their own. The map shows this one.
  const here = orders.filter((order) => order.customer_id === mine);
  const late = new Map(report.orders.map((order) => [order.order_id, order]));

  return (
    <div className="page operations">
      <header>
        <h1 aria-live="polite">
          {report.total === 0
            ? 'Nothing is late'
            : `${report.total} ${report.total === 1 ? 'order is' : 'orders are'} late`}
        </h1>
        <p className="soft">
          Only looking, nothing can be changed here. You see the orders of your own visit, not those of
          anyone else.
        </p>
      </header>

      <Town orders={here} late={late} surge={surge} />

      {report.total === 0 && (
        <p className="notice">
          To see a late order, run the <Link href="/demos">support demo</Link>, or put a rider who
          carries an order 60 km away.
        </p>
      )}

      <section aria-labelledby="reasons">
        <h2 id="reasons">Why orders are late</h2>
        <dl className="reasons">
          {(Object.keys(REASONS) as LateReason[]).map((reason) => {
            const count = report.counts[reason];
            return (
              <div key={reason} className={count > 0 ? 'reason-some' : ''}>
                <dt>
                  {REASONS[reason]}
                  <br />
                  <code>{reason}</code>
                </dt>
                <dd>{count}</dd>
              </div>
            );
          })}
        </dl>
      </section>

      <section aria-labelledby="all-orders">
        <h2 id="all-orders">All orders of this visit</h2>
        {orders.length === 0 && (
          <p>
            No orders yet. <Link href="/customer">Place one as the customer</Link>.
          </p>
        )}
        {orders.length > 0 && (
          <div className="table card" tabIndex={0} role="region" aria-label="Table of orders">
            <table>
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">From</th>
                  <th scope="col">Status</th>
                  <th scope="col">Promised</th>
                  <th scope="col">Expected</th>
                  <th scope="col">In time?</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => {
                  const delay = late.get(order.id);
                  return (
                    <tr key={order.id}>
                      <th scope="row">#{order.id.slice(0, 4)}</th>
                      <td>{order.customer_id === mine ? kitchenAt(kitchenIndex(visit.cast, order.restaurant_id)).name : 'A guided demo'}</td>
                      <td>{STATUS[order.status]}</td>
                      <td>{clock(order.promised_at)}</td>
                      <td>{delay?.eta_at ? clock(delay.eta_at) : ''}</td>
                      <td>
                        {delay ? (
                          <>
                            <span className="tag tag-late">Late by {delay.late_minutes} min</span>{' '}
                            {REASONS[delay.reason]}
                          </>
                        ) : (
                          order.status !== 'CANCELLED' && 'Yes'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

const isOpen = ({ status }: VisitOrder) => status !== 'DELIVERED' && status !== 'CANCELLED';
const NORMAL_KM = 5;

interface TownProps {
  orders: VisitOrder[];
  late: Map<string, LateOrders['orders'][number]>;
  surge: VisitSurge | null;
}

/** The whole town from above: every rider, every open order, and where a surge is going on. */
function Town({ orders, late, surge }: TownProps) {
  const { visit, state } = useOpenVisit();
  const { cast } = visit;
  const open = orders.filter(isOpen);
  const surges = surge?.surges ?? [];

  const riders: TownRider[] = cast.riders.map(({ id }, index) => {
    const known = state?.riders.find((one) => one.id === id);
    const jobs = open.filter(({ rider_id }) => rider_id === id);
    const isLate = jobs.some((order) => late.has(order.id));
    const asked = open.some(({ offers }) => offers.some((one) => one.rider_id === id && one.status === 'PENDING'));
    const does = jobs.length > 0 ? `${jobs.length} ${jobs.length === 1 ? 'order' : 'orders'}` : asked ? 'asked' : 'free';
    return {
      id,
      name: riderName(index),
      at: known?.location ? pointOf(cast, known.location) : null,
      note: `${known?.online === true ? does : 'offline'}${isLate ? ', late' : ''}`,
      isFaint: known?.online !== true,
    };
  });
  const waiting = (index: number) =>
    open.filter((order) => kitchenIndex(cast, order.restaurant_id) === index && order.rider_id === null).length;
  const pins: Pin[] = [
    ...KITCHENS.map(({ name, at, colour }, index) => ({
      id: `kitchen-${index}`,
      at,
      name: waiting(index) > 0 ? `${name}, ${waiting(index)} waiting` : name,
      kind: 'restaurant' as const,
      colour,
    })),
    { id: 'home', at: HOME, name: 'Customer', kind: 'home', colour: 'leaf' },
  ];
  const view: TownView = {
    look: 'above',
    riders,
    pins,
    trails: open.flatMap((order) => {
      if (order.rider_id === null) return [];
      const shop = kitchenAt(kitchenIndex(cast, order.restaurant_id)).at;
      const home = pointOf(cast, order.delivery);
      return [
        {
          from: order.rider_id,
          goals: order.status === 'PICKED_UP' ? [home] : [shop, home],
          colour: late.has(order.id) ? 'late' : 'tomato',
        },
      ];
    }),
    rings: surges.map(({ restaurant_id, radius_km }) => ({
      middle: kitchenAt(kitchenIndex(cast, restaurant_id)).at,
      km: radius_km,
      colour: 'tomato',
      name: `Surge, ${radius_km} km`,
    })),
  };
  const words = [
    ...riders.map(({ name, note }) => `${name}: ${note ?? ''}`),
    ...pins.map(({ name }) => name),
  ].join('. ');

  return (
    <section className="card ops-town" aria-labelledby="town-title">
      <h2 id="town-title" className="sr-only">
        The town right now
      </h2>
      <TownMap view={view} label={`Map of the town. ${words}.`} className="ops-map" />
      <ul className="ops-now">
        {KITCHENS.map(({ name, colour }, index) => {
          const count = open.filter((order) => kitchenIndex(cast, order.restaurant_id) === index).length;
          const now = surges.find((one) => kitchenIndex(cast, one.restaurant_id) === index);
          return (
            <li key={name} style={inColours(colour) as CSSProperties}>
              <strong>{name}</strong>
              <span>
                {count === 0 ? 'No open orders' : `${count} open, ${waiting(index)} without a rider`}
              </span>
              {surge?.available === true && (
                <span>
                  {now
                    ? `Surge: ${now.waiting_orders} waiting, looking ${now.radius_km} km far`
                    : `No surge, looking ${NORMAL_KM} km far`}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
