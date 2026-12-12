import nodemailer from 'nodemailer';

export const hasResetEmail = () => Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);

export function canPreviewReset(req) {
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip);
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(req.get('host') || '');
  return process.env.NODE_ENV !== 'production' && process.env.PASSWORD_RESET_DEV_MODE === 'true'
    && loopback && localHost && !req.get('x-forwarded-for') && !hasResetEmail();
}

export const resetEmail = {
  async send(to, resetUrl) {
    const port = Number(process.env.SMTP_PORT || 587);
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      requireTLS: port !== 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      connectionTimeout: 10000,
      socketTimeout: 10000,
    });
    await transport.sendMail({
      from: process.env.SMTP_FROM,
      to,
      subject: 'Reset your QuickChat password',
      text: `You requested a QuickChat password reset. Open this link within 15 minutes:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email. Your password has not changed.`,
    });
  },
};
