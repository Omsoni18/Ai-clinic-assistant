/**
 * Sends sign-in codes from your own Gmail, for EMAIL_PROVIDER=gmail.
 * Paste this whole file into a new project at script.google.com (steps in docs/RENDER.md,
 * "Sign-in codes"), put your own secret below, and deploy it as a Web app.
 *
 * It only ever sends the fixed sign-in-code email, and only when the secret matches, so even
 * someone who learns the secret cannot use it to send anything else from your Gmail.
 */

// Paste the same long random text that you put in Render as EMAIL_API_KEY (at least 24 characters).
const SECRET = 'PASTE-YOUR-SECRET-HERE';

function doPost(e) {
  var out = { ok: false };
  try {
    var d = JSON.parse(e.postData.contents);
    var email = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
    if (SECRET.length < 24 || SECRET === 'PASTE-YOUR-SECRET-HERE') {
      out.error = 'secret not set in the script';
    } else if (d.secret !== SECRET) {
      out.error = 'forbidden';
    } else if (!email.test(String(d.to)) || !/^\d{6}$/.test(String(d.code))) {
      out.error = 'bad request';
    } else {
      var code = String(d.code);
      var name = String(d.name || 'AI Clinic Assistant').replace(/[^\w .'-]/g, '').slice(0, 60);
      MailApp.sendEmail({
        to: String(d.to),
        subject: 'Your sign-in code',
        name: name,
        body: 'Your sign-in code is ' + code + '\n\nIt works for 5 minutes. Never share it: we will never call or message you to ask for it.\nIf you did not try to sign in, ignore this email.',
        htmlBody: '<p>Your sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">' + code + '</p>' +
          '<p>It works for 5 minutes. Never share it: we will never call or message you to ask for it.</p>' +
          '<p style="color:#666">If you did not try to sign in, ignore this email.</p>',
      });
      out = { ok: true };
    }
  } catch (err) {
    out.error = 'bad request';
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/** Run this once from the editor (select it, click Run) to grant permission and get a test email. */
function testSend() {
  MailApp.sendEmail(Session.getActiveUser().getEmail(), 'Gmail sender works', 'Sign-in codes can now be sent from this Gmail.');
}
