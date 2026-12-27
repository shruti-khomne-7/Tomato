import { useEffect, useRef, useState } from 'react';
import type { Order } from '../../../src/modules/orders/orders.schema.js';
import { promisedMinutes } from '../../../src/modules/tracking/eta.js';
import { call } from '../api.js';
import { DishArt } from '../ui/Drawings.js';
import { HOME_KM, placeAt, RESTAURANT_NAME } from '../visit/names.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import { type Cart, cartItems, MENU, type MenuItem } from './menu.js';

const mayMove = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A copy of the dish flies into the cart bar, so it is clear where it went. */
function flyToCart(picture: Element, cart: Element): void {
  if (!mayMove()) return;
  const from = picture.getBoundingClientRect();
  const to = cart.getBoundingClientRect();
  const copy = picture.cloneNode(true) as HTMLElement;
  copy.className = 'flying';
  copy.style.left = `${from.left}px`;
  copy.style.top = `${from.top}px`;
  document.body.append(copy);
  const x = to.left + 40 - (from.left + from.width / 2);
  const y = to.top + to.height / 2 - (from.top + from.height / 2);
  copy
    .animate(
      [
        { transform: 'none', opacity: 1 },
        { transform: `translate(${x}px, ${y}px) scale(0.2)`, opacity: 0.6 },
      ],
      { duration: 380, easing: 'cubic-bezier(0.4, 0, 0.7, 0.6)' },
    )
    .addEventListener('finish', () => {
      copy.remove();
    });
}

/** Counts up to the new total in a third of a second. The real total is there for screen readers. */
function CountingTotal({ total }: { total: number }) {
  const [shown, setShown] = useState(total);
  const from = useRef(total);
  useEffect(() => {
    const start = from.current;
    const startedAt = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const share = mayMove() ? Math.min(1, (now - startedAt) / 350) : 1;
      from.current = Math.round(start + (total - start) * share);
      setShown(from.current);
      if (share < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [total]);
  return (
    <>
      <span aria-hidden="true">₹{shown}</span>
      <span className="sr-only">₹{total}</span>
    </>
  );
}

export function MenuScreen({ onOrdered }: { onOrdered: (order: Order) => void }) {
  const { visit, refresh } = useOpenVisit();
  const [cart, setCart] = useState<Cart>({});
  const [isPlacing, setIsPlacing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const cartBar = useRef<HTMLDivElement>(null);
  /** Kept until the order is placed, so pressing again after an error cannot order twice. */
  const orderKey = useRef<string | null>(null);

  const change = (item: MenuItem, by: number, picture: Element | null) => {
    orderKey.current = null;
    setCart((now) => ({
      ...now,
      [item.dish]: Math.min(20, Math.max(0, (now[item.dish] ?? 0) + by)),
    }));
    if (by > 0 && picture && cartBar.current) flyToCart(picture, cartBar.current);
  };

  const kitchen = visit.cast.restaurant_location;
  const promise = promisedMinutes(kitchen, placeAt(kitchen, HOME_KM));
  const items = cartItems(cart);
  const count = items.reduce((sum, { quantity }) => sum + quantity, 0);
  const total = items.reduce((sum, { quantity, price }) => sum + quantity * price, 0);

  const placeOrder = async () => {
    if (isPlacing || count === 0) return;
    setIsPlacing(true);
    setProblem(null);
    orderKey.current ??= crypto.randomUUID();
    const { cast } = visit;
    const reply = await call<Order>('POST', '/api/orders', {
      token: cast.customer.token,
      headers: { 'idempotency-key': orderKey.current },
      body: {
        restaurant_id: cast.restaurant.id,
        items,
        delivery: placeAt(cast.restaurant_location, HOME_KM),
      },
    });
    setIsPlacing(false);
    if (!reply.ok || !reply.body) {
      setProblem(reply.problem);
      return;
    }
    onOrdered(reply.body);
    void refresh();
  };

  return (
    <>
      <header className="shop">
        <div className="shop-in">
          <h1>{RESTAURANT_NAME}</h1>
          <p>South Indian breakfast, all day</p>
          <p className="shop-facts">{HOME_KM} km from you. At your door within {promise} minutes.</p>
          <div className="shop-dishes">
            <DishArt dish="idli" size={150} />
            <DishArt dish="dosa" size={150} />
            <DishArt dish="rice" size={150} />
          </div>
        </div>
      </header>
      <div className="page menu-page">
        <h2 className="sr-only">Menu</h2>
        <ul className="menu">
          {MENU.map((item) => (
            <DishCard
              key={item.dish}
              item={item}
              quantity={cart[item.dish] ?? 0}
              onChange={(by, picture) => {
                change(item, by, picture);
              }}
            />
          ))}
        </ul>
      </div>
      <div className="cart" ref={cartBar} data-open={count > 0}>
        <div className="cart-in">
          <p>
            <strong className="cart-total">
              <CountingTotal total={total} />
            </strong>{' '}
            <span aria-live="polite">
              {count === 0 ? 'Your cart is empty' : `${count} ${count === 1 ? 'item' : 'items'}`}
            </span>
          </p>
          <button
            type="button"
            className="button cart-button"
            aria-disabled={isPlacing || count === 0}
            onClick={() => void placeOrder()}
          >
            {isPlacing ? 'Placing the order' : 'Place order'}
          </button>
        </div>
        <p className="cart-problem" role="alert">
          {problem}
        </p>
      </div>
    </>
  );
}

function DishCard(props: {
  item: MenuItem;
  quantity: number;
  onChange: (by: number, picture: Element | null) => void;
}) {
  const { item, quantity, onChange } = props;
  const picture = useRef<HTMLSpanElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const isInCart = quantity > 0;
  // "Add" and the counter replace each other. Whoever pressed one keeps their place.
  useEffect(() => {
    if (document.activeElement === document.body) {
      side.current?.querySelector<HTMLElement>('button:last-of-type')?.focus();
    }
  }, [isInCart]);
  return (
    <li className="dish card">
      <div className="dish-words">
        <h3>{item.name}</h3>
        <p className="dish-price">₹{item.price}</p>
        <p className="soft">{item.about}</p>
      </div>
      <div className="dish-side" ref={side}>
        <span ref={picture} className="dish-picture">
          <DishArt dish={item.dish} />
        </span>
        {quantity === 0 ? (
          <button
            type="button"
            className="button dish-add"
            aria-label={`Add ${item.name}`}
            onClick={() => {
              onChange(1, picture.current);
            }}
          >
            Add
          </button>
        ) : (
          <div className="dish-add dish-count" role="group" aria-label={`${item.name} in the cart`}>
            <button
              type="button"
              aria-label="One less"
              onClick={() => {
                onChange(-1, null);
              }}
            >
              −
            </button>
            <span aria-live="polite">{quantity}</span>
            <button
              type="button"
              aria-label="One more"
              onClick={() => {
                onChange(1, picture.current);
              }}
            >
              +
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
