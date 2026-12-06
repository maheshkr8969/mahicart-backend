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

// ===== Models =====
const Product = mongoose.model('Product', new mongoose.Schema({
  id: String
}, { strict: false, timestamps: true }));

const Order = mongoose.model('Order', new mongoose.Schema({
  id: String
}, { strict: false, timestamps: true }));

const ReturnRequest = mongoose.model('ReturnRequest', new mongoose.Schema({
  id: { type: String, unique: true, index: true },
  order: { type: String, index: true },
  customerPhone: { type: String, index: true },
  status: { type: String, default: 'Requested' }
}, { strict: false, timestamps: true }));

function phone10(value) {
  return String(value || '').replace(/\D/g, '').slice(-10);
}

function orderPhone(o) {
  const a = o && (o.deliveryAddress || o.address || {});
  return phone10(o && (o.customerPhone || o.phone || o.mobile || a.phone || a.mobile));
}

function trackingLabel(status) {
  return String(status || 'Order Updated')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function appendTracking(order, event) {
  if (!Array.isArray(order.trackingHistory)) order.trackingHistory = [];
  const stamp = Date.now();
  const last = order.trackingHistory[order.trackingHistory.length - 1];
  if (last &&
      String(last.status || '') === String(event.status || '') &&
      String(last.message || '') === String(event.message || '')) return;
  order.trackingHistory.push({
    status: event.status || order.status || 'updated',
    title: event.title || trackingLabel(event.status || order.status),
    message: event.message || 'Your order has been updated by MahiCart.',
    timestamp: stamp
  });
  order.statusUpdatedAt = stamp;
}

// ===== Old JSON Migration =====
async function migrateOldJson() {
  try {
    if (mongoose.connection.readyState !== 1) return;
    const pCount = await Product.countDocuments();
    if (pCount === 0) {
      const f = path.join(__dirname, 'products.json');
      if (fs.existsSync(f)) {
        const data = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (Array.isArray(data) && data.length) {
          await Product.insertMany(data.map(x => {
            const { _id, __v, ...rest } = x || {};
            return { ...rest, id: rest.id || ('p_' + Date.now() + Math.random()) };
          }));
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
  } catch (e) {
    console.log('migrate error', e.message);
  }
}

mongoose.connection.once('open', migrateOldJson);

// ===== Health Check =====
app.get('/', (req, res) => res.json({
  ok: true,
  app: 'MahiCart Backend running - Razorpay + MongoDB'
}));

// ===== Products =====
app.get('/api/products', async (req, res) => {
  try {
    const list = await Product.find().lean();
    res.json(list);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/products', async (req, res) => {
  try {
    const p = req.body || {};
    delete p._id;
    delete p.__v;
    if (!p.id) p.id = 'p_' + Date.now();
    const saved = await Product.findOneAndUpdate(
      { id: String(p.id) },
      { $set: p },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    const list = await Product.find().lean();
    res.json({ ok: true, product: saved, products: list });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.put('/api/products/:id', async (req, res) => {
  try {
    const _body = { ...(req.body || {}) };
    delete _body._id;
    delete _body.__v;
    const updated = await Product.findOneAndUpdate(
      { id: String(req.params.id) },
      { $set: _body },
      { new: true }
    ).lean();
    if (!updated) {
      return res.status(404).json({ ok: false, error: 'Product not found' });
    }
    const list = await Product.find().lean();
    res.json({ ok: true, product: updated, products: list });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.delete('/api/products/:id', async (req, res) => {
  try {
    await Product.deleteOne({ id: String(req.params.id) });
    const list = await Product.find().lean();
    res.json({ ok: true, products: list });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ===== Admin State =====
app.post('/api/admin-state', async (req, res) => {
  try {
    const body = req.body || {};
    let list = body.products;
    if (typeof list === 'string') {
      try { list = JSON.parse(list); } catch (e) { list = null; }
    }
    if (Array.isArray(list)) {
      await Product.deleteMany({});
      if (list.length) {
        await Product.insertMany(list.map(p => {
          const { _id, __v, ...rest } = p || {};
          return { ...rest, id: rest.id || ('p_' + Date.now() + Math.random()) };
        }));
      }
    }
    const products = await Product.find().lean();
    res.json({ ok: true, products });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/admin-state', async (req, res) => {
  const products = await Product.find().lean();
  res.json({ ok: true, products });
});

// ===== Orders =====
app.get('/api/orders', async (req, res) => {
  try {
    const requestedPhone = phone10(req.query.customerPhone);
    const all = await Order.find().lean();
    const list = requestedPhone ? all.filter(o => orderPhone(o) === requestedPhone) : all;
    res.json({ ok: true, orders: list });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/orders', async (req, res) => {
  try {
    const o = req.body || {};
    delete o._id;
    delete o.__v;
    if (!o.id) o.id = 'o_' + Date.now();
    o.createdAt = o.createdAt || Date.now();
    if (!o.status) o.status = 'new_order';
    const existing = await Order.findOne({ id: String(o.id) }).lean();
    if (!existing) {
      o.trackingHistory = Array.isArray(o.trackingHistory) && o.trackingHistory.length ? o.trackingHistory : [];
      appendTracking(o, { status: o.status, title: 'Order Placed', message: 'Your order has been placed successfully.' });
    } else {
      o.trackingHistory = existing.trackingHistory || o.trackingHistory || [];
    }
    const saved = await Order.findOneAndUpdate(
      { id: String(o.id) },
      { $set: o },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    const list = await Order.find().lean();
    res.json({ ok: true, order: saved, orders: list });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ===== Update Order + Tracking History =====
app.put('/api/orders/:id', async (req, res) => {
  try {
    const before = await Order.findOne({ id: String(req.params.id) }).lean();
    if (!before) {
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }
    const body = { ...(req.body || {}) };
    delete body._id;
    delete body.__v;
    const nextStatus = body.status || before.status;
    const statusChanged = String(nextStatus || '') !== String(before.status || '');
    const refundChanged = body.refundStatus !== undefined && String(body.refundStatus || '') !== String(before.refundStatus || '');
    const trackingChanged = ['trackingId','trackingNumber','awb','trackingUrl','courier','courierName','expectedDelivery','expectedDeliveryDate','shipmentStatus','adminShippingMessage'].some(k => body[k] !== undefined && String(body[k] || '') !== String(before[k] || ''));
    body.updatedAt = Date.now();
    if (statusChanged || trackingChanged || refundChanged) {
      const eventStatus = refundChanged ? 'refund_' + String(body.refundStatus).toLowerCase() : (nextStatus || before.status || 'updated');
      const message = refundChanged ? ('Your refund status is now ' + String(body.refundStatus) + '.') : (body.adminShippingMessage || (trackingChanged ? 'Shipping and tracking details were updated.' : 'Your order status is now ' + trackingLabel(eventStatus) + '.'));
      const history = Array.isArray(before.trackingHistory) ? before.trackingHistory.slice() : [];
      if (!history.length) {
        history.push({ status: before.status || 'new_order', title: 'Order Placed', message: 'Your order was placed. Tracking history is available from this update onward.', timestamp: Number(before.createdAt) || Date.parse(before.createdAt || '') || Date.now() });
      }
      const last = history[history.length - 1];
      if (!last || String(last.status || '') !== String(eventStatus) || String(last.message || '') !== String(message)) {
        history.push({ status: eventStatus, title: refundChanged ? 'Refund ' + String(body.refundStatus) : trackingLabel(eventStatus), message, timestamp: Date.now() });
      }
      body.trackingHistory = history;
      body.statusUpdatedAt = Date.now();
    }
    const updated = await Order.findOneAndUpdate({ id: String(req.params.id) }, { $set: body }, { new: true }).lean();
    const list = await Order.find().lean();
    res.json({ ok: true, order: updated, orders: list });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ===== Returns + Refunds =====
app.get('/api/returns', async (req, res) => {
  try {
    const mobile = phone10(req.query.customerPhone);
    const list = mobile ? await ReturnRequest.find({ customerPhone: mobile }).sort({ updatedAt: -1 }).lean() : await ReturnRequest.find().sort({ updatedAt: -1 }).lean();
    res.json({ ok: true, returns: list });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/returns', async (req, res) => {
  try {
    const r = { ...(req.body || {}) };
    delete r._id;
    delete r.__v;
    if (!r.id || !r.order) {
      return res.status(400).json({ ok: false, error: 'Return ID and order ID are required' });
    }
    const order = await Order.findOne({ id: String(r.order) }).lean();
    if (!order) {
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }
    const mobile = phone10(r.customerPhone);
    if (!mobile || orderPhone(order) !== mobile) {
      return res.status(403).json({ ok: false, error: 'Customer mobile does not match this order' });
    }
    r.customerPhone = mobile;
    r.updatedAt = r.updatedAt || new Date().toISOString();
    const saved = await ReturnRequest.findOneAndUpdate({ id: String(r.id) }, { $set: r }, { upsert: true, new: true }).lean();
    res.json({ ok: true, returnRequest: saved });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.put('/api/returns/:id', async (req, res) => {
  try {
    const b = { ...(req.body || {}) };
    delete b._id;
    delete b.__v;
    b.updatedAt = new Date().toISOString();
    const saved = await ReturnRequest.findOneAndUpdate({ id: String(req.params.id) }, { $set: b }, { new: true }).lean();
    if (!saved) {
      return res.status(404).json({ ok: false, error: 'Return request not found' });
    }
    res.json({ ok: true, returnRequest: saved });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ===== Razorpay Refund =====
// Prepaid orders: Razorpay se actual refund initiate hoga.
// COD orders: Bank/UPI se manually refund karke UTR record karein.
app.post('/api/orders/:id/refund', async (req, res) => {
  try {
    if (!process.env.ADMIN_API_KEY) {
      return res.status(503).json({ ok: false, error: 'Refund security is not configured. Set ADMIN_API_KEY on the backend first.' });
    }
    if (String(req.headers['x-admin-key'] || '') !== String(process.env.ADMIN_API_KEY)) {
      return res.status(401).json({ ok: false, error: 'Admin authorization failed.' });
    }
    const order = await Order.findOne({ id: String(req.params.id) });
    if (!order) {
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }
    const method = String(order.paymentMethod || order.payment_method || order.payment || '').toLowerCase();
    if (/cod|cash on delivery/.test(method)) {
      return res.status(400).json({ ok: false, error: 'COD refund must be transferred manually by bank/UPI and recorded with UTR.' });
    }
    const paymentId = order.razorpay_payment_id || order.razorpayPaymentId || order.paymentId || order.payment_id;
    if (!paymentId) {
      return res.status(400).json({ ok: false, error: 'Razorpay payment ID is missing on this order. Verify payment mapping before refund.' });
    }
    const total = Number(order.total || order.grandTotal || order.amount || order.price || 0);
    const amount = Number(req.body && req.body.amount || total);
    if (!Number.isFinite(amount) || amount <= 0 || amount > total) {
      return res.status(400).json({ ok: false, error: 'Invalid refund amount' });
    }
    const refund = await razorpay.payments.refund(String(paymentId), {
      amount: Math.round(amount * 100),
      notes: { order_id: String(order.id), reason: String(req.body && req.body.reason || 'MahiCart order cancellation/return') }
    });
    order.refundAmount = amount;
    order.refundStatus = 'Processing';
    order.razorpayRefundId = refund.id;
    order.refundId = refund.id;
    order.refundUpdatedAt = new Date().toISOString();
    order.trackingHistory = Array.isArray(order.trackingHistory) ? order.trackingHistory : [];
    order.trackingHistory.push({ status: 'refund_processing', title: 'Refund Initiated', message: 'Your refund has been initiated. It will be credited according to the payment provider timeline.', timestamp: Date.now() });
    await order.save();
    res.json({ ok: true, refund, order });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.error && e.error.description || e.message });
  }
});

// ===== Razorpay Create Order =====
app.post('/api/create-order', async (req, res) => {
  try {
    const { amount, customer } = req.body || {};
    const rupees = Number(amount);
    if (!rupees) {
      return res.status(400).json({ success: false, error: 'Invalid amount' });
    }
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

// ===== Razorpay Verify Payment =====
app.post('/api/verify-payment', (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    const body = razorpay_order_id + '|' + razorpay_payment_id;
    const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(body).digest('hex');
    if (expected === razorpay_signature) {
      return res.json({ success: true });
    }
    return res.json({ success: false, error: 'Invalid signature' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ===== Admin Auth =====
app.post('/api/admin/forgot-password', (req, res) => {
  res.json({ ok: true, message: 'Reset link sent if email exists' });
});

app.post('/api/admin/logout', (req, res) => {
  res.json({ ok: true });
});

// ===== Start Server =====
app.listen(PORT, () => {
  console.log('MahiCart Backend running on port ' + PORT);
});
