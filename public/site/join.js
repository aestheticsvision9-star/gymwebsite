// Membership form -> POST /api/join (stored for the owner to approve in the admin "New members" tab)
document.getElementById('year').textContent = new Date().getFullYear();

const form = document.getElementById('join-form');
const msg = document.getElementById('form-msg');
const submit = document.getElementById('join-submit');
const done = document.getElementById('join-done');

const pad = (n) => String(n).padStart(2, '0');
const d = new Date();
form.admission_date.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
form.dob.max = `${d.getFullYear() - 8}-12-31`;

// amount to pay now = package price + add-ons (cardio is per month of the package). Keep in sync with server/addons.js.
const UPI_ID = 'pinkuhazarika906@cnrb';
const payAmount = document.getElementById('pay-amount');
const upiLink = document.getElementById('upi-link');
function updateAmount() {
  const pkg = form.querySelector('input[name="package"]:checked');
  if (!pkg) { payAmount.textContent = 'choose your package above'; return; }
  const months = Number(pkg.dataset.months);
  const total = Number(pkg.dataset.amount) + (form.addon_cardio.checked ? 200 * months : 0) + (form.addon_pt.checked ? 2000 : 0);
  payAmount.textContent = `₹${total.toLocaleString('en-IN')}`;
  upiLink.href = `upi://pay?pa=${UPI_ID}&pn=${encodeURIComponent('Vision Aesthetics')}&am=${total}&cu=INR`;
}
form.addEventListener('change', updateAmount);
updateAmount();

const copyBtn = document.getElementById('copy-upi');
copyBtn.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(UPI_ID); copyBtn.textContent = 'Copied ✓'; } catch { copyBtn.textContent = 'Select the ID and copy'; }
  setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2500);
});

function show(text, kind) {
  msg.textContent = text;
  msg.className = `form-msg ${kind}`;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!form.checkValidity()) {
    form.reportValidity();
    show('Please fill in every required field.', 'err');
    return;
  }
  const data = {};
  for (const el of form.elements) {
    if (!el.name || el.type === 'submit') continue;
    if (el.type === 'radio') { if (el.checked) data[el.name] = el.value; continue; }
    data[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim();
  }
  submit.disabled = true;
  show('Sending…', 'ok');
  try {
    const res = await fetch('/api/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'gym-ui' },
      body: JSON.stringify(data),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || 'Something went wrong. Please try again or call the gym.');
    form.hidden = true;
    done.hidden = false;
    done.scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    show(err.message, 'err');
    submit.disabled = false;
  }
});
