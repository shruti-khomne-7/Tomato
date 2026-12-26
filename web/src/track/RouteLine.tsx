import type { CSSProperties } from 'react';
import type { Ripeness } from './describeOrder.js';

interface Props {
  /** From 0 to 1, or null while there is no rider to show. */
  covered: number | null;
  ripeness: Ripeness;
  /** False when the position may be out of date. */
  isLive: boolean;
}

/** The rider's way to the restaurant and on to the customer, as one straight line. */
export function RouteLine({ covered, ripeness, isLive }: Props) {
  const label =
    covered === null
      ? 'No rider on the way yet'
      : `The rider has covered ${Math.round(covered * 100)}% of the way`;
  const style = { '--covered': covered ?? 0 } as CSSProperties;

  return (
    <div className={`route route-${ripeness}${isLive ? '' : ' route-stale'}`} style={style}>
      <div className="route-line" role="img" aria-label={label}>
        <span className="route-covered" />
        <span className="route-stop route-stop-restaurant" />
        <span className="route-stop route-stop-home" />
        {covered !== null && <span className="route-rider" />}
      </div>
      <div className="route-names" aria-hidden="true">
        <span>Rider</span>
        <span className="route-name-restaurant">Restaurant</span>
        <span className="route-name-home">You</span>
      </div>
    </div>
  );
}
