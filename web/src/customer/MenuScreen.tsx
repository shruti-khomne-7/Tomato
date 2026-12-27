import { type CSSProperties, useEffect, useRef, useState } from 'react';
import type { Order } from '../../../src/modules/orders/orders.schema.js';
import { promisedMinutes } from '../../../src/modules/tracking/eta.js';
import { call } from '../api.js';
import { mayMove } from '../town/choice.js';
import { HOME } from '../town/plan.js';
import { roadKm } from '../town/streets.js';
import { distance } from '../track/describeOrder.js';
import { type Dish, DishArt, VegMark } from '../ui/Dishes.js';
import { inColours, KITCHENS, kitchenAt, placeOf } from '../visit/names.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import { type Cart, cartItems, type MenuItem, MENUS } from './menu.js';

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

const EMPTY: Cart = { kitchen: 0, amounts: {} };

export function MenuScreen({ onOrdered }: { onOrdered: (order: Order) => void }) {
  const { visit, refresh } = useOpenVisit();
  const [shown, setShown] = useState(0);
  const [isVegOnly, setIsVegOnly] = useState(false);
  const [cart, setCart] = useState<Cart>(EMPTY);
  /** A dish from another restaurant, until the visitor decides about the cart. */
  const [other, setOther] = useState<MenuItem | null>(null);
  const [isPlacing, setIsPlacing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const cartBar = useRef<HTMLDivElement>(null);
  /** Kept until the order is placed, so pressing again after an error cannot order twice. */
  const orderKey = useRef<string | null>(null);

  const kitchen = kitchenAt(shown);
  const items = cartItems(cart);
  const count = items.reduce((sum, { quantity }) => sum + quantity, 0);
  const total = items.reduce((sum, { quantity, price }) => sum + quantity * price, 0);
  const isMine = cart.kitchen === shown;
  const inCart = (Object.keys(cart.amounts) as Dish[]).filter((dish) => (cart.amounts[dish] ?? 0) > 0).slice(-4);

  const change = (item: MenuItem, by: number, picture: Element | null) => {
    if (count > 0 && !isMine) {
      setOther(item);
      return;
    }
    orderKey.current = null;
    setCart(({ amounts }) => {
      const before = isMine ? amounts : {};
      const next = Math.min(20, Math.max(0, (before[item.dish] ?? 0) + by));
      return { kitchen: shown, amounts: { ...before, [item.dish]: next } };
    });
    if (by > 0 && picture && cartBar.current) flyToCart(picture, cartBar.current);
  };
  const startAgain = () => {
    if (other) {
      orderKey.current = null;
      setCart({ kitchen: shown, amounts: { [other.dish]: 1 } });
    }
    setOther(null);
  };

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
        restaurant_id: (cast.restaurants[cart.kitchen] ?? cast.restaurant).id,
        items,
        delivery: placeOf(cast, HOME),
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

  const promise = promisedMinutes(placeOf(visit.cast, kitchen.at), placeOf(visit.cast, HOME));
  const menu = (MENUS[shown] ?? [])
    .map(({ name, items: dishes }) => ({ name, dishes: dishes.filter(({ isVeg }) => isVeg || !isVegOnly) }))
    .filter(({ dishes }) => dishes.length > 0);
  const inWindow = (MENUS[shown] ?? []).flatMap(({ items: dishes }) => dishes).slice(0, 4);

  return (
    <div className="shop" style={inColours(kitchen.colour) as CSSProperties}>
      <div className="shop-tabs" role="group" aria-label="Restaurant">
        {KITCHENS.map(({ name, area, colour }, index) => (
          <button
            key={name}
            type="button"
            className="shop-tab"
            aria-pressed={index === shown}
            style={inColours(colour) as CSSProperties}
            onClick={() => {
              setShown(index);
            }}
          >
            <strong>{name}</strong>
            <span>{area}</span>
          </button>
        ))}
      </div>
      <header className="shop-front">
        <div className="shop-in" key={shown}>
          <div>
            <h1>{kitchen.name}</h1>
            <p>{kitchen.cooks}</p>
            <p className="shop-facts">
              {kitchen.area}, {distance(roadKm(kitchen.at, HOME))} by road. At your door within {promise} minutes.
            </p>
          </div>
          <div className="shop-dishes">
            {inWindow.map(({ dish }) => (
              <DishArt key={dish} dish={dish} size={150} />
            ))}
          </div>
        </div>
      </header>
      <div className="page menu-page">
        <div className="menu-tools">
          <h2>Menu</h2>
          <button
            type="button"
            className="veg-only"
            aria-pressed={isVegOnly}
            onClick={() => {
              setIsVegOnly(!isVegOnly);
            }}
          >
            <VegMark isVeg /> Only vegetarian
          </button>
        </div>
        <div className="menu-parts">
        {menu.map(({ name, dishes }) => (
          <section
            key={`${shown} ${name}`}
            aria-label={name}
            className="menu-part"
            style={{ '--dishes': Math.min(3, dishes.length) } as CSSProperties}
          >
            <h3>{name}</h3>
            <ul className="menu">
              {dishes.map((item) => (
                <DishCard
                  key={item.dish}
                  item={item}
                  quantity={isMine ? (cart.amounts[item.dish] ?? 0) : 0}
                  onChange={(by, picture) => {
                    change(item, by, picture);
                  }}
                />
              ))}
            </ul>
          </section>
        ))}
        </div>
      </div>
      <div className="cart" ref={cartBar} data-open={count > 0}>
        <div className="cart-in">
          <ul className="cart-dishes" aria-hidden="true">
            {inCart.map((dish) => (
              // A new amount is a new picture, so it pops once.
              <li key={`${dish} ${cart.amounts[dish] ?? 0}`}>
                <DishArt dish={dish} size={44} />
              </li>
            ))}
          </ul>
          <p>
            <strong className="cart-total">
              <CountingTotal total={total} />
            </strong>{' '}
            <span aria-live="polite">
              {count === 0
                ? 'Your cart is empty'
                : `${count} ${count === 1 ? 'item' : 'items'} from ${kitchenAt(cart.kitchen).name}`}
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
      {other && (
        <OtherKitchen
          from={kitchenAt(cart.kitchen).name}
          to={kitchen.name}
          dish={other.name}
          onKeep={() => {
            setOther(null);
          }}
          onStartAgain={startAgain}
        />
      )}
    </div>
  );
}

/** One rider brings food from one restaurant, so a cart cannot be mixed. */
function OtherKitchen(props: {
  from: string;
  to: string;
  dish: string;
  onKeep: () => void;
  onStartAgain: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="ask" aria-labelledby="ask-title" onClose={props.onKeep}>
      <h2 id="ask-title">Start a new cart?</h2>
      <p>
        Your cart has food from {props.from}. One order comes from one restaurant, so adding{' '}
        {props.dish} from {props.to} empties it.
      </p>
      <div className="ask-buttons">
        <button type="button" className="button button-main" onClick={props.onStartAgain}>
          Empty it and add {props.dish}
        </button>
        <button type="button" className="button" onClick={props.onKeep}>
          Keep my cart
        </button>
      </div>
    </dialog>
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
        <VegMark isVeg={item.isVeg} />
        <h4>{item.name}</h4>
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
