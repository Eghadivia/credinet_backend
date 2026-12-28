import { Injectable, InternalServerErrorException } from '@nestjs/common';
import axios from 'axios';

/**
 * Payment gateway service — currently wired to Flutterwave v3.
 * Kept under PaystackService name to avoid touching every module import.
 */
@Injectable()
export class PaystackService {
  private baseUrl =
    process.env.FLW_BASE_URL?.replace(/\/$/, '') ||
    'https://api.flutterwave.com/v3';

  private headers() {
    const secret = process.env.FLW_SECRET_KEY || process.env.FLW_SECRET || '';
    return {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
    };
  }

  /** Absolute frontend success URL — must be set or Flutterwave redirects to /hosted/undefined/... */
  private getPaymentSuccessRedirectUrl(): string {
    const raw = (
      process.env.FRONTEND_URL ||
      process.env.APP_FRONTEND_URL ||
      process.env.CLIENT_URL ||
      'https://www.credinet.net'
    )
      .trim()
      .replace(/\/$/, '');

    if (!raw || raw === 'undefined' || raw === 'null') {
      console.error('[FLW] FRONTEND_URL is missing/invalid', {
        FRONTEND_URL: process.env.FRONTEND_URL,
      });
      throw new InternalServerErrorException(
        'FRONTEND_URL is not configured. Set FRONTEND_URL on the server (e.g. https://www.credinet.net).',
      );
    }

    if (!/^https?:\/\//i.test(raw)) {
      console.error('[FLW] FRONTEND_URL must be an absolute http(s) URL', {
        FRONTEND_URL: raw,
      });
      throw new InternalServerErrorException(
        'FRONTEND_URL must start with http:// or https://',
      );
    }

    const redirectUrl = `${raw}/payment-success`;
    if (!process.env.FRONTEND_URL) {
      console.warn(
        '[FLW] FRONTEND_URL env not set — using fallback redirect:',
        redirectUrl,
      );
    }
    return redirectUrl;
  }

  private resolveRedirectUrl(clientUrl?: string): string {
    const fallback = this.getPaymentSuccessRedirectUrl();
    if (!clientUrl?.trim()) {
      return fallback;
    }

    try {
      const requested = new URL(clientUrl.trim());
      if (requested.protocol !== 'https:' && requested.protocol !== 'http:') {
        return fallback;
      }

      const requestedHost = requested.hostname.toLowerCase();
      const fallbackHost = new URL(fallback).hostname.toLowerCase();
      const stripWww = (host: string) => host.replace(/^www\./, '');
      const allowed =
        requestedHost === fallbackHost ||
        stripWww(requestedHost) === stripWww(fallbackHost) ||
        requestedHost === 'localhost' ||
        requestedHost === '127.0.0.1' ||
        requestedHost === 'credinet.net' ||
        requestedHost.endsWith('.credinet.net');

      if (!allowed) {
        return fallback;
      }
      return `${requested.origin}/payment-success`;
    } catch {
      return fallback;
    }
  }

  async initializePayment(data: {
    email: string;
    amount: number;
    reference: string;
    name?: string;
    phone?: string;
    redirectUrl?: string;
  }) {
    const redirectUrl = this.resolveRedirectUrl(data.redirectUrl);

    console.log('[FLW] initializePayment →', {
      tx_ref: data.reference,
      amount: data.amount,
      email: data.email,
      redirect_url: redirectUrl,
      FRONTEND_URL: process.env.FRONTEND_URL,
    });

    const customerPhone = (data.phone || '').trim();
    const customerName = (data.name || '').trim() || 'Customer';

    const customerObj: Record<string, string> = {
      email: data.email,
      name: customerName,
    };
    if (customerPhone) {
      customerObj.phonenumber = customerPhone;
    }

    const res = await axios.post(
      `${this.baseUrl}/payments`,
      {
        tx_ref: data.reference,
        amount: data.amount,
        currency: 'NGN',
        redirect_url: redirectUrl,
        customer: customerObj,
        customizations: {
          title: 'CrediNet Payment',
          description: 'Payment for CrediNet services',
        },
      },
      {
        headers: this.headers(),
      },
    );

    const payload = res.data?.data ?? {};
    console.log('[FLW] initializePayment ←', {
      status: res.data?.status,
      message: res.data?.message,
      link: payload.link,
      tx_ref: payload.tx_ref ?? data.reference,
      redirect_url: redirectUrl,
    });

    // Normalize so existing callers that expect Paystack-shaped fields keep working.
    return {
      ...payload,
      authorization_url: payload.link,
      link: payload.link,
      reference: payload.tx_ref ?? data.reference,
    };
  }

  /**
   * Verify by Flutterwave transaction id (numeric) or by our tx_ref (string).
   */
  async verifyPayment(referenceOrId: string | number) {
    const key = String(referenceOrId).trim();
    const byId = /^\d+$/.test(key);

    const url = byId
      ? `${this.baseUrl}/transactions/${key}/verify`
      : `${this.baseUrl}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(key)}`;

    console.log('[FLW] verifyPayment →', { key, byId, url });

    const res = await axios.get(url, {
      headers: this.headers(),
    });

    const data = res.data?.data ?? {};
    console.log('[FLW] verifyPayment ←', {
      gatewayStatus: res.data?.status,
      message: res.data?.message,
      id: data.id,
      tx_ref: data.tx_ref,
      flw_ref: data.flw_ref,
      paymentStatus: data.status,
      amount: data.amount,
      currency: data.currency,
    });

    return data;
  }

  async refundPayment(transactionId: string | number, amount?: number) {
    console.log('[FLW] refundPayment →', { transactionId, amount });
    try {
      const res = await axios.post(
        `${this.baseUrl}/transactions/${transactionId}/refund`,
        amount ? { amount } : {},
        {
          headers: this.headers(),
        },
      );

      console.log('[FLW] refundPayment ←', {
        status: res.data?.status,
        message: res.data?.message,
        data: res.data?.data,
      });

      return res.data;
    } catch (e: any) {
      console.error(
        '[FLW] refundPayment ERROR:',
        e?.response?.data || e.message,
      );
      throw new Error('Refund failed');
    }
  }
}
