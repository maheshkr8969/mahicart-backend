// MahiCart Backend - Razorpay + MongoDB (Render + MongoDB Atlas)
// Purana JSON wala system hataya gaya hai, ab sab MongoDB me save hoga
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Razorpay = require('razorpay');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

const PORT = process.env.PORT || 5000;

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET
});

// ===== MongoDB Connect =====
if (!process.env.MONGO_URI) {
  console.log('MONGO_URI missing - Render Environment me MONGO_URI dalo');
} else {
  mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('MongoDB Connected - MahiCart'))
    .catch(e => console.log('MongoDB Error', e.message));
}

// ===== Models - strict:false taaki purane sare fields (margin, costPrice, image, etc) save hon =====
const Product = mongoose.model('Product', new mongoose.Schema({
  id: String
}, { strict: false, timestamps: true }));

const Order = mongoose.model('Order', new mongoose.Schema({
  id: String
}, { strict: false, timestamps: true }));

// ===== Ek baar purana products.json / orders.json MongoDB me daalna (Migration) =====
async function migrateOldJson() {
  try {
    if (mongoose.connection.readyState !== 1) return;
    const pCount = await Product.countDocuments();
    if (pCount === 0) {
      const f = path.join(__dirname, 'products.json');
      if (fs.existsSync(f)) {
        const data = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (Array.isArray(data) && data.length) {
          await Product.insertMany(data.map(x => { const { _id, __v, ...rest } = x || {}; return { ...rest, id: rest.id || ('p_' + Date.now() + Math.random()) }; }));
          console.log('Migrated old products.json -> MongoDB:', data.length);
        }
      }
    }
    const oCount = await Order.countDocuments();
    if (oCount === 0) {
      const f = path.join(__dirname, 'orders.json');
      if (fs.existsSync(f)) {
        const data = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (Array.isArray(data) && data.length) {
          await Order.insertMany(data);
          console.log('Migrated old orders.json -> MongoDB:', data.length);
        }
      }
    }
  } catch (e) { console.log('migrate error', e.message); }
}
mongoose.connection.once('open', migrateOldJson);

// ===== Health Check =====
app.get('/', (req, res) => res.json({ ok: true, app: 'MahiCart Backend running - Razorpay + MongoDB' }));

// ===== Products =====
// GET - Shopping App yahin se product lega
app.get('/api/products', async (req, res) => {
  try {
    const list = await Product.find().lean();
    res.json(list);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST - Admin yahin se product save karega (naya + update dono)
app.post('/api/products', async (req, res) => {
  try {
    const p = req.body || {};
    delete p._id; delete p.__v;
    if (!p.id) p.id = 'p_' + Date.now();
    const saved = await Product.findOneAndUpdate(
      { id: String(p.id) },
      { $set: p },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    const list = await Product.find().lean();
    res.json({ ok: true, product: saved, products: list });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// PUT - Admin se product edit karne par
app.put('/api/products/:id', async (req, res) => {
  try {
    const _body = { ...(req.body || {}) }; delete _body._id; delete _body.__v;
    const updated = await Product.findOneAndUpdate(
      { id: String(req.params.id) },
      { $set: _body },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ ok: false, error: 'Product not found' });
    const list = await Product.find().lean();
    res.json({ ok: true, product: updated, products: list });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// DELETE - Admin se delete karne par backend se bhi delete hoga
app.delete('/api/products/:id', async (req, res) => {
  try {
    await Product.deleteOne({ id: String(req.params.id) });
    const list = await Product.find().lean();
    res.json({ ok: true, products: list });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ===== Admin State (Admin ka full list sync) =====
app.post('/api/admin-state', async (req, res) => {
  try {
    const body = req.body || {};
    let list = body.products;
    if (typeof list === 'string') {
      try { list = JSON.parse(list); } catch (e) { list = null; }
    }
    if (Array.isArray(list)) {
      // Purana list saaf karke naya list dalo - Admin ka full sync
      await Product.deleteMany({});
      if (list.length) {
        await Product.insertMany(list.map(p => { const { _id, __v, ...rest } = p || {}; return { ...rest, id: rest.id || ('p_' + Date.now() + Math.random()) }; }));
      }
    }
    const products = await Product.find().lean();
    res.json({ ok: true, products });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/admin-state', async (req, res) => {
  const products = await Product.find().lean();
  res.json({ ok: true, products });
});

// ===== Orders =====
app.get('/api/orders', async (req, res) => {
  try {
    const list = await Order.find().lean();
    res.json(list);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/orders', async (req, res) => {
  try {
    const o = req.body || {};
    delete o._id; delete o.__v;
    if (!o.id) o.id = 'o_' + Date.now();
    o.createdAt = o.createdAt || Date.now();
    if (!o.status) o.status = 'placed';
    const saved = await Order.findOneAndUpdate(
      { id: String(o.id) },
      { $set: o },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    const list = await Order.find().lean();
    res.json({ ok: true, order: saved, orders: list });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.put('/api/orders/:id', async (req, res) => {
  try {
    const updated = await Order.findOneAndUpdate(
      { id: String(req.params.id) },
      { $set: (() => { const b = { ...(req.body || {}) }; delete b._id; delete b.__v; b.updatedAt = Date.now(); return b; })() },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ ok: false, error: 'Order not found' });
    const list = await Order.find().lean();
    res.json({ ok: true, order: updated, orders: list });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ===== Razorpay - Jaisa tha waisa hi =====
app.post('/api/create-order', async (req, res) => {
  try {
    const { amount, customer } = req.body || {};
    const rupees = Number(amount);
    if (!rupees) return res.status(400).json({ success: false, error: 'Invalid amount' });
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
