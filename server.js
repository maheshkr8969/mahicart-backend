// MahiCart Backend - Razorpay ONLY (No Supabase, No Twilio for now)
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Razorpay = require('razorpay');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;

// Razorpay - agar keys na hon to bhi backend crash na ho
let razorpay = null;
try {
  if (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
    razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    });
  } else {
    console.log('Razorpay keys missing - payment routes will return error, products/orders will still work');
  }
} catch (e) { console.log('Razorpay init failed:', e.message); }

// ===== File Storage =====
const PRODUCTS_FILE = path.join(__dirname, 'products.json');
const ORDERS_FILE = path.join(__dirname, 'orders.json');

function loadFile(file) {
  try {
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(data)) return data;
    }
  } catch (e) { console.log('load error', file, e.message); }
  return [];
}
function saveFile(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }
  catch (e) { console.log('save error', file, e.message); }
}

let products = loadFile(PRODUCTS_FILE);
let orders = loadFile(ORDERS_FILE);

// ===== Health Check =====
app.get('/', (req, res) => res.json({ ok: true, app: 'MahiCart Backend running - Razorpay Only' }));

// ===== Products =====
// GET - Shopping App yahin se product lega
app.get('/api/products', (req, res) => res.json(products));

// POST - Admin yahin se product save karega (naya + update dono)
app.post('/api/products', (req, res) => {
  const p = req.body || {};
  if (!p.id) p.id = 'p_' + Date.now();
  const idx = products.findIndex(x => String(x.id) === String(p.id));
  if (idx >= 0) products[idx] = { ...products[idx], ...p };
  else products.push(p);
  saveFile(PRODUCTS_FILE, products);
  res.json({ ok: true, product: p, products });
});

// PUT - Admin se product edit karne par
app.put('/api/products/:id', (req, res) => {
  const idx = products.findIndex(x => String(x.id) === String(req.params.id));
  if (idx < 0) return res.status(404).json({ ok: false, error: 'Product not found' });
  products[idx] = { ...products[idx], ...(req.body || {}) };
  saveFile(PRODUCTS_FILE, products);
  res.json({ ok: true, product: products[idx], products });
});

// DELETE - Admin se delete karne par backend se bhi delete hoga
app.delete('/api/products/:id', (req, res) => {
  products = products.filter(x => String(x.id) !== String(req.params.id));
  saveFile(PRODUCTS_FILE, products);
  res.json({ ok: true, products });
});

// ===== Admin State (Admin ka full list sync) =====
app.post('/api/admin-state', (req, res) => {
  const body = req.body || {};
  let list = body.products;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (e) { list = null; }
  }
  if (Array.isArray(list)) {
    products = list;
    saveFile(PRODUCTS_FILE, products);
  }
  res.json({ ok: true, products });
});
app.get('/api/admin-state', (req, res) => res.json({ ok: true, products }));

// ===== Orders =====
app.get('/api/orders', (req, res) => res.json(orders));

app.post('/api/orders', (req, res) => {
  const o = req.body || {};
  if (!o.id) o.id = 'o_' + Date.now();
  o.createdAt = o.createdAt || Date.now();
  if (!o.status) o.status = 'placed';
  const idx = orders.findIndex(x => String(x.id) === String(o.id));
  if (idx >= 0) orders[idx] = { ...orders[idx], ...o };
  else orders.push(o);
  saveFile(ORDERS_FILE, orders);
  res.json({ ok: true, order: o, orders });
});

app.put('/api/orders/:id', (req, res) => {
  const idx = orders.findIndex(x => String(x.id) === String(req.params.id));
  if (idx < 0) return res.status(404).json({ ok: false, error: 'Order not found' });
  orders[idx] = { ...orders[idx], ...(req.body || {}), updatedAt: Date.now() };
  saveFile(ORDERS_FILE, orders);
  res.json({ ok: true, order: orders[idx], orders });
});

// ===== Razorpay =====
app.post('/api/create-order', async (req, res) => {
  try {
    const { amount, customer } = req.body || {};
    // Frontend rupees bhejta hai (709), Razorpay ko paise chahiye (70900)
    const rupees = Number(amount);
    if (!rupees) return res.status(400).json({ success: false, error: 'Invalid amount' });
    if (!razorpay) return res.status(500).json({ success: false, error: 'Razorpay keys not configured on server' });
    const order = await razorpay.orders.create({
      amount: Math.round(rupees * 100),
      currency: 'INR',
      receipt: 'mc_' + Date.now(),
      notes: { customer: String(customer || '') }
    });
    res.json({ success: true, order });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/verify-payment', (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    const body = razorpay_order_id + '|' + razorpay_payment_id;
    if (!process.env.RAZORPAY_KEY_SECRET) return res.json({ success: false, error: 'Razorpay secret not configured' });
    const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(body).digest('hex');
    if (expected === razorpay_signature) return res.json({ success: true });
    return res.json({ success: false, error: 'Invalid signature' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ===== Admin Auth (purane Admin HTML ke liye, crash na ho isliye) =====
app.post('/api/admin/forgot-password', (req, res) => res.json({ ok: true, message: 'Reset link sent if email exists' }));
app.post('/api/admin/logout', (req, res) => res.json({ ok: true }));

// ===== Start Server - Sabse Last Me =====
app.listen(PORT, () => console.log('MahiCart Backend running on port ' + PORT));
