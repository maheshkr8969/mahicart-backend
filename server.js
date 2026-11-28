// MahiCart Backend - Razorpay ONLY (No Supabase, No Twilio for now)
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const Razorpay = require('razorpay');
const app = express();
app.use(cors());
app.use(express.json());
const PORT = process.env.PORT || 5000;
const razorpay = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
app.get('/', (req,res)=>res.json({ok:true, app:'MahiCart Backend running - Razorpay Only'}));
app.post('/api/create-order', async (req,res)=>{
  try{
    const {amount, customer} = req.body;
    // Frontend rupees bhejta hai (709), Razorpay ko paise chahiye (70900)
    const rupees = Number(amount);
    if(!rupees) return res.status(400).json({error:'Amount chahiye'});
    const paise = Math.round(rupees * 100);
    const order = await razorpay.orders.create({ amount: paise, currency:'INR', receipt:'MC_'+Date.now(), notes:{customer_name: customer?.name||'', customer_phone: customer?.phone||''} });
    // Frontend 3 format accept karta hai: id / order.id / order_id - teeno bhejo
    res.json({id: order.id, order_id: order.id, orderId: order.id, order:{id: order.id, amount: order.amount, currency: order.currency}, amount: order.amount, currency: order.currency, key_id: process.env.RAZORPAY_KEY_ID, keyId: process.env.RAZORPAY_KEY_ID});
  }catch(e){ res.status(500).json({error:e.message}); }
});
app.post('/api/verify-payment', (req,res)=>{
  const body = req.body || {};
  const razorpay_order_id = body.razorpay_order_id || body.order_id || (body.order && body.order.id);
  const razorpay_payment_id = body.razorpay_payment_id || body.payment_id;
  const razorpay_signature = body.razorpay_signature || body.signature;
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(razorpay_order_id+'|'+razorpay_payment_id).digest('hex');
  if(expected!==razorpay_signature) return res.status(400).json({error:'Payment verify nahi hua'});
  res.json({ok:true, payment_id: razorpay_payment_id, razorpay_order_id});
});
app.post('/api/payments/create-order', async (req,res)=>{ try{ const amount = Math.round(Number(req.body.amount||0) * 100); /* rupees to paise */ if(!amount) return res.status(400).json({error:'Amount chahiye'}); const order = await razorpay.orders.create({ amount, currency:'INR', receipt:'MC_'+Date.now() }); res.json({order:{id:order.id, amount:order.amount, currency:order.currency}, key_id: process.env.RAZORPAY_KEY_ID}); }catch(e){ res.status(500).json({error:e.message}); } });
app.get('/api/products', (req,res)=>res.json([]));
app.get('/api/orders', (req,res)=>res.json([]));
app.listen(PORT, ()=>console.log('MahiCart Backend running on port '+PORT));
