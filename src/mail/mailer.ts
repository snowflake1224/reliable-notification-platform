import nodemailer from "nodemailer";
import type { Notification } from "../types.js";

export interface Mailer {
  send(notification: Notification): Promise<void>;
}

export class SmtpMailer implements Mailer {
  private readonly transport;

  constructor(host: string, port: number) {
    this.transport = nodemailer.createTransport({
      host,
      port,
      secure: false,
      pool: true,
      maxConnections: 10,
      connectionTimeout: 5000,
      socketTimeout: 10_000
    });
  }

  async send(notification: Notification): Promise<void> {
    await this.transport.sendMail({
      from: "noreply@notifications.local",
      to: notification.recipient,
      subject: notification.subject,
      text: notification.body,
      // Stable id per notification, so a provider can drop a resend after a worker crash.
      messageId: `<${notification.id}@notifications.local>`
    });
  }

  close(): void {
    this.transport.close();
  }
}
