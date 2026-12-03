// Legal pages for UK customers: privacy policy (UK GDPR / ICO "right to be informed"), terms and refunds
// (Consumer Rights Act 2015, Consumer Contracts Regulations 2013), allergens (Food Information Regulations 2014,
// FSA distance-selling guidance) and cookies (PECR). The business details come from the staff app's Settings.
import { useEffect } from "react";
import { api } from "../api.js";
import { Link, useApp, useLoad } from "../state.jsx";

const UPDATED = "3 December 2026";

function useBusiness() {
  const { restaurant } = useApp();
  const r = restaurant || {};
  const l = r.legal || {};
  const trading = r.name || "Pure Vegi";
  return {
    trading,
    who: l.legal_name && l.legal_name !== trading ? `${trading} (${l.legal_name})` : trading,
    legal: l.legal_name || trading,
    address: r.address || "324 Soho Rd, Handsworth, Birmingham B21 9NA",
    phone: r.phone || "0121 554 7949",
    email: l.contact_email || "",
    company: l.company_number || "",
    office: l.registered_office || "",
    vat: l.vat_number || "",
    ico: l.ico_registration || "",
    allergensChecked: l.allergens_checked_on || null,
  };
}

function Contact({ b }) {
  return (
    <ul>
      <li>By phone: <a href={`tel:${b.phone.replace(/\s/g, "")}`}>{b.phone}</a></li>
      {b.email && <li>By email: <a href={`mailto:${b.email}`}>{b.email}</a></li>}
      <li>By post or in person: {b.address}</li>
    </ul>
  );
}

// The business details UK law asks every online seller to show. Used in the footer and on each legal page.
export function BusinessDetails({ compact = false }) {
  const b = useBusiness();
  const parts = [
    b.legal,
    b.company && `Registered in England and Wales, company number ${b.company}`,
    b.office && b.office !== b.address && `Registered office: ${b.office}`,
    b.vat && `VAT number ${b.vat}`,
    b.ico && `ICO registration ${b.ico}`,
  ].filter(Boolean);
  return compact ? <span>{parts.join(" · ")}</span> : <p className="muted small">{parts.join(". ")}.</p>;
}

function LegalPage({ title, children }) {
  return (
    <article className="page narrow legal">
      <h1>{title}</h1>
      <p className="muted small">Last updated {UPDATED}</p>
      {children}
      <nav className="legal-nav" aria-label="Other policies">
        <Link to="/privacy">Privacy policy</Link> · <Link to="/terms">Terms and refunds</Link> · <Link to="/allergens">Allergens</Link> ·{" "}
        <Link to="/privacy#cookies">Cookies</Link>
      </nav>
      <BusinessDetails />
    </article>
  );
}

export function Privacy() {
  const b = useBusiness();
  useEffect(() => {  // "Cookies" link: jump to that part
    if (window.location.hash === "#cookies") setTimeout(() => document.getElementById("cookies")?.scrollIntoView(), 50);
  }, []);
  return (
    <LegalPage title="Privacy policy">
      <p>This explains what personal information {b.who} collects when you use our website, our app or our table
        QR ordering, why we need it, who we share it with and your rights. We only collect what we need to make and deliver
        your food.</p>

      <h2>Who we are</h2>
      <p>{b.legal} is the "data controller" for your information. You can contact us about privacy at any time:</p>
      <Contact b={b} />
      {b.ico && <p>We are registered with the Information Commissioner's Office (ICO), reference {b.ico}.</p>}

      <h2>What we collect</h2>
      <ul>
        <li><b>Your details:</b> name, mobile number and email address, when you order or create an account.</li>
        <li><b>Delivery address:</b> the address and postcode you give us, and its map position so we can work out the delivery fee and route.</li>
        <li><b>Your orders:</b> what you ordered, when, how much you paid, any tip, offer code and notes you add.</li>
        <li><b>Allergies and dietary needs:</b> only if you choose to tell us in your order notes. This can be health information, so we use it only
          to prepare your food safely and never for anything else.</li>
        <li><b>Payments:</b> card payments are handled by Stripe. We never see or store your full card number; we only receive confirmation that you paid.</li>
        <li><b>Your account:</b> your password is stored in scrambled (hashed) form that nobody, including us, can read.</li>
        <li><b>Notifications:</b> if you allow them, a technical address for sending order updates to your browser or phone.</li>
        <li><b>Security records:</b> your internet (IP) address is briefly used to stop password guessing and abuse.</li>
      </ul>

      <h2>Why we use it, and our legal basis</h2>
      <ul>
        <li><b>To take, prepare, deliver and update you about your order</b>: this is needed to carry out our contract with you.</li>
        <li><b>To save your delivery details</b> so that when you phone us, we can find your address by your postcode or number and take
          your order quickly: our legitimate interests. Ask us any time and we'll remove them.</li>
        <li><b>To keep sales and payment records</b>: we have a legal obligation to keep accounting and tax records.</li>
        <li><b>To keep the website safe, prevent fraud and misuse of offers</b> (for example one account per phone number): our legitimate interests.</li>
        <li><b>To ask for a review after your order</b>: our legitimate interests. You can ignore it.</li>
        <li><b>Offers by email</b>: only if you ticked the box (your consent). You can stop at any time.</li>
        <li><b>Allergy information</b> in your notes: with your explicit consent, given by choosing to tell us. You can leave it out and call us instead.</li>
      </ul>

      <h2>Who we share it with</h2>
      <p>We never sell your information. We share it only with services that help us run the restaurant, under contracts that protect it:</p>
      <ul>
        <li><b>Stripe</b>: card payments, fraud checks and refunds.</li>
        <li><b>Render</b>: secure hosting of our website and database, in the European Union.</li>
        <li><b>Brevo</b>: sending order and password emails.</li>
        <li><b>Postcodes.io</b>: checking a postcode is real (only the postcode is sent).</li>
        <li><b>Google</b>: the fonts on our website and our Google reviews page if you choose to open it.</li>
        <li><b>Text message and app notification services</b>, if we send you order updates that way.</li>
        <li><b>Our own drivers and staff</b>, who see only what they need for your order.</li>
      </ul>
      <p>Some of these companies may handle information outside the UK (for example Stripe in the USA). When they do, they use the safeguards
        UK law requires, such as approved data transfer agreements.</p>

      <h2>How long we keep it</h2>
      <ul>
        <li><b>Orders and payments</b>: up to 6 years, because tax law requires us to keep sales records.</li>
        <li><b>Your account</b>: until you delete it. You can delete it yourself under <Link to="/account">My account</Link>.
          Your orders then stay in our records without your name, phone, email or address.</li>
        <li><b>Security records</b> of IP addresses: a few hours.</li>
      </ul>

      <h2>Your rights</h2>
      <p>Under UK data protection law you can ask us to:</p>
      <ul>
        <li>give you a copy of the information we hold about you;</li>
        <li>correct anything that is wrong;</li>
        <li>delete your information (unless we must keep it by law, like sales records);</li>
        <li>limit or stop how we use it, or object to it;</li>
        <li>give you your information in a format you can take elsewhere;</li>
        <li>stop sending offers (withdraw consent) at any time.</li>
      </ul>
      <p>Contact us using the details above. We'll reply within one month and it's free. If you're unhappy with how we handled your information,
        you can complain to the Information Commissioner's Office at <a href="https://ico.org.uk/make-a-complaint/" target="_blank" rel="noreferrer">ico.org.uk</a> or on 0303 123 1113.</p>

      <h2>Keeping it safe</h2>
      <p>Our website only works over an encrypted (HTTPS) connection. Staff use their own logins with limited access, passwords are hashed,
        and logins are protected against guessing.</p>

      <h2 id="cookies">Cookies and storage on your device</h2>
      <p>We don't use advertising or tracking cookies, and we don't use analytics. So you won't see a cookie banner. We only store what the website
        needs to work (UK law calls these "strictly necessary"):</p>
      <ul>
        <li><b>Your basket</b>, so it's still there if you refresh the page.</li>
        <li><b>Your login</b>, so you stay logged in.</li>
        <li><b>Your order and table links</b>, so you can follow your order and pay for your table.</li>
      </ul>
      <p>When you pay by card, Stripe may set its own cookies to prevent fraud; these are also strictly necessary. If we ever add analytics or
        marketing cookies, we will ask for your permission first.</p>

      <h2>Children</h2>
      <p>Our website is not meant for children under 13, and we don't knowingly collect their information.</p>

      <h2>Changes</h2>
      <p>If we change this policy we'll update the date at the top. Important changes will be shown on our website.</p>
    </LegalPage>
  );
}

export function Terms() {
  const b = useBusiness();
  return (
    <LegalPage title="Terms and refunds">
      <p>These terms apply when you order from {b.who} through our website, our app or a table QR code. Please read them before ordering.
        They don't affect your legal rights as a consumer.</p>

      <h2>1. Who we are</h2>
      <p>{b.legal}, trading as {b.trading}, {b.address}.</p>
      <Contact b={b} />

      <h2>2. Your order</h2>
      <ul>
        <li>When you place an order and pay, we send it to our kitchen. Our contract with you starts when the kitchen accepts it.</li>
        <li>We may decline an order (for example if a dish has sold out, the kitchen is too busy, or your address is outside our delivery area).
          If we do, you get a full refund straight away.</li>
        <li>Prices are shown on the menu, in pounds{b.vat ? ", including VAT" : ""}. The delivery fee, any offer and any tip are shown before you pay.</li>
        <li>Table orders are paid before they go to the kitchen, either online or at our till.</li>
      </ul>

      <h2>3. Delivery and collection</h2>
      <ul>
        <li>The times we show (for example "about 45 minutes") are our best estimate. On busy nights it can take longer and we'll tell you.</li>
        <li>Please be available at the address and phone number you gave. If our driver can't reach you, we'll try to call you.
          If we can't deliver because nobody is there, we may not be able to refund the order, as the food can't be resold.</li>
        <li>For collection, please collect your order at the time we tell you.</li>
        <li>Delivery hours, area, minimum order and fees are shown on our website and may change.</li>
      </ul>

      <h2>4. Cancelling</h2>
      <ul>
        <li>You can cancel your order yourself, for a full refund, until our kitchen accepts it.</li>
        <li>Once the kitchen has accepted it, we start cooking, so it can't be cancelled. Hot food made to order is perishable,
          so the usual 14-day right to cancel online purchases doesn't apply (Consumer Contracts Regulations 2013).</li>
      </ul>

      <h2>5. Something wrong with your order?</h2>
      <p>Under the Consumer Rights Act 2015, our food must be as described and of satisfactory quality. If anything is missing, wrong or not
        right, please contact us as soon as possible, ideally within 24 hours, with your order number (and a photo if you can). We'll put it right
        with a replacement or a full or partial refund.</p>

      <h2>6. Refunds</h2>
      <p>Card refunds go back to the card you paid with, usually within 5 to 10 working days depending on your bank. Cash payments are refunded at the restaurant.</p>

      <h2>7. Allergies</h2>
      <p>Each dish shows its allergens. Our kitchen handles all 14 major allergens, so we can't guarantee any dish is completely free of them.
        If you have a food allergy, please call us before ordering. See our <Link to="/allergens">allergen information</Link>.</p>

      <h2>8. Offers and tips</h2>
      <ul>
        <li>Offers have their own conditions shown with them (for example one per customer, minimum spend or dates). We may end an offer at any time,
          and we may cancel an order that misuses an offer (for example using several accounts).</li>
        <li>Tips go to our staff.</li>
      </ul>

      <h2>9. Your account</h2>
      <ul>
        <li>One account per person, email and phone number. Please keep your password private.</li>
        <li>We may block an account or a phone number that places fake orders, abuses our staff or misuses offers.</li>
        <li>You can delete your account at any time under My account.</li>
      </ul>

      <h2>10. Our responsibility</h2>
      <p>We're responsible for loss or damage that is a foreseeable result of us breaking these terms or not taking reasonable care. We don't limit
        our responsibility where it would be unlawful, including for death or personal injury caused by our negligence.</p>

      <h2>11. Law and complaints</h2>
      <p>These terms are governed by the law of England and Wales, and you can bring a claim in the courts of England and Wales (or, if you live in
        Scotland or Northern Ireland, your local courts). If you have a complaint, please contact us first and we'll do our best to sort it out.</p>
    </LegalPage>
  );
}

export function Allergens() {
  const b = useBusiness();
  const menu = useLoad(() => api("/menu"));
  const items = (menu.data || []).flatMap((c) => c.items.map((i) => ({ ...i, category: c.name })));
  return (
    <LegalPage title="Allergen information">
      <div className="allergy-callout" role="note">
        <b>Have a food allergy or intolerance?</b> Please call us on <a href={`tel:${b.phone.replace(/\s/g, "")}`}>{b.phone}</a> before you
        order, and add it to your order notes too. Our team will tell you what's safe.
      </div>
      <p>Every dish on our menu shows which of the 14 major allergens it contains. The full list is below. When your order arrives,
        the allergens are listed on your order page as well.</p>
      <p><b>Please note:</b> all our food is made in one kitchen where celery, cereals containing gluten, crustaceans, eggs, fish, lupin, milk,
        molluscs, mustard, tree nuts, peanuts, sesame, soya and sulphites may be present or handled. We follow careful procedures, but we can't
        guarantee that any dish is completely free from allergens. We're a vegetarian restaurant; dishes marked vegan contain no animal products.</p>
      {b.allergensChecked && <p className="muted small">Our allergen information was last checked by our team on {new Date(b.allergensChecked).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.</p>}

      <h2>Allergens in each dish</h2>
      {menu.loading && <p className="muted">Loading the menu…</p>}
      {items.length > 0 && (
        <div className="allergen-table-wrap">
          <table className="allergen-table">
            <thead><tr><th>Dish</th><th>Contains</th></tr></thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td><b>{i.name}</b><span className="muted small"> · {i.category}{i.is_vegan ? " · vegan" : ""}</span></td>
                  <td>{i.allergens?.length ? i.allergens.join(", ") : <span className="muted">None of the 14 listed (ask us to be sure)</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">Sauces and extras you add may contain other allergens. Please ask us if you're not sure.</p>
    </LegalPage>
  );
}
