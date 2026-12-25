-- Postgres is the source of truth for users, orders, offers, payments and rider load.
-- Rider positions are not here on purpose: they live in Redis (see docs/decisions.md).

-- Everyone who can hold a token. UNIQUE (id, role) lets other tables demand a specific role.
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role          text NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
  name          text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  email         text,
  password_hash text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, role),
  CHECK ((email IS NULL) = (password_hash IS NULL))
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

-- Pickup points. The role column is fixed, so only a restaurant user can have a row here.
CREATE TABLE restaurants (
  id   uuid PRIMARY KEY,
  role text NOT NULL DEFAULT 'restaurant' CHECK (role = 'restaurant'),
  lat  double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng  double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  FOREIGN KEY (id, role) REFERENCES users (id, role)
);

-- active_orders counts accepted, undelivered orders. The CHECK is the last guard on capacity.
CREATE TABLE riders (
  id            uuid PRIMARY KEY,
  role          text NOT NULL DEFAULT 'rider' CHECK (role = 'rider'),
  capacity      integer NOT NULL CHECK (capacity > 0),
  active_orders integer NOT NULL DEFAULT 0,
  FOREIGN KEY (id, role) REFERENCES users (id, role),
  CONSTRAINT riders_load_within_capacity CHECK (active_orders BETWEEN 0 AND capacity)
);

-- Money is whole paise. promised_at is what "late" is measured against.
CREATE TABLE orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       uuid NOT NULL REFERENCES users (id),
  restaurant_id     uuid NOT NULL REFERENCES restaurants (id),
  rider_id          uuid REFERENCES riders (id),
  status            text NOT NULL DEFAULT 'PLACED'
                    CHECK (status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  items             jsonb NOT NULL,
  total_paise       integer NOT NULL CHECK (total_paise > 0),
  dropoff_lat       double precision NOT NULL CHECK (dropoff_lat BETWEEN -90 AND 90),
  dropoff_lng       double precision NOT NULL CHECK (dropoff_lng BETWEEN -180 AND 180),
  idempotency_key   text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 255),
  request_hash      text NOT NULL,
  paid_at           timestamptz,
  promised_at       timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, idempotency_key),
  UNIQUE (id, total_paise),
  CONSTRAINT orders_items_not_empty CHECK (
    CASE WHEN jsonb_typeof(items) = 'array' THEN jsonb_array_length(items) > 0 ELSE false END),
  CONSTRAINT orders_promise_after_creation CHECK (promised_at > created_at),
  CONSTRAINT orders_paid_before_accepted CHECK (status IN ('PLACED','CANCELLED') OR paid_at IS NOT NULL),
  CONSTRAINT orders_rider_matches_status CHECK (
    CASE WHEN status IN ('PLACED','ACCEPTED') THEN rider_id IS NULL
         WHEN status IN ('PICKED_UP','DELIVERED') THEN rider_id IS NOT NULL
         ELSE true END)
);
CREATE INDEX orders_awaiting_rider ON orders (status_changed_at) WHERE status = 'READY' AND rider_id IS NULL;
CREATE INDEX orders_active_by_rider ON orders (rider_id) WHERE status IN ('READY','PICKED_UP');
CREATE INDEX orders_by_restaurant ON orders (restaurant_id, created_at DESC);

-- Written in the same transaction as every status change, so an illegal step rolls both back.
CREATE TABLE order_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders (id),
  from_status text,
  to_status   text NOT NULL,
  actor_id    uuid NOT NULL REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, to_status),
  CONSTRAINT order_events_legal_transition CHECK (
    (from_status IS NULL AND to_status = 'PLACED') OR
    (from_status IS NOT NULL AND (from_status, to_status) IN (
      ('PLACED','ACCEPTED'), ('ACCEPTED','READY'), ('READY','PICKED_UP'), ('PICKED_UP','DELIVERED'),
      ('PLACED','CANCELLED'), ('ACCEPTED','CANCELLED'), ('READY','CANCELLED'))))
);

-- One offer of one order to one rider. expires_at, not the timer job, decides if it is valid.
CREATE TABLE offers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL REFERENCES orders (id),
  rider_id    uuid NOT NULL REFERENCES riders (id),
  status      text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','EXPIRED','CANCELLED')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  resolved_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((status = 'PENDING') = (resolved_at IS NULL))
);
CREATE UNIQUE INDEX offers_one_live_per_order ON offers (order_id) WHERE status IN ('PENDING','ACCEPTED');
CREATE INDEX offers_pending_by_rider ON offers (rider_id) WHERE status = 'PENDING';
CREATE INDEX offers_by_order ON offers (order_id, created_at);

-- One row per provider event. The primary key is what makes a replay harmless.
CREATE TABLE webhook_events (
  id          text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 255),
  type        text NOT NULL,
  payload     jsonb NOT NULL,
  outcome     text NOT NULL CHECK (outcome IN ('APPLIED','IGNORED')),
  reason      text,
  received_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((outcome = 'IGNORED') = (reason IS NOT NULL))
);

-- The two-column foreign key makes the paid amount equal the order total.
CREATE TABLE payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         uuid NOT NULL UNIQUE,
  amount_paise     integer NOT NULL,
  webhook_event_id text NOT NULL UNIQUE REFERENCES webhook_events (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_amount_matches_order FOREIGN KEY (order_id, amount_paise) REFERENCES orders (id, total_paise)
);
