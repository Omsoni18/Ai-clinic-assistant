import { templateMessage } from '../src/reminders/reminder-texts';
import { toCloudPayload } from '../src/whatsapp/whatsapp.sender';

describe('payment message templates', () => {
  it('builds the Cloud API template with body variables and no buttons', () => {
    const msg = templateMessage('payment_link', 'gu', ['Amit', 'Smile Dental', 'INV/2026-27/0007', '₹4,500', 'https://rzp.io/l/abc', '7']);
    expect(msg.text).toBe('નમસ્તે Amit, Smile Dental નું તમારું બિલ INV/2026-27/0007 ₹4,500 નું છે. UPI અથવા કાર્ડથી અહીં ચુકવણી કરો: https://rzp.io/l/abc આ લિંક 7 દિવસ ચાલશે.');
    expect(toCloudPayload(msg)).toEqual({
      type: 'template',
      template: {
        name: 'payment_link',
        language: { code: 'gu' },
        components: [{ type: 'body', parameters: ['Amit', 'Smile Dental', 'INV/2026-27/0007', '₹4,500', 'https://rzp.io/l/abc', '7'].map((text) => ({ type: 'text', text })) }],
      },
    });
  });

  it('cleans variables WhatsApp would reject, and honours a renamed template', () => {
    process.env.WHATSAPP_TEMPLATE_PAYMENT_RECEIPT = 'clinic_payment_receipt_v2';
    const msg = templateMessage('payment_receipt', 'en', ['Amit', 'Smile\nDental\tCare     Clinic', '₹500', 'INV/1']);
    expect(msg.name).toBe('clinic_payment_receipt_v2');
    expect(msg.params[1]).toBe('Smile Dental Care   Clinic');
    expect(msg.text).toContain('received ₹500 for bill INV/1');
    delete process.env.WHATSAPP_TEMPLATE_PAYMENT_RECEIPT;
  });
});
