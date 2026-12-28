import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import sgMail from '@sendgrid/mail';

export type InlineMailAttachment = {
  filename: string;
  path: string;
  cid: string;
};

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor() {
    const apiKey = process.env.SENDGRID_API_KEY;
    if (apiKey) {
      sgMail.setApiKey(apiKey);
    }
  }

  async sendHtmlEmail(options: {
    to: string;
    subject: string;
    html: string;
    text?: string;
    inlineAttachments?: InlineMailAttachment[];
    failureMessage?: string;
  }) {
    const apiKey = process.env.SENDGRID_API_KEY;
    const fromEmail = process.env.SENDGRID_FROM_EMAIL;

    if (!apiKey || !fromEmail) {
      this.logger.error(
        'SendGrid is not configured. Set SENDGRID_API_KEY and SENDGRID_FROM_EMAIL.',
      );
      throw new BadRequestException('Email service is not configured');
    }

    const attachments = options.inlineAttachments?.map((attachment) => ({
      content: readFileSync(attachment.path).toString('base64'),
      filename: attachment.filename,
      type: 'image/png',
      disposition: 'inline' as const,
      content_id: attachment.cid,
    }));

    try {
      await sgMail.send({
        to: options.to,
        from: {
          email: fromEmail,
          name: process.env.SENDGRID_FROM_NAME || 'CrediNet',
        },
        subject: options.subject,
        html: options.html,
        text: options.text,
        attachments,
      });
    } catch (error) {
      const err = error as {
        message?: string;
        response?: { body?: unknown };
      };
      this.logger.error(
        'SendGrid email error',
        JSON.stringify(err.response?.body ?? err.message),
      );
      throw new BadRequestException(
        options.failureMessage || 'Failed to send OTP email',
      );
    }
  }
}
