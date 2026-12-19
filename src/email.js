import nodemailer from "nodemailer";

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "localhost",
  port: Number(process.env.SMTP_PORT) || 1025,
  secure: false,
});

export async function sendEmail({ recipient, subject, body }) {
  await transporter.sendMail({
    from: "noreply@notifications.local",
    to: recipient,
    subject,
    text: body,
  });
}

/*
  Short description:
  Sends one email through Mailpit SMTP (default localhost:1025).
  Used by the worker after a job is claimed.
*/
