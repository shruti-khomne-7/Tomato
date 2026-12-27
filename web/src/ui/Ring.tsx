import { useEffect, useRef, useState } from 'react';
import './ring.css';

interface Props {
  /** The moment on the server's clock when time is up. */
  endsAt: string;
  totalSeconds: number;
  serverNow: () => number;
}

/** A ring that empties until the offer runs out. The seconds inside say the same. */
export function Ring({ endsAt, totalSeconds, serverNow }: Props) {
  const right = useRef<HTMLSpanElement>(null);
  const left = useRef<HTMLSpanElement>(null);
  const [seconds, setSeconds] = useState(totalSeconds);

  // Two halves, each turned out of sight during half of the time. Only transforms move.
  useEffect(() => {
    const total = totalSeconds * 1000;
    const passed = Math.max(0, total - (Date.parse(endsAt) - serverNow()));
    const turns = [right.current, left.current].map((half, index) => {
      const turn = half?.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(180deg)' }],
        { duration: total / 2, delay: (index * total) / 2, fill: 'both' },
      );
      if (turn) turn.currentTime = passed;
      return turn;
    });
    const tick = () => {
      setSeconds(Math.max(0, Math.ceil((Date.parse(endsAt) - serverNow()) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => {
      window.clearInterval(timer);
      for (const turn of turns) turn?.cancel();
    };
    // serverNow only reads a clock, so a new one is no reason to start over.
  }, [endsAt, totalSeconds]);

  return (
    <span className="ring" role="timer" aria-label={`${seconds} seconds left`}>
      <span className="ring-half">
        <span ref={right} />
      </span>
      <span className="ring-half ring-left">
        <span ref={left} />
      </span>
      <span className="ring-seconds" aria-hidden="true">
        {seconds}
      </span>
    </span>
  );
}
