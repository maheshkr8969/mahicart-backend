// ============================================================
// MAHICART COMPLETE BACKEND - server.js
// Node.js + Express + MongoDB + Razorpay
// PART 1-5 COMBINED + FIXES
// Fixes: 50mb limit, webhook raw-body, GET /api/orders adminAuth,
// tracking history bug, refund amount cap + fail handling,
// return cancel -> order status sync
// ============================================================
require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const Razorpay = require("razorpay");
const app = express();
app.use(cors({ origin: process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(",") : true, credentials: true }));
// Webhook ko JSON parser se pehle raw chahiye - isliye webhook route yahan define hoga, neeche verify ke liye function baad me use hoga
// NOTE: webhook handler neeche PART 5 me hai, yahan sirf raw parser ke liye placeholder - asli handler PART 5 me express.raw ke saath dobara register hoga
app.use("/api/razorpay/webhook", express.raw({ type: "application/json" }));
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));
const PORT = process.env.PORT || 10000;
const MONGO_URI = process.env.MONGO_URI;
const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_API_KEY = process.env.ADMIN_API_KEY;
if (!MONGO_URI) throw new Error("MONGO_URI missing");
if (!JWT_SECRET) throw new Error("JWT_SECRET missing");
mongoose.set("strictQuery", true);
mongoose.connect(MONGO_URI).then(() => console.log("MongoDB Connected")).catch(err => { console.error("MongoDB Connection Error:", err); process.exit(1); });
const { Schema, model } = mongoose;
const schemaOptions = { timestamps: true, strict: false, minimize: false };
function makeModel(name, fields = {}) { return mongoose.models[name] || model(name, new Schema(fields, schemaOptions)); }
const Product = makeModel("Product", { id: { type: String, unique: true, sparse: true, index: true }, name: String, title: String, description: String, price: Number, originalPrice: Number, costPrice: Number, images: [String], image: String, category: String, stock: { type: Number, default: 0 }, inStock: { type: Boolean, default: true }, active: { type: Boolean, default: true } });
const Order = makeModel("Order", { id: { type: String, unique: true, sparse: true, index: true }, orderId: String, customerName: String, customerPhone: { type: String, index: true }, customerAccessTokenHash: { type: String, index: true }, customerEmail: String, deliveryAddress: Schema.Types.Mixed, items: [Schema.Types.Mixed], total: Number, amount: Number, subtotal: Number, deliveryCharge: Number, discount: Number, platformFee: Number, costPrice: Number, margin: Number, profit: Number, paymentMethod: String, paymentStatus: { type: String, default: "pending" }, paymentId: String, razorpayOrderId: String, status: { type: String, default: "new_order", index: true }, trackingId: String, trackingUrl: String, courier: String, shipping: Schema.Types.Mixed, trackingHistory: [Schema.Types.Mixed], refundStatus: String, refundAmount: Number, refundId: String, refundReference: String, cancellation: Schema.Types.Mixed, returnStatus: String });
const ReturnRequest = makeModel("ReturnRequest", { returnId: { type: String, unique: true, sparse: true }, orderId: { type: String, index: true }, customerPhone: { type: String, index: true }, customerName: String, reason: String, description: String, images: [String], quantity: Number, status: { type: String, default: "requested", index: true }, refundAmount: Number, refundStatus: String, adminNote: String, pickupDetails: Schema.Types.Mixed, resolution: String });
const Payment = makeModel("Payment", { orderId: { type: String, index: true }, razorpayOrderId: { type: String, index: true }, razorpayPaymentId: { type: String, index: true }, amount: Number, currency: { type: String, default: "INR" }, method: String, status: { type: String, default: "created", index: true }, signatureVerified: Boolean, raw: Schema.Types.Mixed });
const Refund = makeModel("Refund", { orderId: { type: String, index: true }, returnId: String, amount: Number, method: String, status: { type: String, default: "pending", index: true }, razorpayRefundId: String, utr: String, bankReference: String, note: String, processedAt: Date });
const Customer = makeModel("Customer", { name: String, phone: { type: String, unique: true, sparse: true, index: true }, email: { type: String, index: true }, addresses: [Schema.Types.Mixed], active: { type: Boolean, default: true } });
const Category = makeModel("Category", { name: { type: String, index: true }, title: String, icon: String, image: String, sortOrder: Number, active: { type: Boolean, default: true } });
const Review = makeModel("Review", { productId: { type: String, index: true }, orderId: String, customerPhone: String, customerName: String, rating: Number, text: String, images: [String], status: { type: String, default: "pending", index: true }, adminReply: String });
const Banner = makeModel("Banner", { title: String, subtitle: String, image: String, imageUrl: String, buttonText: String, buttonUrl: String, sortOrder: Number, active: { type: Boolean, default: true }, startDate: Date, endDate: Date });
const InventoryLog = makeModel("InventoryLog", { productId: String, change: Number, previousStock: Number, newStock: Number, reason: String, orderId: String });
const Supplier = makeModel("Supplier", { name: String, phone: String, email: String, address: Schema.Types.Mixed, notes: String, active: { type: Boolean, default: true } });
const Purchase = makeModel("Purchase", { supplierId: String, supplierName: String, orderId: String, productId: String, productName: String, quantity: Number, purchaseCost: Number, status: { type: String, default: "pending" }, invoice: String, trackingId: String, notes: String });
const Shipment = makeModel("Shipment", { orderId: { type: String, index: true }, provider: String, courier: String, awb: String, trackingUrl: String, status: String, shipmentData: Schema.Types.Mixed });
const Notification = makeModel("Notification", { title: String, message: String, url: String, customerPhone: String, status: { type: String, default: "queued" }, sentAt: Date });
const BusinessData = makeModel("BusinessData", { key: { type: String, unique: true, index: true }, value: Schema.Types.Mixed });
const AdminUser = makeModel("AdminUser", { email: { type: String, unique: true, sparse: true }, passwordHash: String, role: { type: String, default: "admin" }, active: { type: Boolean, default: true } });
const ActivityLog = makeModel("ActivityLog", { action: String, resource: String, resourceId: String, adminEmail: String, details: Schema.Types.Mixed });
function phone10(value) { const digits = String(value || "").replace(/\D/g, ""); return digits.length >= 10 ? digits.slice(-10) : digits; }
function customerAccessTokenHash(value) { const token = String(value || "").trim(); return token.length >= 40 ? crypto.createHash("sha256").update(token).digest("hex") : ""; }
function makeId(prefix = "MC") { return prefix + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString("hex").toUpperCase(); }
function safeNumber(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function getOrderId(order) { return String(order.id || order.orderId || order._id || ""); }
function adminAuth(req, res, next) {
  const headerKey = req.headers["x-admin-key"];
  const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (ADMIN_API_KEY && (headerKey === ADMIN_API_KEY || bearer === ADMIN_API_KEY)) return next();
  if (bearer) { try { const decoded = jwt.verify(bearer, JWT_SECRET); if (decoded.role === "admin") { req.admin = decoded; return next(); } } catch (_) {} }
  return res.status(401).json({ ok: false, message: "Admin authentication required" });
}
async function logAdmin(req, action, resource, resourceId, details = {}) { try { await ActivityLog.create({ action, resource, resourceId: String(resourceId || ""), adminEmail: req.admin?.email || "admin-api-key", details }); } catch (e) { console.error("Admin log error:", e.message); } }
function appendTracking(order, status, note = "") { if (!Array.isArray(order.trackingHistory)) order.trackingHistory = []; order.trackingHistory.push({ status, note, time: new Date(), createdAt: new Date() }); }
function getRazorpay() { if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) return null; return new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET }); }
function sendError(res, error, code = 500) { console.error(error); return res.status(code).json({ ok: false, message: error.message || "Server error" }); }
// HEALTH
app.get("/api/health", (req, res) => { res.json({ ok: true, service: "MahiCart Backend", database: mongoose.connection.readyState === 1 ? "connected" : "disconnected", time: new Date().toISOString() }); });
app.get("/", (req, res) => res.json({ ok: true, service: "mahicart-backend-2" }));
// PRODUCTS
app.get("/api/products", async (req, res) => { try { const products = await Product.find({ active: { $ne: false } }).sort({ createdAt: -1 }).lean(); res.json(products); } catch (e) { sendError(res, e); } });
app.post("/api/products", adminAuth, async (req, res) => { try { const data = { ...req.body }; data.id = String(data.id || makeId("PROD")); data.name = data.name || data.title || "Product"; data.price = safeNumber(data.price); data.originalPrice = safeNumber(data.originalPrice, data.price); data.costPrice = safeNumber(data.costPrice); data.stock = safeNumber(data.stock); const product = await Product.findOneAndUpdate({ id: data.id }, { $set: data }, { upsert: true, new: true, setDefaultsOnInsert: true }); await logAdmin(req, "product_create", "Product", data.id); res.status(201).json({ ok: true, product }); } catch (e) { sendError(res, e); } });
app.put("/api/products/:id", adminAuth, async (req, res) => { try { const id = String(req.params.id); const product = await Product.findOneAndUpdate({ $or: [{ id }, { _id: mongoose.isValidObjectId(id) ? id : null }] }, { $set: req.body }, { new: true }); if (!product) return res.status(404).json({ ok: false, message: "Product not found" }); await logAdmin(req, "product_update", "Product", id); res.json({ ok: true, product }); } catch (e) { sendError(res, e); } });
app.delete("/api/products/:id", adminAuth, async (req, res) => { try { const id = String(req.params.id); const product = await Product.findOneAndUpdate({ id }, { $set: { active: false, deletedAt: new Date() } }, { new: true }); if (!product) return res.status(404).json({ ok: false, message: "Product not found" }); await logAdmin(req, "product_delete", "Product", id); res.json({ ok: true, message: "Product disabled", id }); } catch (e) { sendError(res, e); } });
app.patch("/api/products/:id/visibility", adminAuth, async (req, res) => { try { const product = await Product.findOneAndUpdate({ id: String(req.params.id) }, { $set: { active: req.body.active !== false } }, { new: true }); if (!product) return res.status(404).json({ ok: false, message: "Product not found" }); res.json({ ok: true, product }); } catch (e) { sendError(res, e); } });
// INVENTORY
app.get("/api/inventory", adminAuth, async (req, res) => { try { const products = await Product.find().lean(); res.json({ ok: true, inventory: products.map(p => ({ productId: p.id, name: p.name, stock: safeNumber(p.stock), inStock: p.inStock !== false && safeNumber(p.stock) > 0 })) }); } catch (e) { sendError(res, e); } });
app.put("/api/inventory/:productId", adminAuth, async (req, res) => { try { const id = String(req.params.productId); const quantity = safeNumber(req.body.stock ?? req.body.quantity, NaN); if (!Number.isFinite(quantity) || quantity < 0) return res.status(400).json({ ok: false, message: "Valid stock quantity required" }); const product = await Product.findOne({ id }); if (!product) return res.status(404).json({ ok: false, message: "Product not found" }); const previousStock = safeNumber(product.stock); product.stock = quantity; product.inStock = quantity > 0; await product.save(); await InventoryLog.create({ productId: id, change: quantity - previousStock, previousStock, newStock: quantity, reason: req.body.reason || "Admin stock update" }); await logAdmin(req, "inventory_update", "Product", id, { previousStock, newStock: quantity }); res.json({ ok: true, product }); } catch (e) { sendError(res, e); } });
app.get("/api/inventory/logs", adminAuth, async (req, res) => { try { const logs = await InventoryLog.find().sort({ createdAt: -1 }).limit(500).lean(); res.json({ ok: true, logs }); } catch (e) { sendError(res, e); } });
// CATEGORIES
app.get("/api/categories", async (req, res) => { try { const categories = await Category.find({ active: { $ne: false } }).sort({ sortOrder: 1 }).lean(); res.json(categories); } catch (e) { sendError(res, e); } });
app.post("/api/categories", adminAuth, async (req, res) => { try { const category = await Category.create({ ...req.body, name: req.body.name || req.body.title }); await logAdmin(req, "category_create", "Category", category._id); res.status(201).json({ ok: true, category }); } catch (e) { sendError(res, e); } });
app.put("/api/categories/:id", adminAuth, async (req, res) => { try { let category = null; if (mongoose.isValidObjectId(req.params.id)) category = await Category.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true }); if (!category) category = await Category.findOneAndUpdate({ name: req.params.id }, { $set: req.body }, { new: true }); if (!category) return res.status(404).json({ ok: false, message: "Category not found" }); res.json({ ok: true, category }); } catch (e) { sendError(res, e); } });
app.delete("/api/categories/:id", adminAuth, async (req, res) => { try { let category = null; if (mongoose.isValidObjectId(req.params.id)) category = await Category.findByIdAndUpdate(req.params.id, { $set: { active: false } }, { new: true }); if (!category) category = await Category.findOneAndUpdate({ name: req.params.id }, { $set: { active: false } }, { new: true }); if (!category) return res.status(404).json({ ok: false, message: "Category not found" }); res.json({ ok: true, category }); } catch (e) { sendError(res, e); } });
// BANNERS
app.get("/api/banners", async (req, res) => { try { const now = new Date(); const banners = await Banner.find({ active: { $ne: false }, $and: [{ $or: [{ startDate: null }, { startDate: { $exists: false } }, { startDate: { $lte: now } }] }, { $or: [{ endDate: null }, { endDate: { $exists: false } }, { endDate: { $gte: now } }] }] }).sort({ sortOrder: 1 }).lean(); res.json(banners); } catch (e) { sendError(res, e); } });
app.get("/api/admin/banners", adminAuth, async (req, res) => { try { const banners = await Banner.find().sort({ sortOrder: 1 }).lean(); res.json({ ok: true, banners }); } catch (e) { sendError(res, e); } });
app.post("/api/banners", adminAuth, async (req, res) => { try { const banner = await Banner.create(req.body); await logAdmin(req, "banner_create", "Banner", banner._id); res.status(201).json({ ok: true, banner }); } catch (e) { sendError(res, e); } });
app.put("/api/banners/:id", adminAuth, async (req, res) => { try { const banner = await Banner.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true }); if (!banner) return res.status(404).json({ ok: false, message: "Banner not found" }); res.json({ ok: true, banner }); } catch (e) { sendError(res, e); } });
app.delete("/api/banners/:id", adminAuth, async (req, res) => { try { const banner = await Banner.findByIdAndDelete(req.params.id); if (!banner) return res.status(404).json({ ok: false, message: "Banner not found" }); res.json({ ok: true, message: "Banner deleted" }); } catch (e) { sendError(res, e); } });
// BUSINESS DATA
app.get("/api/business-data", async (req, res) => { try { const rows = await BusinessData.find().lean(); const data = {}; rows.forEach(row => { data[row.key] = row.value; }); res.json(data); } catch (e) { sendError(res, e); } });
app.get("/api/business-data/:key", async (req, res) => { try { const row = await BusinessData.findOne({ key: req.params.key }).lean(); res.json({ ok: true, key: req.params.key, value: row ? row.value : null }); } catch (e) { sendError(res, e); } });
app.put("/api/business-data/:key", adminAuth, async (req, res) => { try { const value = Object.prototype.hasOwnProperty.call(req.body, "value") ? req.body.value : req.body; const row = await BusinessData.findOneAndUpdate({ key: req.params.key }, { $set: { value } }, { upsert: true, new: true }); await logAdmin(req, "business_data_update", "BusinessData", req.params.key); res.json({ ok: true, data: row }); } catch (e) { sendError(res, e); } });
app.put("/api/business-data", adminAuth, async (req, res) => { try { const entries = Object.entries(req.body || {}); for (const [key, value] of entries) { await BusinessData.findOneAndUpdate({ key }, { $set: { value } }, { upsert: true }); } res.json({ ok: true, saved: entries.length }); } catch (e) { sendError(res, e); } });
// CUSTOMER HELPER
async function saveCustomerFromOrder(order) { const phone = phone10(order.customerPhone); if (!phone) return; await Customer.findOneAndUpdate({ phone }, { $set: { name: order.customerName || "", email: order.customerEmail || "" } }, { upsert: true, new: true }); }
// ORDERS - FIX: adminAuth lagaya
app.get("/api/orders", adminAuth, async (req, res) => { try { const query = {}; if (req.query.customerPhone) query.customerPhone = { $regex: phone10(req.query.customerPhone) + "$" }; if (req.query.status) query.status = req.query.status; const orders = await Order.find(query).select("-customerAccessTokenHash").sort({ createdAt: -1 }).limit(1000).lean(); res.json({ ok: true, orders }); } catch (e) { sendError(res, e); } });
app.post("/api/orders", async (req, res) => {
  try {
    const accessHash = customerAccessTokenHash(req.headers["x-customer-access-token"]);
    if (!accessHash) { return res.status(401).json({ ok: false, message: "Customer device verification required" }); }
    const data = { ...req.body };
    const orderId = getOrderId(data) || makeId("ORD");
    const phone = phone10(data.customerPhone || data.phone || (data.deliveryAddress && (data.deliveryAddress.phone || data.deliveryAddress.mobile)) || (data.address && (data.address.phone || data.address.mobile)));
    if (phone.length !== 10) { return res.status(400).json({ ok: false, message: "Checkout mobile number is required" }); }
    data.id = orderId; data.orderId = orderId; data.customerPhone = phone; data.status = data.status || "new_order";
    data.platformFee = safeNumber(data.platformFee, 10);
    let verifiedPayment = null;
    if (data.razorpayOrderId) { verifiedPayment = await Payment.findOne({ razorpayOrderId: String(data.razorpayOrderId), signatureVerified: true, status: "paid" }); }
    if (verifiedPayment) { data.paymentStatus = "paid"; data.paymentId = verifiedPayment.razorpayPaymentId; }
    else { data.paymentStatus = "pending"; data.paymentId = ""; data.razorpay_payment_id = ""; }
    if (!data.margin && Array.isArray(data.items)) { let cost = 0; data.items.forEach(it => { cost += safeNumber(it.costPrice || it.cost) * safeNumber(it.quantity || it.qty, 1); }); data.costPrice = cost; data.margin = safeNumber(data.total || data.amount) - cost; data.profit = data.margin; }
    const existing = await Order.findOne({ $or: [{ id: orderId }, { orderId }] });
    if (existing) {
      const existingPhone = phone10(existing.customerPhone);
      if (existing.customerAccessTokenHash && existing.customerAccessTokenHash !== accessHash) { return res.status(403).json({ ok: false, message: "This order belongs to another customer device" }); }
      if (!existing.customerAccessTokenHash && existingPhone !== phone) { return res.status(403).json({ ok: false, message: "Order customer verification failed" }); }
      existing.customerAccessTokenHash = accessHash;
      ["customerName","customerPhone","customerEmail","deliveryAddress","address","items","total","amount","paymentMethod","razorpayOrderId"].forEach(key => { if (data[key] !== undefined && data[key] !== null) existing[key] = data[key]; });
      if (verifiedPayment) { existing.paymentStatus = "paid"; existing.paymentId = verifiedPayment.razorpayPaymentId; existing.razorpayOrderId = data.razorpayOrderId; }
      await existing.save(); await saveCustomerFromOrder(existing);
      const safeOrder = existing.toObject(); delete safeOrder.customerAccessTokenHash;
      return res.json({ ok: true, order: safeOrder, updated: true });
    }
    data.customerAccessTokenHash = accessHash;
    const order = new Order(data);
    appendTracking(order, order.status, "Order placed");
    await order.save(); await saveCustomerFromOrder(order);
    const safeOrder = order.toObject(); delete safeOrder.customerAccessTokenHash;
    res.status(201).json({ ok: true, order: safeOrder });
  } catch (e) { sendError(res, e); }
});
app.put("/api/orders/:id", adminAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    const order = await Order.findOne({ $or: [{ id }, { orderId: id }] });
    if (!order) return res.status(404).json({ ok: false, message: "Order not found" });
    const oldStatus = order.status; const oldTrackingId = order.trackingId;
    const allowed = ["status","courier","trackingId","trackingUrl","shipping","expectedDelivery","adminNote","refundStatus","refundAmount","refundId","refundReference","cancellation","returnStatus","otherCosts"];
    allowed.forEach(key => { if (Object.prototype.hasOwnProperty.call(req.body, key)) order[key] = req.body[key]; });
    if (req.body.status && req.body.status !== oldStatus) appendTracking(order, req.body.status, req.body.note || "Order status updated");
    if ((req.body.trackingId && req.body.trackingId !== oldTrackingId) || req.body.courier || req.body.trackingUrl || req.body.shipping) appendTracking(order, order.status, "Courier / tracking information updated");
    await order.save(); await logAdmin(req, "order_update", "Order", id, req.body);
    res.json({ ok: true, order });
  } catch (e) { sendError(res, e); }
});
app.get("/api/my-orders", async (req, res) => { try { const phone = phone10(req.query.customerPhone); const accessHash = customerAccessTokenHash(req.headers["x-customer-access-token"]); if (!phone || phone.length !== 10 || !accessHash) { return res.status(401).json({ ok: false, message: "Customer device verification required" }); } const orders = await Order.find({ customerPhone: { $regex: phone + "$" }, customerAccessTokenHash: accessHash }).sort({ createdAt: -1 }).lean(); orders.forEach(order => { delete order.customerAccessTokenHash; }); res.json({ ok: true, orders }); } catch (e) { sendError(res, e); } });
app.get("/api/orders/:id/invoice", async (req, res) => {
  try {
    const id = String(req.params.id); const phone = phone10(req.query.customerPhone);
    const accessHash = customerAccessTokenHash(req.headers["x-customer-access-token"]);
    if (phone.length !== 10 || !accessHash) return res.status(401).json({ ok: false, message: "Customer device verification required" });
    const order = await Order.findOne({ $or: [{ id }, { orderId: id }], customerPhone: { $regex: phone + "$" }, customerAccessTokenHash: accessHash });
    if (!order) return res.status(404).json({ ok: false, message: "Order not found for this mobile number" });
    if (String(order.paymentStatus || "").toLowerCase() !== "paid" || !order.paymentId) return res.status(403).json({ ok: false, message: "Invoice is available only after verified online payment" });
    if (!order.invoiceNumber) { order.invoiceNumber = "MHI-" + new Date().getFullYear() + "-" + makeId("INV").slice(-8); order.invoiceDate = new Date(); order.invoiceStatus = "generated"; await order.save(); }
    const safeOrder = order.toObject(); delete safeOrder.customerAccessTokenHash;
    res.json({ ok: true, invoiceNumber: order.invoiceNumber, invoiceDate: order.invoiceDate, order: safeOrder });
  } catch (e) { sendError(res, e); }
});
app.get("/api/customers", adminAuth, async (req, res) => { try { const customers = await Customer.find().sort({ createdAt: -1 }).limit(2000).lean(); const result = await Promise.all(customers.map(async customer => { const orders = await Order.find({ customerPhone: customer.phone }).lean(); const totalSpent = orders.filter(o => o.paymentStatus === "paid").reduce((sum, o) => sum + safeNumber(o.total || o.amount), 0); return { ...customer, orderCount: orders.length, totalSpent }; })); res.json({ ok: true, customers: result }); } catch (e) { sendError(res, e); } });
app.put("/api/customers/:id", adminAuth, async (req, res) => { try { const customer = await Customer.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true }); if (!customer) return res.status(404).json({ ok: false, message: "Customer not found" }); res.json({ ok: true, customer }); } catch (e) { sendError(res, e); } });
// RAZORPAY
async function createRazorpayOrder(req, res) { try { const razorpay = getRazorpay(); if (!razorpay) return res.status(503).json({ ok: false, message: "Razorpay credentials are not configured" }); const amount = Math.round(safeNumber(req.body.amount || req.body.total) * 100); if (amount <= 0) return res.status(400).json({ ok: false, message: "Valid payment amount required" }); const order = await razorpay.orders.create({ amount, currency: "INR", receipt: String(req.body.receipt || makeId("RCPT")), notes: { mahiOrderId: String(req.body.orderId || "") } }); await Payment.create({ orderId: String(req.body.orderId || ""), razorpayOrderId: order.id, amount: amount / 100, currency: "INR", status: "created" }); res.json({ ok: true, id: order.id, orderId: order.id, amount: order.amount, currency: order.currency, key: process.env.RAZORPAY_KEY_ID }); } catch (e) { sendError(res, e); } }
app.post("/api/create-order", createRazorpayOrder); app.post("/api/payments/create-order", createRazorpayOrder);
async function verifyRazorpayPayment(req, res) { try { const body = req.body || {}; const razorpayOrderId = body.razorpay_order_id || body.razorpayOrderId; const razorpayPaymentId = body.razorpay_payment_id || body.razorpayPaymentId; const signature = body.razorpay_signature || body.signature; if (!razorpayOrderId || !razorpayPaymentId || !signature) return res.status(400).json({ ok: false, message: "Payment verification details missing" }); const expected = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(razorpayOrderId + "|" + razorpayPaymentId).digest("hex"); const a = Buffer.from(expected); const b = Buffer.from(String(signature)); if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(400).json({ ok: false, verified: false, message: "Invalid payment signature" }); const payment = await Payment.findOneAndUpdate({ razorpayOrderId }, { $set: { razorpayPaymentId, status: "paid", signatureVerified: true } }, { new: true }); const orderId = String(body.orderId || ""); let order = null; if (orderId) { order = await Order.findOne({ $or: [{ id: orderId }, { orderId }] }); if (order) { order.paymentStatus = "paid"; order.paymentId = razorpayPaymentId; order.razorpayOrderId = razorpayOrderId; await order.save(); } } res.json({ ok: true, success: true, verified: true, payment, order }); } catch (e) { sendError(res, e); } }
app.post("/api/verify-payment", verifyRazorpayPayment); app.post("/api/payments/verify", verifyRazorpayPayment);
app.get("/api/payments", adminAuth, async (req, res) => { try { const payments = await Payment.find().sort({ createdAt: -1 }).limit(2000).lean(); res.json({ ok: true, payments }); } catch (e) { sendError(res, e); } });
// RETURNS
app.post("/api/returns", async (req, res) => { try { const data = { ...req.body }; const orderId = String(data.orderId || data.order_id || ""); const phone = phone10(data.customerPhone || data.phone); if (!orderId || phone.length !== 10) return res.status(400).json({ ok: false, message: "Order ID and valid customer mobile required" }); const order = await Order.findOne({ $or: [{ id: orderId }, { orderId }], customerPhone: { $regex: phone + "$" } }); if (!order) return res.status(404).json({ ok: false, message: "Matching customer order not found" }); const existing = await ReturnRequest.findOne({ orderId, customerPhone: phone, status: { $nin: ["rejected", "cancelled", "completed"] } }); if (existing) return res.status(409).json({ ok: false, message: "An active return request already exists", returnRequest: existing }); const returnRequest = await ReturnRequest.create({ ...data, returnId: makeId("RET"), orderId, customerPhone: phone, customerName: data.customerName || order.customerName, status: "requested" }); order.returnStatus = "requested"; appendTracking(order, order.status, "Return request submitted"); await order.save(); res.status(201).json({ ok: true, returnRequest }); } catch (e) { sendError(res, e); } });
app.get("/api/returns", async (req, res) => { try { let query = {}; if (req.query.customerPhone) { const phone = phone10(req.query.customerPhone); if (phone.length !== 10) return res.status(400).json({ ok: false, message: "Valid customer mobile required" }); query.customerPhone = { $regex: phone + "$" }; } else { const key = req.headers["x-admin-key"]; const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""); let authorized = ADMIN_API_KEY && key === ADMIN_API_KEY; if (!authorized && token) { try { authorized = jwt.verify(token, JWT_SECRET).role === "admin"; } catch (_) {} } if (!authorized) return res.status(401).json({ ok: false, message: "Admin authentication required" }); } const returns = await ReturnRequest.find(query).sort({ createdAt: -1 }).limit(1000).lean(); res.json({ ok: true, returns }); } catch (e) { sendError(res, e); } });
app.put("/api/returns/:id", adminAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    const returnRequest = await ReturnRequest.findOne({ $or: [{ returnId: id }, ...(mongoose.isValidObjectId(id) ? [{ _id: id }] : [])] });
    if (!returnRequest) return res.status(404).json({ ok: false, message: "Return request not found" });
    const allowed = ["status","adminNote","refundAmount","refundStatus","pickupDetails","resolution","proofNote","supplierReturnId","supplierReturnStatus"];
    allowed.forEach(key => { if (Object.prototype.hasOwnProperty.call(req.body, key)) returnRequest[key] = req.body[key]; });
    await returnRequest.save();
    const order = await Order.findOne({ $or: [{ id: returnRequest.orderId }, { orderId: returnRequest.orderId }] });
    if (order) {
      order.returnStatus = returnRequest.status;
      if (returnRequest.refundStatus) order.refundStatus = returnRequest.refundStatus;
      if (returnRequest.refundAmount != null) order.refundAmount = safeNumber(returnRequest.refundAmount);
      if (req.body.refundReference) order.refundReference = String(req.body.refundReference);
      appendTracking(order, order.status, "Return update: " + returnRequest.status);
      await order.save();
    }
    await logAdmin(req, "return_update", "ReturnRequest", id, req.body);
    res.json({ ok: true, returnRequest });
  } catch (e) { sendError(res, e); }
});
app.post("/api/returns/:id/cancel", async (req, res) => { try { const phone = phone10(req.body.customerPhone); const returnRequest = await ReturnRequest.findOne({ returnId: String(req.params.id), customerPhone: { $regex: phone + "$" }, status: "requested" }); if (!returnRequest) return res.status(404).json({ ok: false, message: "Return request cannot be cancelled" }); returnRequest.status = "cancelled"; await returnRequest.save(); const order = await Order.findOne({ $or: [{ id: returnRequest.orderId }, { orderId: returnRequest.orderId }] }); if (order) { order.returnStatus = "cancelled"; await order.save(); } res.json({ ok: true, returnRequest }); } catch (e) { sendError(res, e); } });
// REFUNDS
app.get("/api/refunds", adminAuth, async (req, res) => { try { const refunds = await Refund.find().sort({ createdAt: -1 }).limit(1000).lean(); res.json({ ok: true, refunds }); } catch (e) { sendError(res, e); } });
app.post("/api/orders/:id/refund", adminAuth, async (req, res) => { try { const razorpay = getRazorpay(); if (!razorpay) return res.status(503).json({ ok: false, message: "Razorpay credentials are not configured" }); const id = String(req.params.id); const order = await Order.findOne({ $or: [{ id }, { orderId: id }] }); if (!order) return res.status(404).json({ ok: false, message: "Order not found" }); if (String(order.paymentMethod || "").toLowerCase() === "cod") return res.status(400).json({ ok: false, message: "COD refund must be transferred manually" }); if (order.paymentStatus !== "paid" || !order.paymentId) return res.status(400).json({ ok: false, message: "Verified paid order and payment ID required" }); const amount = safeNumber(req.body.amount || order.refundAmount || order.total || order.amount); if (amount <= 0) return res.status(400).json({ ok: false, message: "Valid refund amount required" }); const orderTotal = safeNumber(order.total || order.amount); if (amount > orderTotal) return res.status(400).json({ ok: false, message: "Refund amount cannot exceed order total Rs " + orderTotal }); const refundAmountPaise = Math.round(amount * 100); if (order.refundStatus === "processed" || order.refundStatus === "completed") return res.status(409).json({ ok: false, message: "Order is already marked refunded" }); order.refundStatus = "processing"; order.refundAmount = amount; await order.save(); let refund; try { refund = await razorpay.payments.refund(order.paymentId, { amount: refundAmountPaise, notes: { mahiOrderId: id, reason: String(req.body.reason || "MahiCart refund") } }); } catch (refundErr) { order.refundStatus = "failed"; await order.save(); throw refundErr; } const refundRecord = await Refund.create({ orderId: id, amount, method: "razorpay", status: refund.status || "processing", razorpayRefundId: refund.id, note: req.body.note || "" }); order.refundId = refund.id; order.refundStatus = refund.status || "processing"; appendTracking(order, order.status, "Refund initiated"); await order.save(); await logAdmin(req, "razorpay_refund", "Order", id, { refundId: refund.id, amount }); res.json({ ok: true, refund, refundRecord, order }); } catch (e) { sendError(res, e); } });
app.post("/api/orders/:id/manual-refund", adminAuth, async (req, res) => { try { const id = String(req.params.id); const order = await Order.findOne({ $or: [{ id }, { orderId: id }] }); if (!order) return res.status(404).json({ ok: false, message: "Order not found" }); const amount = safeNumber(req.body.amount); if (amount <= 0) return res.status(400).json({ ok: false, message: "Valid refund amount required" }); const orderTotal = safeNumber(order.total || order.amount); if (orderTotal > 0 && amount > orderTotal) return res.status(400).json({ ok: false, message: "Refund amount cannot exceed order total Rs " + orderTotal }); if (!req.body.utr && req.body.status === "completed") return res.status(400).json({ ok: false, message: "UTR / bank reference required for completion" }); const refund = await Refund.create({ orderId: id, amount, method: req.body.method || "manual_bank_upi", status: req.body.status || "processing", utr: req.body.utr || "", bankReference: req.body.bankReference || "", note: req.body.note || "", processedAt: req.body.status === "completed" ? new Date() : null }); order.refundAmount = amount; order.refundStatus = refund.status; order.refundReference = refund.utr || refund.bankReference; appendTracking(order, order.status, "Manual refund: " + refund.status); await order.save(); await logAdmin(req, "manual_refund", "Order", id, { amount, status: refund.status }); res.json({ ok: true, refund, order }); } catch (e) { sendError(res, e); } });
app.get("/api/orders/:id/refund", async (req, res) => { try { const phone = phone10(req.query.customerPhone); if (phone.length !== 10) return res.status(400).json({ ok: false, message: "Customer mobile required" }); const id = String(req.params.id); const order = await Order.findOne({ $or: [{ id }, { orderId: id }], customerPhone: { $regex: phone + "$" } }).lean(); if (!order) return res.status(404).json({ ok: false, message: "Order not found" }); const refunds = await Refund.find({ orderId: id }).sort({ createdAt: -1 }).lean(); res.json({ ok: true, refundStatus: order.refundStatus || "not_started", refundAmount: order.refundAmount || 0, refundReference: order.refundReference || "", refunds }); } catch (e) { sendError(res, e); } });
// REVIEWS
app.get("/api/reviews", async (req, res) => { try { const query = { status: "approved" }; if (req.query.productId) query.productId = String(req.query.productId); const reviews = await Review.find(query).sort({ createdAt: -1 }).limit(500).lean(); res.json({ ok: true, reviews }); } catch (e) { sendError(res, e); } });
app.get("/api/admin/reviews", adminAuth, async (req, res) => { try { const reviews = await Review.find().sort({ createdAt: -1 }).limit(1000).lean(); res.json({ ok: true, reviews }); } catch (e) { sendError(res, e); } });
app.post("/api/reviews", async (req, res) => { try { const review = await Review.create({ ...req.body, status: "pending" }); res.status(201).json({ ok: true, review }); } catch (e) { sendError(res, e); } });
app.put("/api/reviews/:id", adminAuth, async (req, res) => { try { const allowed = ["status", "adminReply"]; const update = {}; allowed.forEach(key => { if (Object.prototype.hasOwnProperty.call(req.body, key)) update[key] = req.body[key]; }); const review = await Review.findByIdAndUpdate(req.params.id, { $set: update }, { new: true }); if (!review) return res.status(404).json({ ok: false, message: "Review not found" }); res.json({ ok: true, review }); } catch (e) { sendError(res, e); } });
// SUPPLIERS / PURCHASES / SHIPMENTS
app.get("/api/suppliers", adminAuth, async (req, res) => { try { const suppliers = await Supplier.find().sort({ createdAt: -1 }).lean(); res.json({ ok: true, suppliers }); } catch (e) { sendError(res, e); } });
app.post("/api/suppliers", adminAuth, async (req, res) => { try { const supplier = await Supplier.create(req.body); await logAdmin(req, "supplier_create", "Supplier", supplier._id); res.status(201).json({ ok: true, supplier }); } catch (e) { sendError(res, e); } });
app.put("/api/suppliers/:id", adminAuth, async (req, res) => { try { const supplier = await Supplier.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true }); if (!supplier) return res.status(404).json({ ok: false, message: "Supplier not found" }); res.json({ ok: true, supplier }); } catch (e) { sendError(res, e); } });
app.delete("/api/suppliers/:id", adminAuth, async (req, res) => { try { const supplier = await Supplier.findByIdAndUpdate(req.params.id, { $set: { active: false } }, { new: true }); if (!supplier) return res.status(404).json({ ok: false, message: "Supplier not found" }); res.json({ ok: true, supplier }); } catch (e) { sendError(res, e); } });
app.get("/api/purchases", adminAuth, async (req, res) => { try { const purchases = await Purchase.find().sort({ createdAt: -1 }).limit(2000).lean(); res.json({ ok: true, purchases }); } catch (e) { sendError(res, e); } });
app.post("/api/purchases", adminAuth, async (req, res) => { try { const purchase = await Purchase.create({ ...req.body, status: req.body.status || "pending" }); await logAdmin(req, "purchase_create", "Purchase", purchase._id); res.status(201).json({ ok: true, purchase }); } catch (e) { sendError(res, e); } });
app.put("/api/purchases/:id", adminAuth, async (req, res) => { try { const purchase = await Purchase.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true }); if (!purchase) return res.status(404).json({ ok: false, message: "Purchase not found" }); res.json({ ok: true, purchase }); } catch (e) { sendError(res, e); } });
app.delete("/api/purchases/:id", adminAuth, async (req, res) => { try { await Purchase.findByIdAndDelete(req.params.id); res.json({ ok: true, message: "Purchase deleted" }); } catch (e) { sendError(res, e); } });
app.get("/api/shipments", adminAuth, async (req, res) => { try { const shipments = await Shipment.find().sort({ createdAt: -1 }).limit(2000).lean(); res.json({ ok: true, shipments }); } catch (e) { sendError(res, e); } });
app.post("/api/shipments", adminAuth, async (req, res) => { try { const shipment = await Shipment.create(req.body); if (shipment.orderId) { const order = await Order.findOne({ $or: [{ id: shipment.orderId }, { orderId: shipment.orderId }] }); if (order) { order.courier = shipment.courier || order.courier; order.trackingId = shipment.awb || order.trackingId; order.trackingUrl = shipment.trackingUrl || order.trackingUrl; order.shipping = { ...(order.shipping || {}), courier: shipment.courier, awb: shipment.awb, url: shipment.trackingUrl }; appendTracking(order, order.status, "Shipment information updated"); await order.save(); } } res.status(201).json({ ok: true, shipment }); } catch (e) { sendError(res, e); } });
app.put("/api/shipments/:id", adminAuth, async (req, res) => { try { const shipment = await Shipment.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true }); if (!shipment) return res.status(404).json({ ok: false, message: "Shipment not found" }); res.json({ ok: true, shipment }); } catch (e) { sendError(res, e); } });
// ============================================================
// SHIPROCKET API AUTHENTICATION & CONNECTION TEST
// ============================================================

let shiprocketToken = "";
let shiprocketTokenExpiresAt = 0;

async function getShiprocketToken(forceRefresh = false) {
    const email = process.env.SHIPROCKET_EMAIL;
    const password = process.env.SHIPROCKET_PASSWORD;

    if (!email || !password) {
        const err = new Error("Shiprocket credentials missing");
        err.statusCode = 503;
        throw err;
    }

    if (
        !forceRefresh &&
        shiprocketToken &&
        Date.now() < shiprocketTokenExpiresAt - 3600000
    ) {
        return shiprocketToken;
    }

    const response = await fetch(
        "https://apiv2.shiprocket.in/v1/external/auth/login",
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Accept": "application/json"
            },
            body: JSON.stringify({
                email: email,
                password: password
            })
        }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.token) {
        const err = new Error(
            data.message || "Shiprocket authentication failed"
        );
        err.statusCode = response.status || 502;
        throw err;
    }

    shiprocketToken = data.token;

    // Refresh token before expiry
    shiprocketTokenExpiresAt =
        Date.now() + (9 * 24 * 60 * 60 * 1000);

    return shiprocketToken;
}

// SHIPROCKET STATUS
app.get("/api/shiprocket/status", adminAuth, (req, res) => {
    res.json({
        ok: true,
        configured: Boolean(
            process.env.SHIPROCKET_EMAIL &&
            process.env.SHIPROCKET_PASSWORD
        ),
        authenticated: Boolean(
            shiprocketToken &&
            Date.now() < shiprocketTokenExpiresAt
        ),
        tokenExpiresAt: shiprocketTokenExpiresAt
            ? new Date(shiprocketTokenExpiresAt).toISOString()
            : null,
        mode: process.env.SHIPROCKET_MODE || "manual"
    });
});

// SHIPROCKET CONNECTION TEST
// This test does not create an order or book pickup.
app.post("/api/shiprocket/test", adminAuth, async (req, res) => {
    try {
        await getShiprocketToken(true);

        res.json({
            ok: true,
            connected: true,
            message: "Shiprocket API connected successfully"
        });

    } catch (error) {
        console.error("Shiprocket Error:", error.message);

        res.status(error.statusCode || 502).json({
            ok: false,
            connected: false,
            message: error.message || "Connection failed"
        });
    }
});

// ============================================================
// END SHIPROCKET AUTHENTICATION
// ============================================================

// ============================================================
// NIMBUSPOST API - SAHI AUTH METHOD (FIXED)
// Galti pehle ye thi: API Key ko Email samajh ke login kar rahe the,
// isliye NimbusPost bol raha tha "Invalid email or password"
// Sahi tarika: NimbusPost Login me EMAIL + PASSWORD jata hai,
// API Key/Secret sirf Configured check ke liye hai, Login ke liye nahi.
// Env: NIMBUSPOST_EMAIL, NIMBUSPOST_PASSWORD (zaroori)
//      NIMBUSPOST_API_KEY, NIMBUSPOST_API_SECRET (sirf status ke liye)
// ============================================================
let nimbusToken = "";
let nimbusTokenExpiresAt = 0;
async function getNimbusToken(forceRefresh = false) {
    const email = String(process.env.NIMBUSPOST_EMAIL || "").trim();
    const password = String(process.env.NIMBUSPOST_PASSWORD || "");
    const apiKey = String(process.env.NIMBUSPOST_API_KEY || "").trim();
    const apiSecret = String(process.env.NIMBUSPOST_API_SECRET || "").trim();
    if (!email || !password) { const e = new Error("NimbusPost Email / Password missing - Render me NIMBUSPOST_EMAIL aur NIMBUSPOST_PASSWORD dalo."); e.statusCode = 503; throw e; }
    if (!forceRefresh && nimbusToken && Date.now() < nimbusTokenExpiresAt - 3600000) return nimbusToken;
    // NimbusPost ke 3 alag Login tarike try karo - jo chale wahi pakdo
    // 1) Email+Password se /api/users/login (sabse common)
    // 2) API Key+Secret se /api/users/login (API User wala)
    // 3) API Key+Secret se /api/auth/login (naya endpoint)
    const attempts = [
        { url: "https://ship.nimbuspost.com/api/users/login", body: { email, password } },
        { url: "https://ship.nimbuspost.com/api/users/login", body: { api_key: apiKey, api_secret: apiSecret } },
        { url: "https://ship.nimbuspost.com/api/users/login", body: { key: apiKey, secret: apiSecret } },
        { url: "https://ship.nimbuspost.com/api/auth/login", body: { email, password } },
    ];
    let lastErr = null;
    for (const a of attempts) {
        if (!a.body.email && !a.body.api_key && !a.body.key) continue;
        try {
            const res = await fetch(a.url, { method: "POST", headers: { "Content-Type": "application/json", "Accept": "application/json" }, body: JSON.stringify(a.body) });
            const data = await res.json().catch(() => ({}));
            const tok = data.token || data.access_token || data.data?.token || data.data?.access_token || data.data?.auth_token || "";
            if (res.ok && tok) { nimbusToken = tok; nimbusTokenExpiresAt = Date.now() + (23*60*60*1000); console.log("NimbusPost login success via", a.url, "keys:", Object.keys(a.body).join(",")); return nimbusToken; }
            lastErr = new Error(data.message || data.error || ("NimbusPost login failed: " + JSON.stringify(data).slice(0,200))); lastErr.statusCode = res.status || 502;
            console.log("NimbusPost attempt failed", a.url, JSON.stringify(a.body).slice(0,60), "->", lastErr.message);
        } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("NimbusPost authentication failed - Email/Password aur API Key dono try kiye, koi nahi chala. NimbusPost me API User ka Email-Password check karo.");
}
app.get("/api/nimbus/status", adminAuth, (req, res) => {
    const hasEmailPass = Boolean(process.env.NIMBUSPOST_EMAIL && process.env.NIMBUSPOST_PASSWORD);
    const hasKeySecret = Boolean(process.env.NIMBUSPOST_API_KEY && process.env.NIMBUSPOST_API_SECRET);
    res.json({ ok: true, configured: hasEmailPass || hasKeySecret, hasEmailPass, hasKeySecret, authenticated: Boolean(nimbusToken && Date.now() < nimbusTokenExpiresAt), tokenExpiresAt: nimbusTokenExpiresAt ? new Date(nimbusTokenExpiresAt).toISOString() : null, mode: "email-password" });
});
app.post("/api/nimbus/test", adminAuth, async (req, res) => {
    try { await getNimbusToken(true); res.json({ ok: true, connected: true, message: "NimbusPost API connected successfully" }); }
    catch (e) { console.error("NimbusPost Error:", e.message); res.status(e.statusCode || 502).json({ ok: false, connected: false, message: e.message || "Connection failed" }); }
});
app.post("/api/nimbus/create", adminAuth, async (req, res) => {
    try {
        const { orderId } = req.body || {}; if (!orderId) return res.status(400).json({ ok: false, message: "orderId chahiye" });
        const order = await Order.findOne({ $or: [{ _id: orderId }, { id: orderId }, { orderId: orderId }] });
        if (!order) return res.status(404).json({ ok: false, message: "Order nahi mila" });
        if (order.nimbusOrderId || order.awb) return res.json({ ok: true, already: true, message: "Ye order pehle se NimbusPost me hai", nimbusOrderId: order.nimbusOrderId, awb: order.awb });
        const token = await getNimbusToken();
        const items = order.items || order.products || []; const addr = order.shippingAddress || order.address || {};
        const cn = String(order.customerName || order.name || addr.name || "Customer").trim(); const parts = cn.split(" ");
        const payload = { order_id: String(order.orderId || order.id || order._id), order_date: new Date(order.createdAt || Date.now()).toISOString().slice(0,10), pickup_location: process.env.NIMBUSPOST_PICKUP_LOCATION || "Primary", billing_customer_name: parts[0] || "Customer", billing_last_name: parts.slice(1).join(" ") || "Customer", billing_address: String(addr.address || addr.street || order.address || "Address"), billing_city: String(addr.city || ""), billing_pincode: String(addr.pincode || addr.pin || ""), billing_state: String(addr.state || ""), billing_country: "India", billing_email: String(order.customerEmail || order.email || addr.email || "noemail@mahicart.in"), billing_phone: String(order.customerPhone || order.phone || addr.phone || ""), shipping_is_billing: true, order_items: items.map(it => ({ name: String(it.name || it.title || "Product"), sku: String(it.productId || it.id || it.sku || "MAHI"), units: Number(it.quantity || 1), selling_price: Number(it.price || 0) })), payment_method: order.paymentStatus === "paid" ? "Prepaid" : "COD", sub_total: Number(order.total || order.amount || 0), length: 10, breadth: 10, height: 10, weight: 0.5 };
        const r = await fetch("https://ship.nimbuspost.com/api/shipments/create", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` }, body: JSON.stringify(payload) });
        const d = await r.json().catch(() => ({})); if (!r.ok) return res.status(r.status || 502).json({ ok: false, message: d.message || d.error || "NimbusPost me order nahi bana" });
        const nid = d.order_id || d.shipment_id || d.data?.order_id; order.nimbusOrderId = nid; order.nimbusShipmentId = d.shipment_id || d.data?.shipment_id; order.shipping = { ...(order.shipping || {}), nimbusOrderId: nid, nimbusShipmentId: order.nimbusShipmentId }; if (typeof appendTracking === "function") appendTracking(order, order.status, "NimbusPost me order bana"); await order.save();
        res.json({ ok: true, message: "NimbusPost me order ban gaya", nimbusOrderId: nid, shipmentId: order.nimbusShipmentId });
    } catch (e) { console.error("NimbusPost Create Error:", e.message); res.status(e.statusCode || 502).json({ ok: false, message: e.message || "Create failed" }); }
});
app.get("/api/nimbus/track/:awb", async (req, res) => {
    try {
        const awb = String(req.params.awb || "").trim(); if (!awb) return res.status(400).json({ ok: false, message: "AWB chahiye" });
        const token = await getNimbusToken();
        const r = await fetch(`https://ship.nimbuspost.com/api/shipments/track/${awb}`, { headers: { "Authorization": `Bearer ${token}` } });
        const d = await r.json().catch(() => ({})); if (!r.ok) return res.status(r.status || 502).json({ ok: false, message: d.message || d.error || "Tracking nahi mili" });
        const t = d.tracking_data || d.data || d; res.json({ ok: true, awb, status: t.track_status || t.status || "", courier: t.courier_name || "", eta: t.etd || t.expected_delivery || "", trackUrl: t.track_url || "", history: t.shipment_track_activities || t.shipment_track || t.history || [] });
    } catch (e) { console.error("NimbusPost Track Error:", e.message); res.status(e.statusCode || 502).json({ ok: false, message: e.message || "Track failed" }); }
});
// ============================================================
// END NIMBUSPOST (FIXED)
// ============================================================

// NOTIFICATIONS
app.get("/api/notifications", adminAuth, async (req, res) => { try { const notifications = await Notification.find().sort({ createdAt: -1 }).limit(1000).lean(); res.json({ ok: true, notifications }); } catch (e) { sendError(res, e); } });
app.post("/api/notifications", adminAuth, async (req, res) => { try { const notification = await Notification.create({ ...req.body, status: "queued" }); await logAdmin(req, "notification_create", "Notification", notification._id); res.status(201).json({ ok: true, notification, message: "Notification saved in queue" }); } catch (e) { sendError(res, e); } });
app.put("/api/notifications/:id", adminAuth, async (req, res) => { try { const notification = await Notification.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true }); if (!notification) return res.status(404).json({ ok: false, message: "Notification not found" }); res.json({ ok: true, notification }); } catch (e) { sendError(res, e); } });
// DASHBOARD + REPORTS
app.get("/api/dashboard", adminAuth, async (req, res) => { try { const [totalProducts, totalOrders, totalCustomers, paidOrders, pendingOrders, returnRequests, lowStockProducts] = await Promise.all([Product.countDocuments({ active: { $ne: false } }), Order.countDocuments(), Customer.countDocuments(), Order.find({ paymentStatus: "paid" }).lean(), Order.countDocuments({ status: { $in: ["new_order", "pending", "processing"] } }), ReturnRequest.countDocuments({ status: { $nin: ["completed", "rejected", "cancelled"] } }), Product.countDocuments({ stock: { $lte: 5 }, active: { $ne: false } })]); const totalSales = paidOrders.reduce((sum, order) => sum + safeNumber(order.total || order.amount), 0); const totalProfit = paidOrders.reduce((sum, order) => sum + safeNumber(order.margin || order.profit), 0); res.json({ ok: true, totalProducts, totalOrders, totalCustomers, totalSales, totalProfit, estimatedProfit: totalProfit, pendingOrders, returnRequests, lowStockProducts }); } catch (e) { sendError(res, e); } });
app.get("/api/reports/sales", adminAuth, async (req, res) => { try { const start = req.query.start ? new Date(req.query.start) : new Date(new Date().setDate(new Date().getDate() - 30)); const end = req.query.end ? new Date(req.query.end) : new Date(); const orders = await Order.find({ createdAt: { $gte: start, $lte: end }, paymentStatus: "paid" }).lean(); const revenue = orders.reduce((sum, o) => sum + safeNumber(o.total || o.amount), 0); res.json({ ok: true, start, end, paidOrders: orders.length, revenue, orders }); } catch (e) { sendError(res, e); } });
app.get("/api/reports/orders", adminAuth, async (req, res) => { try { const result = await Order.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]); res.json({ ok: true, statusBreakdown: result }); } catch (e) { sendError(res, e); } });
app.get("/api/reports/products", adminAuth, async (req, res) => { try { const orders = await Order.find().lean(); const totals = {}; orders.forEach(order => { (order.items || order.products || []).forEach(item => { const id = String(item.productId || item.id || item.name); if (!totals[id]) totals[id] = { productId: id, name: item.name || item.title || "Product", quantity: 0, revenue: 0 }; totals[id].quantity += safeNumber(item.quantity, 1); totals[id].revenue += safeNumber(item.price) * safeNumber(item.quantity, 1); }); }); res.json({ ok: true, products: Object.values(totals).sort((a, b) => b.quantity - a.quantity) }); } catch (e) { sendError(res, e); } });
// ADMIN AUTH
app.post("/api/admin/login", async (req, res) => { try { const email = String(req.body.email || "").trim().toLowerCase(); const password = String(req.body.password || ""); let admin = await AdminUser.findOne({ email }); if (!admin && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD && email === process.env.ADMIN_EMAIL.toLowerCase() && password === process.env.ADMIN_PASSWORD) { admin = await AdminUser.create({ email, passwordHash: await bcrypt.hash(password, 12), role: "admin", active: true }); } if (!admin || !admin.active) return res.status(401).json({ ok: false, message: "Invalid login" }); const valid = await bcrypt.compare(password, admin.passwordHash); if (!valid) return res.status(401).json({ ok: false, message: "Invalid login" }); const token = jwt.sign({ id: String(admin._id), email: admin.email, role: admin.role }, JWT_SECRET, { expiresIn: "12h" }); res.json({ ok: true, token, admin: { email: admin.email, role: admin.role } }); } catch (e) { sendError(res, e); } });
app.get("/api/admin/me", adminAuth, (req, res) => { res.json({ ok: true, admin: req.admin || { role: "admin" } }); });
app.post("/api/admin/logout", (req, res) => { res.json({ ok: true, message: "Discard the admin token on the client" }); });
app.post("/api/admin/forgot-password", (req, res) => { res.status(501).json({ ok: false, message: "Password reset email service is not configured" }); });
app.get("/api/admin/activity", adminAuth, async (req, res) => { try { const logs = await ActivityLog.find().sort({ createdAt: -1 }).limit(500).lean(); res.json({ ok: true, logs }); } catch (e) { sendError(res, e); } });
app.get("/api/admin-state", adminAuth, async (req, res) => { try { const rows = await BusinessData.find().lean(); const state = {}; rows.forEach(row => { state[row.key] = row.value; }); res.json({ ok: true, state }); } catch (e) { sendError(res, e); } });
app.put("/api/admin-state", adminAuth, async (req, res) => { try { const entries = Object.entries(req.body.state || req.body); for (const [key, value] of entries) { await BusinessData.findOneAndUpdate({ key }, { $set: { value } }, { upsert: true }); } res.json({ ok: true, saved: entries.length }); } catch (e) { sendError(res, e); } });
// WEBHOOK - raw body pehle se app.use me set hai, yahan req.body Buffer hoga
app.post("/api/razorpay/webhook", async (req, res) => { try { const secret = process.env.RAZORPAY_WEBHOOK_SECRET; if (!secret) return res.status(503).send("Webhook secret not configured"); const signature = req.headers["x-razorpay-signature"]; const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body)); const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex"); const a = Buffer.from(expected); const b = Buffer.from(String(signature || "")); if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(400).send("Invalid webhook signature"); const event = JSON.parse(raw.toString("utf8")); if (event.event === "payment.captured") { const entity = event.payload?.payment?.entity; if (entity) { await Payment.findOneAndUpdate({ razorpayOrderId: entity.order_id }, { $set: { razorpayPaymentId: entity.id, status: "paid", signatureVerified: true, raw: entity } }); const order = await Order.findOne({ razorpayOrderId: entity.order_id }); if (order) { order.paymentStatus = "paid"; order.paymentId = entity.id; await order.save(); } } } if (event.event === "refund.processed") { const entity = event.payload?.refund?.entity; if (entity) { await Refund.findOneAndUpdate({ razorpayRefundId: entity.id }, { $set: { status: "processed" } }); await Order.findOneAndUpdate({ refundId: entity.id }, { $set: { refundStatus: "processed" } }); } } res.json({ ok: true }); } catch (e) { console.error("Webhook error:", e); res.status(500).send("Webhook processing failed"); } });
app.use((req, res) => { res.status(404).json({ ok: false, message: "API route not found", path: req.originalUrl }); });
app.listen(PORT, () => { console.log("===================================="); console.log("MAHICART BACKEND STARTED"); console.log("Port:", PORT); console.log("===================================="); });
