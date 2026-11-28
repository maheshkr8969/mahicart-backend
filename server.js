// MahiCart Backend - Node + Express + Razorpay + Supabase + Twilio
// Run: npm install  ->  npm start
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const Razorpay = require('razorpay');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;

// --- Supabase (Service Role key - kabhi frontend me mat dalna) ---
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

// --- Razorpay ---
const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

// --- Twilio ---
let twilioClient = null;
if (process.env.TWILIO_SID && process.env.TWILIO_AUTH_TOKEN) {
  twilioClient = require('twilio')(process.env.TWILIO_SID, process.env.TWILIO_AUTH_TOKEN);
}

// OTP memory me (production me Redis / DB use karo)
const otpStore = new Map();

// Health check
app.get('/', (req, res) => res.json({ ok: true, app: 'MahiCart Backend running' }));

// 1. PRODUCTS - sabko dikhega
app.get('/api/products', async (req, res) => {
  const { data, error } = await supabase.from('products').select('*').eq('active', true).order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// 2. ADMIN - product add / update / delete (Admin panel se call hoga)
app.post('/api/products', async (req, res) => {
  const { data, error } = await supabase.from('products').insert(req.body).select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});
app.put('/api/products/:id', async (req, res) => {
  const { data, error } = await supabase.from('products').update(req.body).eq('id', req.params.id).select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});
app.delete('/api/products/:id', async (req, res) => {
  const { error } = await supabase.from('products').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

// 3. OTP SEND
app.post('/api/send-otp', async (req, res) => {
  const { mobile } = req.body;
  if (!mobile) return res.status(400).json({ error: 'Mobile chahiye' });
  const otp = String(Math.floor(100000 + Math.random() * 900000));
  otpStore.set(mobile, { otp, exp: Date.now() + 5 * 60 * 1000 });
  try {
    if (twilioClient) {
      await twilioClient.messages.create({ from: process.env.TWILIO_PHONE, to: '+91' + mobile, body: `MahiCart OTP: ${otp} - 5 min me expire hoga.` });
    } else {
      console.log('TEST OTP for', mobile, '=', otp);
    }
    res.json({ ok: true, message: 'OTP bhej diya' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 4. OTP VERIFY
app.post('/api/verify-otp', (req, res) => {
  const { mobile, otp } = req.body;
  const row = otpStore.get(mobile);
  if (!row || row.otp !== String(otp) || Date.now() > row.exp) return res.status(400).json({ error: 'Galat ya expire OTP' });
  otpStore.delete(mobile);
  res.json({ ok: true });
});

// 5. RAZORPAY ORDER CREATE - Frontend yahi call karega
app.post('/api/create-order', async (req, res) => {
  try {
    const { amount, customer } = req.body; // amount in paise, e.g. 49900 = Rs 499
    if (!amount) return res.status(400).json({ error: 'Amount chahiye' });
    const order = await razorpay.orders.create({
      amount: Math.round(amount),
      currency: 'INR',
      receipt: 'MC_' + Date.now(),
      notes: { customer_name: customer?.name || '', customer_phone: customer?.phone || '' }
    });
    res.json({ orderId: order.id, amount: order.amount, currency: order.currency, keyId: process.env.RAZORPAY_KEY_ID });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 6. PAYMENT VERIFY + ORDER SAVE
app.post('/api/verify-payment', async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderData } = req.body;
    const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(razorpay_order_id + '|' + razorpay_payment_id).digest('hex');
    if (expected !== razorpay_signature) return res.status(400).json({ error: 'Payment verify nahi hua' });
    // Order Supabase me save
    const { data, error } = await supabase.from('orders').insert([{
      customer_name: orderData?.customerName || orderData?.name || '',
      phone: orderData?.phone || '',
      address: orderData?.address || '',
      items: orderData?.items || [],
      total: orderData?.total || 0,
      payment_id: razorpay_payment_id,
      razorpay_order_id,
      payment_status: 'paid',
      status: 'Placed'
    }]).select().single();
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true, order: data });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 7. ORDERS LIST - Admin Order Center ke liye
app.get('/api/orders', async (req, res) => {
  const { data, error } = await supabase.from('orders').select('*').order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// 8. ORDER STATUS UPDATE - Admin se
app.put('/api/orders/:id', async (req, res) => {
  const { data, error } = await supabase.from('orders').update(req.body).eq('id', req.params.id).select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.listen(PORT, () => console.log('MahiCart Backend running on port ' + PORT));
