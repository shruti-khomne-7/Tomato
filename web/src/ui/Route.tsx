import type { CSSProperties } from 'react';
import { RESTAURANT_AT } from '../track/describeOrder.js';
import { House, Scooter, Shop } from './Drawings.js';
import './route.css';

interface Props {
  /** From 0 to 1, or null while there is no rider to show. */
  covered: number | null;
  isDelivered?: boolean;
  /** False when the position may be out of date. */
  isLive?: boolean;
}

/** The rider's way to the restaurant and on to the customer. It fills behind them. */
export function Route({ covered, isDelivered = false, isLive = true }: Props) {
  const label = isDelivered
    ? 'The rider has covered the whole way'
    : covered === null
      ? 'No rider on the way yet'
      : `The rider has covered ${Math.round(covered * 100)}% of the way`;
  const style = { '--covered': isDelivered ? 1 : (covered ?? 0), '--shop': RESTAURANT_AT } as CSSProperties;
  const state = isDelivered ? 'route-done' : isLive ? '' : 'route-stale';
  return (
    <div className={`route ${state}`} style={style}>
      <div className="route-line" role="img" aria-label={label}>
        <span className="route-covered" />
        <span className="route-stop route-shop">
          <Shop size={44} />
        </span>
        <span className="route-stop route-home">
          <House size={44} />
        </span>
        {covered !== null && (
          <span className="route-carrier">
            <span className="route-rider">
              <Scooter size={64} />
            </span>
          </span>
        )}
      </div>
      <div className="route-names" aria-hidden="true">
        <span className="route-name-shop">Restaurant</span>
        <span>You</span>
      </div>
    </div>
  );
}
