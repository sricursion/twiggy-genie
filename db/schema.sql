-- Safe to run on every deploy: tables are created only if they do not exist.

create table if not exists cities (
  name text primary key,
  lat  double precision not null,
  lng  double precision not null
);

create table if not exists restaurants (
  id          text primary key,
  name        text not null,
  city        text not null references cities(name),
  cuisine     text not null,
  description text not null,
  lat         double precision not null,
  lng         double precision not null,
  rating      double precision not null,
  open_hours  text not null,
  is_open     boolean not null,
  price_band  int not null
);
create index if not exists restaurants_city on restaurants(city);

create table if not exists dishes (
  id            text primary key,
  restaurant_id text not null references restaurants(id),
  name          text not null,
  veg_type      text not null check (veg_type in ('veg', 'egg', 'nonveg')),
  jain_friendly boolean not null,
  spice_level   int not null,
  allergens     text[] not null,
  price         int not null check (price > 0),
  prep_minutes  int not null,
  rating        double precision not null
);
create index if not exists dishes_restaurant on dishes(restaurant_id);

create table if not exists users (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('member', 'guest', 'eval')),
  name            text not null,
  email           text unique,
  password_hash   text,
  diet            text not null check (diet in ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens       text[] not null default '{}',
  other_allergens text[] not null default '{}',
  city            text not null,
  address         text not null,
  lat             double precision,
  lng             double precision,
  budget          int check (budget > 0),
  profile_version int not null default 1,
  created_at      timestamptz not null default now()
);

-- Only the SHA-256 of a token is stored.
create table if not exists tokens (
  token_hash text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  kind       text not null check (kind in ('session', 'mcp')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists tokens_user on tokens(user_id);

create table if not exists carts (
  user_id       uuid primary key references users(id) on delete cascade,
  restaurant_id text references restaurants(id),
  version       int not null default 0
);

create table if not exists cart_items (
  user_id  uuid not null references carts(user_id) on delete cascade,
  dish_id  text not null references dishes(id),
  quantity int not null check (quantity between 1 and 50),
  -- In a group order: [{name, quantity}] for each friend. The rest is the owner's.
  added_by jsonb not null default '[]',
  added_at timestamptz not null default clock_timestamp(),
  primary key (user_id, dish_id)
);

create table if not exists confirmations (
  id              text primary key,
  user_id         uuid not null references users(id) on delete cascade,
  status          text not null default 'ACTIVE'
                  check (status in ('ACTIVE', 'SUPERSEDED', 'INVALIDATED', 'CONSUMED')),
  cart_version    int not null,
  profile_version int not null,
  restaurant_id   text not null references restaurants(id),
  address         text not null,
  lines           jsonb not null,
  total           int not null,
  eta_minutes     int,
  travel_minutes  int,
  ack_reasons     text[] not null default '{}',
  ack_code        text,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null
);
create index if not exists confirmations_user on confirmations(user_id, status);

-- An order row cannot exist without a confirmation, and a confirmation can
-- back at most one order. This holds even if the application code is wrong.
create table if not exists orders (
  id                text primary key,
  user_id           uuid not null references users(id) on delete cascade,
  confirmation_id   text not null unique references confirmations(id),
  restaurant_id     text not null references restaurants(id),
  restaurant_name   text not null,
  address           text not null,
  lines             jsonb not null,
  total             int not null,
  eta_minutes       int,
  placed_at         timestamptz not null default now(),
  cancelled_at      timestamptz
);
create index if not exists orders_user on orders(user_id, placed_at desc);

-- The simulator writes the whole timeline when the order is placed.
-- The current status is the latest row whose time has passed.
create table if not exists order_events (
  order_id text not null references orders(id) on delete cascade,
  status   text not null check (status in
           ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  at       timestamptz not null,
  primary key (order_id, status)
);

create table if not exists chat_messages (
  id         text not null,
  user_id    uuid not null references users(id) on delete cascade,
  role       text not null check (role in ('user', 'assistant')),
  parts      jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);

create table if not exists group_links (
  code       text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null
);

create table if not exists rate_limits (
  key          text not null,
  window_start timestamptz not null,
  hits         int not null,
  primary key (key, window_start)
);
-- Assistants that sign in with OAuth, and the short-lived codes they trade for a token.
create table if not exists oauth_clients (
  id            text primary key,
  name          text not null,
  redirect_uris text[] not null,
  created_at    timestamptz not null default now()
);
create table if not exists oauth_codes (
  code_hash    text primary key,
  client_id    text not null references oauth_clients(id) on delete cascade,
  user_id      uuid not null references users(id) on delete cascade,
  redirect_uri text not null,
  challenge    text not null,
  expires_at   timestamptz not null
);
delete from oauth_codes where expires_at < now();

-- Old counters are of no use.
delete from rate_limits where window_start < now() - interval '2 days';
