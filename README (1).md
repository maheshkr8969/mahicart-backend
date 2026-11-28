# MahiCart Backend - Setup (5 minute)

## 1. Supabase
- supabase.co -> New Project
- SQL Editor me supabase.sql paste karke Run karo
- Settings -> API se SUPABASE_URL aur SERVICE_ROLE key copy karo

## 2. Backend chalao
```
npm install
cp .env.example .env  (usme apni keys bharo)
npm start
```
Local me chalega: http://localhost:5000

## 3. Deploy (Free)
- Render.com -> New Web Service -> ye folder upload / GitHub
- Environment Variables me .env wali sab keys dalo
- Deploy ke baad milega: https://mahicart-backend.onrender.com

## 4. MahiCart HTML me sirf 1 line connect karni hai
Tumhare HTML me already hai:
window.MAHICART_CONFIG = { apiBase: ... }

Browser Console me ya Settings me ye chalao:
localStorage.setItem('mahicart_api_base', 'https://mahicart-backend.onrender.com');
localStorage.setItem('mahicart_rzp_key', 'rzp_test_XXXX');

Bas! Frontend ka design / HTML kuch change nahi hoga.
