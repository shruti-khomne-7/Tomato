import { useEffect, useState } from 'react';
import { useOpenVisit } from '../visit/VisitProvider.js';
import { MenuScreen } from './MenuScreen.js';
import { Tracking } from './Tracking.js';
import './customer.css';

const isOpen = (status: string) => status !== 'DELIVERED' && status !== 'CANCELLED';

export function CustomerPage() {
  const { orders, isConnected } = useOpenVisit();
  /** The order on screen. "menu" after the customer asked for the menu. */
  const [chosen, setChosen] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Customer | Tomato';
  }, []);

  if (!orders) {
    return (
      <div className="page">
        <h1>Opening the restaurant</h1>
        <p className="soft" role="status">
          {isConnected ? 'Reading your orders.' : 'The server is not answering. Trying again.'}
        </p>
      </div>
    );
  }
  const open = orders.filter(({ status }) => isOpen(status));
  // From here on it stays on screen, also when it is delivered and no longer open.
  if (chosen === null && open[0]) setChosen(open[0].id);
  const shown = orders.find(({ id }) => id === chosen);

  return (
    <>
      {(open.length > 1 || (open.length === 1 && !shown) || (shown && open.length > 0)) && (
        <nav className="my-orders" aria-label="Your orders">
          <ul>
            {open.map((order) => (
              <li key={order.id}>
                <button
                  type="button"
                  aria-pressed={order.id === shown?.id}
                  onClick={() => {
                    setChosen(order.id);
                  }}
                >
                  {order.items[0]?.name ?? 'Order'}, ₹{order.total}
                </button>
              </li>
            ))}
            <li>
              <button
                type="button"
                aria-pressed={!shown}
                onClick={() => {
                  setChosen('menu');
                }}
              >
                Menu
              </button>
            </li>
          </ul>
        </nav>
      )}
      {shown ? (
        <Tracking
          key={shown.id}
          order={shown}
          onDone={() => {
            setChosen('menu');
          }}
        />
      ) : (
        <MenuScreen
          onOrdered={(order) => {
            setChosen(order.id);
          }}
        />
      )}
    </>
  );
}
