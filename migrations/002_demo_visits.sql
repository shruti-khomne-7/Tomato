-- One visitor of the showcase, and the sample users made for them. Everything here is temporary:
-- when a visit ends, its users and their orders are deleted.
CREATE TABLE demo_visits (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Only a hash, so reading the database does not let anyone into a visit.
  key_hash     text NOT NULL UNIQUE,
  casts        integer NOT NULL DEFAULT 0,
  started_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE demo_users (
  user_id  uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  visit_id uuid NOT NULL REFERENCES demo_visits (id) ON DELETE CASCADE,
  -- A rush creates many orders at once. They are counted, not listed.
  purpose  text NOT NULL DEFAULT 'sample' CHECK (purpose IN ('sample', 'rush'))
);
CREATE INDEX demo_users_by_visit ON demo_users (visit_id);

-- Each group of sample users gets its own place on the map, one after the other.
CREATE SEQUENCE demo_places;
