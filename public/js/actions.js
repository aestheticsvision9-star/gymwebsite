// Reusable modals used from several pages: record payment, send a message to one member.
import { h, get, post, field, input, select, formData, openModal, guard, toast, money, today } from './ui.js';

export function recordPayment(member, { suggested = 0, onDone } = {}) {
  const form = h('form', { class: 'form-grid', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(form);
    const r = await guard(() => post('/api/payments', { ...d, member_id: member.id }));
    if (!r) return;
    close();
    toast(r.remaining_due > 0 ? `Saved. ${money(r.remaining_due)} still pending.` : r.advance > 0 ? `Saved. ${money(r.advance)} paid in advance.` : 'Saved. All dues cleared.');
    onDone?.();
  } },
  field('Amount', input('amount', { type: 'number', min: '0.01', step: '0.01', required: true, value: suggested || '' }),
    suggested ? `Pending: ${money(suggested)}. Payments clear the oldest month first.` : 'Payments clear the oldest month first.'),
  field('Method', select('method', [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank transfer']], 'upi')),
  field('Date', input('paid_on', { type: 'date', value: today(), required: true })),
  field('Note', input('note', { maxlength: 200, placeholder: 'optional' })),
  h('div', { class: 'full actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save payment')));
  const close = openModal(`Record payment · ${member.name}`, form);
}

// Two buttons, WhatsApp and SMS. Each is a real link with the text filled in, so one tap opens the chat straight from here.
// Tapping one also logs the message as sent (feeds "Last reminder" on Payments & dues); the pop-up stays open so both can be used.
// `welcome` = { text, phone } sends the welcome message for a member that was just approved instead of the dues reminder.
export async function composeMessage(member, { onDone, welcome } = {}) {
  const prev = welcome || await guard(() => get(`/api/messages/preview/${member.id}`));
  if (!prev) return;
  const body = h('textarea', { name: 'body', maxlength: '1000', required: true, oninput: () => sync() }, prev.text || `Hi ${member.name}, `);
  const kind = () => (welcome ? 'welcome' : prev.text && body.value === prev.text ? 'reminder' : 'custom');

  const button = (channel, label) => {
    const a = h('a', { class: 'btn primary', rel: 'noopener noreferrer', onclick: async () => {
      if (!a.hasAttribute('href')) return;
      const r = await guard(() => post('/api/messages/send', { member_id: member.id, body: body.value, channel, opened: true, kind: kind() }));
      if (!r) return;
      toast(`${channel === 'sms' ? 'SMS' : 'WhatsApp'} opened and logged as sent`);
      onDone?.();
    } }, label);
    a.dataset.channel = channel;
    return a;
  };
  const wa = button('whatsapp', 'Send on WhatsApp');
  const sms = button('sms', 'Send as SMS');

  function sync() {
    const text = encodeURIComponent(body.value);
    const ok = prev.phone && body.value.trim();
    for (const a of [wa, sms]) {
      if (!ok) { a.removeAttribute('href'); a.removeAttribute('target'); continue; }
      const isSms = a.dataset.channel === 'sms';
      a.setAttribute('href', isSms ? `sms:+${prev.phone}?body=${text}` : `https://wa.me/${prev.phone}?text=${text}`);
      if (isSms) a.removeAttribute('target'); else a.setAttribute('target', '_blank');
    }
  }
  sync();

  const hint = welcome ? 'Edit if you like, then tap WhatsApp or SMS to send it.' : prev.text ? 'Pre-filled with this member’s pending months.' : 'This member has no pending dues.';
  const form = h('div', {},
    h('div', { class: 'form-grid' }, h('div', { class: 'full' }, field('Message', body, hint))),
    prev.phone ? null : h('div', { class: 'callout warn' }, 'This member has no valid phone number. Add one on the Members page.'),
    h('div', { class: 'actions' }, wa, sms, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Done')));
  const close = openModal(`${welcome ? 'Welcome message' : 'Message'} · ${member.name}`, form);
}
