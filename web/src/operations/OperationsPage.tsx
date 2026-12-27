import { useEffect, useState } from 'react';
import type { VisitOrder } from '../../../src/modules/demo/visits.schema.js';
import type { LateOrders, LateReason } from '../../../src/modules/support/late-orders.js';
import { call } from '../api.js';
import { Link } from '../router.js';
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

function useLateOrders(key: string) {
  const [report, setReport] = useState<LateOrders | null>(null);
  const [isLost, setIsLost] = useState(false);
  useEffect(() => {
    let isActive = true;
    const look = async () => {
      const reply = await call<LateOrders>('GET', '/api/demo/visit/late-orders', { token: key });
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
  }, [key]);
  return { report, isLost };
}

export function OperationsPage() {
  const { visit, state } = useOpenVisit();
  const { report, isLost } = useLateOrders(visit.key);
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
  const orders = state?.orders ?? [];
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
