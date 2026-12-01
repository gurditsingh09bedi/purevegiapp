# Going live on Render

Everything is described in `render.yaml`. After the first set-up, every `git push` to `main` updates the live site.

| Part | Render name | Address |
|---|---|---|
| Server (API + notifications) | purevegi-api | https://purevegi-api.onrender.com |
| Customer website | purevegi-web | purevegi.co.uk, www.purevegi.co.uk |
| Staff app | purevegi-staff | staff.purevegi.co.uk |
| Database | purevegi-db | (private) |

## 1. Create everything
1. Sign up at https://render.com with your GitHub account.
2. **New > Blueprint**, choose the `purevegiapp` repo, press **Apply**.
3. Render asks for the values marked "sync: false". Fill in at least:
   - `PV_OWNER_EMAIL`: the owner's login email
   - `PV_OWNER_PASSWORD`: a strong password (10+ characters). Type it yourself, never share it.
   - `PV_DEVELOPER_EMAILS`: your own email (for the hidden Security monitor)
   - Stripe keys can be added later (until then online card payment is off; till and pay-at-counter work).
4. Wait for all four to turn green (5-10 minutes the first time).
5. Open the staff app address, log in as the owner. Then in Render remove `PV_OWNER_PASSWORD` (it is only used once).

## 2. Your domain
In Render, open **purevegi-web > Settings > Custom domains**, add `purevegi.co.uk` and `www.purevegi.co.uk`.
Open **purevegi-staff > Settings > Custom domains**, add `staff.purevegi.co.uk`.
Render shows the DNS records; add them where the domain was bought:
- `purevegi.co.uk`: an **A** record to Render's IP shown on screen (or ALIAS/ANAME if offered)
- `www` and `staff`: **CNAME** records to the `.onrender.com` addresses shown
HTTPS certificates are made by Render automatically once DNS works (minutes to a few hours).

## 3. Card payments (Stripe)
1. Stripe dashboard > Developers > API keys: put the secret key in `PV_STRIPE_SECRET_KEY` (purevegi-api)
   and the publishable key in `VITE_STRIPE_PK` (purevegi-web, then redeploy it).
2. Stripe > Developers > Webhooks > add endpoint `https://purevegi-api.onrender.com/payments/stripe-webhook`,
   events `payment_intent.succeeded`; put its signing secret in `PV_STRIPE_WEBHOOK_SECRET`.

## 4. After going live
- Print the table QR codes from **Tables** (they open purevegi.co.uk).
- Give each member of staff their own login in **Staff**.
- Check the Security monitor (your developer login) is all green.
