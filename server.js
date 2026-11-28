// MahiCart Backend v2 - Razorpay + Products (Admin -> Sab Mobiles)
// Products: Supabase hai to Supabase me, nahi to products.json file me (Render pe)
// Admin se POST karte hi GET /api/products me sabko dikhega
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Razorpay = require('razorpay');
const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
const PORT = process.env.PORT || 5000;

// ---------- Supabase (optional, permanent storage) ----------
let supabase = null;
try {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY) {
    const { createClient } = require('@supabase/supabase-js');
    supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
    console.log('Supabase connected - products permanent rahenge');
  } else {
    console.log('Supabase nahi hai - products.json file mode (kaam karega, redeploy pe reset ho sakta hai)');
  }
} catch (e) { console.log('Supabase load fail, file mode:', e.message); }

// ---------- File fallback ----------
const FILE = path.join(__dirname, 'products.json');
function fileRead() {
  try { const d = fs.readFileSync(FILE, 'utf8'); const j = JSON.parse(d); return Array.isArray(j) ? j : (j.products || []); }
  catch (e) { return []; }
}
function fileWrite(list) { try { fs.writeFileSync(FILE, JSON.stringify(list, null, 2)); } catch (e) { console.log('file write fail', e.message); } }
function norm(p) {
  if (!p || typeof p !== 'object') return null;
  return {
    id: p.id != null ? p.id : Date.now(),
    name: p.name || 'Product',
    price: Number(p.price) || 0,
    originalPrice: Number(p.originalPrice || p.mrp || p.price) || 0,
    image: p.image || (Array.isArray(p.images) && p.images[0]) || '',
    images: Array.isArray(p.images) ? p.images : (p.image ? [p.image] : []),
    category: p.category || 'General',
    tag: p.tag || '',
    stock: p.stock != null ? p.stock : 100,
    inStock: p.inStock !== false,
    variants: p.variants || [], sizes: p.sizes || [], colors: p.colors || [],
    highlights: p.highlights || [], description: p.description || '',
    freeDelivery: !!p.freeDelivery, cod: !!p.cod, delivery: p.delivery || '',
    active: p.active !== false,
    created_at: p.created_at || new Date().toISOString()
  };
}

// ---------- Products ----------
async function getProducts() {
  if (supabase) {
    const { data, error } = await supabase.from('products').select('*').eq('active', true).order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map(norm).filter(Boolean);
  }
  return fileRead().map(norm).filter(Boolean);
}
async function upsertProduct(p) {
  const item = norm(p);
  if (supabase) {
    const { data, error } = await supabase.from('products').upsert([item], { onConflict: 'id' }).select().single();
    if (error) throw new Error(error.message);
    return norm(data);
  }
  const list = fileRead();
  const idx = list.findIndex(x => String(x.id) === String(item.id));
  if (idx >= 0) list[idx] = item; else list.unshift(item);
  fileWrite(list);
  return item;
}
async function deleteProduct(id) {
  if (supabase) {
    const { error } = await supabase.from('products').update({ active: false }).eq('id', id);
    if (error) throw new Error(error.message);
    return true;
  }
  const list = fileRead().filter(x => String(x.id) !== String(id));
  fileWrite(list);
  return true;
}

app.get('/', (req, res) => res.json({ ok: true, app: 'MahiCart Backend v2 - Razorpay + Products', supabase: !!supabase }));

app.get('/api/products', async (req, res) => {
  try { const products = await getProducts(); res.json({ products, count: products.length }); }
  catch (e) { res.status(500).json({ error: e.message, products: [] }); }
});
app.post('/api/products', async (req, res) => {
  try {
    if (!req.body || !req.body.name) return res.status(400).json({ error: 'Product name chahiye' });
    const product = await upsertProduct(req.body);
    res.json({ ok: true, product });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/products/:id', async (req, res) => {
  try { const product = await upsertProduct({ ...req.body, id: req.params.id }); res.json({ ok: true, product }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/products/:id', async (req, res) => {
  try { await deleteProduct(req.params.id); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- Razorpay (same as before) ----------
const razorpay = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
app.post('/api/create-order', async (req, res) => {
  try {
    const { amount, customer } = req.body;
    const rupees = Number(amount);
    if (!rupees) return res.status(400).json({ error: 'Amount chahiye' });
    const paise = Math.round(rupees * 100);
    const order = await razorpay.orders.create({ amount: paise, currency: 'INR', receipt: 'MC_' + Date.now(), notes: { customer_name: customer?.name || '', customer_phone: customer?.phone || '' } });
    res.json({ id: order.id, order_id: order.id, orderId: order.id, order: { id: order.id, amount: order.amount, currency: order.currency }, amount: order.amount, currency: order.currency, key_id: process.env.RAZORPAY_KEY_ID, keyId: process.env.RAZORPAY_KEY_ID });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/verify-payment', (req, res) => {
  const body = req.body || {};
  const razorpay_order_id = body.razorpay_order_id || body.order_id || (body.order && body.order.id);
  const razorpay_payment_id = body.razorpay_payment_id || body.payment_id;
  const razorpay_signature = body.razorpay_signature || body.signature;
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) return res.status(400).json({ error: 'Payment data adhura hai' });
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(razorpay_order_id + '|' + razorpay_payment_id).digest('hex');
  if (expected !== razorpay_signature) return res.status(400).json({ error: 'Payment verify nahi hua' });
  res.json({ ok: true, payment_id: razorpay_payment_id, razorpay_order_id });
});
app.post('/api/payments/create-order', async (req, res) => {
  try {
    const amount = Math.round(Number(req.body.amount || 0) * 100);
    if (!amount) return res.status(400).json({ error: 'Amount chahiye' });
    const order = await razorpay.orders.create({ amount, currency: 'INR', receipt: 'MC_' + Date.now() });
    res.json({ order: { id: order.id, amount: order.amount, currency: order.currency }, key_id: process.env.RAZORPAY_KEY_ID });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/orders', async (req, res) => res.json([]));
app.listen(PORT, () => console.log('MahiCart Backend v2 running on port ' + PORT));
