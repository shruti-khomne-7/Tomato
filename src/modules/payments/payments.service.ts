import { type Database, inTransaction } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { toPaise, toRupees } from '../../shared/money.js';
import type { PaymentEvent, WebhookResult } from './payments.schema.js';

/**
 * Saves the event, the payment and paid_at together, or none of them.
 *
 * The event is inserted first. When the same event arrives twice at once, the second INSERT
 * waits for the first to commit and then inserts nothing, so it is a duplicate. If the first is
 * refused, its row is rolled back and the second is judged afresh.
 */
export async function applyPaymentEvent(
  db: Database,
  event: PaymentEvent,
): Promise<WebhookResult> {
  const supported = event.type === 'payment.succeeded';

  return inTransaction(db, async (tx) => {
    const recorded = await tx.query(
      `INSERT INTO webhook_events (id, type, payload, outcome, reason) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO NOTHING`,
      supported
        ? [event.id, event.type, event, 'APPLIED', null]
        : [event.id, event.type, event, 'IGNORED', 'unsupported event type'],
    );
    if (recorded.rowCount === 0) return 'duplicate';
    if (!supported) return 'ignored';

    // The same row lock as a status change, so paying and cancelling take turns.
    const { rows } = await tx.query<{ total_paise: number; paid_at: Date | null }>(
      'SELECT total_paise, paid_at FROM orders WHERE id = $1 FOR UPDATE',
      [event.data.order_id],
    );
    const [order] = rows;
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'There is no order with this ID');

    // Compared in rupees as sent, so 209.001 is not rounded into a match.
    if (event.data.amount !== toRupees(order.total_paise)) {
      throw new AppError(409, 'AMOUNT_MISMATCH', 'The amount does not match the order total');
    }
    if (order.paid_at !== null) {
      await tx.query(`UPDATE webhook_events SET outcome = 'IGNORED', reason = $2 WHERE id = $1`, [
        event.id,
        'order already paid',
      ]);
      return 'ignored';
    }

    await tx.query(
      'INSERT INTO payments (order_id, amount_paise, webhook_event_id) VALUES ($1, $2, $3)',
      [event.data.order_id, toPaise(event.data.amount), event.id],
    );
    // Only paid_at. A cancelled order stays cancelled, and the restaurant accepts by itself.
    await tx.query('UPDATE orders SET paid_at = now() WHERE id = $1', [event.data.order_id]);
    return 'applied';
  });
}
