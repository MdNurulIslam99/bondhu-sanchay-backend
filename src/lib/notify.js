import nodemailer from 'nodemailer';
import { env } from '../config/env.js';

const emailReady = () => Boolean(env.smtpUrl && env.mailFrom);
/** In development the code is printed in the server terminal when email is not set up. */
export const canSendCodes = () => emailReady() || env.nodeEnv !== 'production';

const maskEmail = email => String(email).replace(/^(.).*(@.*)$/, '$1***$2');

export const outbox = []; // used by the tests

const resetEmail = code => ({
  subject: 'Your Bondhu Sanchay password reset code',
  text: `Bondhu Sanchay\n\nYour password reset code is: ${code}\n\nThis code is valid for 5 minutes. Enter it on the website to set a new password.\nDo not share this code with anyone.\n\nIf you did not ask to reset your password, you can ignore this email. Your password will not change.`,
  html: `<div style="margin:0;padding:24px 12px;background:#f6f3ea;font-family:Arial,Helvetica,sans-serif;color:#1c2b24">
  <div style="max-width:460px;margin:0 auto;background:#ffffff;border:1px solid #e4e0d2;border-radius:14px;padding:28px 24px">
    <p style="margin:0 0 4px;font-size:18px;font-weight:bold;color:#0f5a45">Bondhu Sanchay</p>
    <p style="margin:0 0 20px;font-size:12px;letter-spacing:1.5px;color:#8a8f86">SAVE &middot; INVEST &middot; GROW</p>
    <p style="margin:0 0 8px;font-size:16px">Use this code to reset your password:</p>
    <p style="margin:16px 0;padding:14px 0;text-align:center;background:#eef4e9;border-radius:10px;font-size:34px;font-weight:bold;letter-spacing:8px;color:#0f5a45">${code}</p>
    <p style="margin:0 0 6px;font-size:14px">This code is valid for <strong>5 minutes</strong>. Enter it on the website to set a new password.</p>
    <p style="margin:0 0 18px;font-size:14px;color:#a4492a"><strong>Do not share this code with anyone.</strong></p>
    <p style="margin:0;padding-top:14px;border-top:1px solid #eee;font-size:12px;color:#8a8f86">If you did not ask to reset your password, you can ignore this email. Your password will not change.</p>
  </div>
</div>`,
});

export async function sendResetCode(user, code) {
  if (env.nodeEnv === 'test') return outbox.push({ email: user.email, code });
  if (!emailReady()) return console.log(`[development only] Password reset code for ${user.email}: ${code}`);
  await nodemailer.createTransport(env.smtpUrl).sendMail({ from: env.mailFrom, to: user.email, ...resetEmail(code) });
  console.log(`Password reset code emailed to ${maskEmail(user.email)}`);
}
