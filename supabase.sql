-- Supabase SQL Editor me paste karke Run karo
create table if not exists products (
  id bigint generated always as identity primary key,
  name text not null,
  price int not null,
  mrp int,
  images jsonb default '[]',
  category text,
  stock int default 100,
  description text,
  active boolean default true,
  created_at timestamptz default now()
);
create table if not exists orders (
  id bigint generated always as identity primary key,
  customer_name text,
  phone text,
  address text,
  items jsonb default '[]',
  total int default 0,
  payment_id text,
  razorpay_order_id text,
  payment_status text default 'pending',
  status text default 'Placed',
  courier text,
  awb text,
  tracking_url text,
  created_at timestamptz default now()
);
alter table products enable row level security;
alter table orders enable row level security;
create policy "public read products" on products for select using (true);
create policy "public read orders" on orders for select using (true);
-- NOTE: Service Role key se backend sab kar lega, isliye insert/update policy ki zarurat nahi
