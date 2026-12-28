/* eslint-disable @typescript-eslint/no-base-to-string */
import { existsSync } from 'fs';
import { join } from 'path';
import PDFDocument from 'pdfkit';
import { resolveDebtDisplayFields } from 'src/integrations/vtugate-response.util';
import { APP_TIME_ZONE, formatLagosDateTime } from 'src/time/lagos-time';

type PdfDoc = InstanceType<typeof PDFDocument>;

export class ReceiptService {
  private readonly brand = {
    navy: '#111827',
    muted: '#6B7280',
    border: '#E5E7EB',
    soft: '#F8FAFC',
    card: '#F3F4F6',
    red: '#E11D48',
    coral: '#FF6B68',
    pink: '#F45CA0',
    purple: '#7C3AED',
    success: '#16A34A',
    pending: '#F59E0B',
    failed: '#DC2626',
    dark: '#111827',
  };

  private formatDate(d: any) {
    try {
      const formatted = formatLagosDateTime(d);
      return formatted || String(d ?? '');
    } catch {
      return String(d ?? '');
    }
  }

  private longDate(d: any) {
    try {
      return new Date(d).toLocaleDateString('en-US', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: APP_TIME_ZONE,
      });
    } catch {
      return String(d ?? '');
    }
  }

  private money(v: any) {
    const n = Number(v || 0);
    return `NGN ${n.toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  private moneyParts(v: any) {
    const n = Number(v || 0);
    return n.toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  private safeText(v: any) {
    return String(v ?? '');
  }

  private logoPath() {
    const candidates = [
      join(process.cwd(), 'public/assets/images/receipt-logo.png'),
      join(process.cwd(), 'public/assets/images/newlogo.png'),
      join(
        process.cwd(),
        '../credinetfrontend/public/assets/images/receipt-logo.png',
      ),
      join(
        process.cwd(),
        '../credinetfrontend/public/assets/images/home-2/newlogo.png',
      ),
      join(
        process.cwd(),
        'credinetfrontend/public/assets/images/home-2/newlogo.png',
      ),
    ];
    return candidates.find((path) => existsSync(path));
  }

  private renderWordmark(doc: PdfDoc, x: number, y: number, width = 72) {
    const logo = this.logoPath();
    if (logo) {
      try {
        doc.image(logo, x, y, { width });
        return;
      } catch {
        // fall through
      }
    }

    doc
      .font('Helvetica-Bold')
      .fontSize(18)
      .fillColor('#F43F5E')
      .text('CrediNet', x, y + 8);
  }

  private fullName(user: any) {
    return (
      [user?.firstName, user?.lastName].filter(Boolean).join(' ') || 'Customer'
    );
  }

  private recipient(tx: any) {
    return tx?.phone || tx?.meterNumber || tx?.smartcard || '-';
  }

  private statusMeta(statusValue: any, paymentStatus?: any) {
    const rawStatus = String(statusValue || '').toUpperCase();
    const rawPay = String(paymentStatus || '').toUpperCase();
    const lowerStatus = rawStatus.toLowerCase();

    if (
      lowerStatus.includes('cancel') ||
      rawStatus === 'CANCELLED' ||
      rawStatus === 'CANCELED'
    ) {
      return { label: 'CANCELLED', color: this.brand.failed, bg: '#FDECEC' };
    }
    if (lowerStatus.includes('expir')) {
      return { label: 'EXPIRED', color: this.brand.failed, bg: '#FDECEC' };
    }
    if (lowerStatus.includes('fail') || lowerStatus.includes('error')) {
      return { label: 'FAILED', color: this.brand.failed, bg: '#FDECEC' };
    }
    if (lowerStatus.includes('refund')) {
      return { label: 'REFUNDED', color: this.brand.purple, bg: '#F3EAFE' };
    }
    if (rawPay === 'PAID' || lowerStatus.includes('success')) {
      return { label: 'SUCCESSFUL', color: this.brand.success, bg: '#EAF7EF' };
    }
    return { label: 'PENDING', color: this.brand.pending, bg: '#FFF4DD' };
  }

  private isInsufficient(reason: unknown) {
    return /insufficient\s+(wallet\s+)?(fund|balance)|insufficient\s+fund/i.test(
      String(reason || ''),
    );
  }

  private pill(
    doc: PdfDoc,
    text: string,
    x: number,
    y: number,
    w: number,
    color: string,
    bg: string,
  ) {
    doc.roundedRect(x, y, w, 18, 9).fill(bg);
    doc
      .font('Helvetica-Bold')
      .fontSize(7.5)
      .fillColor(color)
      .text(text, x, y + 5, { width: w, align: 'center' });
  }

  private labelValue(
    doc: PdfDoc,
    label: string,
    value: any,
    x: number,
    y: number,
    w = 160,
  ) {
    doc
      .font('Helvetica-Bold')
      .fontSize(7)
      .fillColor('#9CA3AF')
      .text(label.toUpperCase(), x, y, { width: w });
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor(this.brand.navy)
      .text(this.safeText(value) || '—', x, y + 12, { width: w });
  }

  private renderReceipt(doc: PdfDoc, tx: any, user: any) {
    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const x = 36;
    const w = pageW - 72;
    const status = this.statusMeta(tx.status, tx.paymentStatus);
    const settled =
      status.label === 'SUCCESSFUL'
        ? 'Settled'
        : status.label === 'FAILED'
          ? 'Failed'
          : status.label === 'CANCELLED'
            ? 'Cancelled'
            : status.label === 'EXPIRED'
              ? 'Expired'
              : status.label;
    const settledColor =
      status.label === 'SUCCESSFUL'
        ? '#4ADE80'
        : status.label === 'PENDING'
          ? '#FBBF24'
          : '#F87171';

    doc.rect(0, 0, pageW, pageH).fill('#FFFFFF');
    doc.rect(x, 28, 6, 86).fill(this.brand.red);

    this.renderWordmark(doc, x + 22, 36, 72);

    this.pill(doc, status.label, x + w - 108, 38, 96, status.color, status.bg);

    doc
      .font('Helvetica-Bold')
      .fontSize(24)
      .fillColor(this.brand.navy)
      .text('Payment Receipt', x + 22, 78);
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor(this.brand.muted)
      .text(
        'Secure transaction receipt generated for your account.',
        x + 22,
        106,
      );

    const cardY = 132;
    const rightW = 188;
    const leftW = w - rightW - 14;

    doc.roundedRect(x, cardY, leftW, 148, 16).fill('#F8FAFC');
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor('#9CA3AF')
      .text('CUSTOMER INFORMATION', x + 16, cardY + 14);
    this.labelValue(doc, 'Name', this.fullName(user), x + 16, cardY + 36, 140);
    this.labelValue(doc, 'Phone', user?.phone, x + 170, cardY + 36, 120);
    this.labelValue(doc, 'Email Address', user?.email, x + 16, cardY + 76, 250);
    this.labelValue(
      doc,
      'Transaction Date & Time',
      this.longDate(tx.createdAt),
      x + 16,
      cardY + 112,
      250,
    );

    doc.roundedRect(x + leftW + 14, cardY, rightW, 148, 16).fill('#111827');
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor('#9CA3AF')
      .text('TOTAL PAID', x + leftW + 30, cardY + 18);
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor('#F43F5E')
      .text('NGN', x + leftW + 30, cardY + 40, { continued: true })
      .fillColor('#FFFFFF')
      .fontSize(22)
      .text(`  ${this.moneyParts(tx.amount)}`);
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#9CA3AF')
      .text(
        'Inclusive of all taxes and processing charges',
        x + leftW + 30,
        cardY + 74,
        {
          width: rightW - 36,
        },
      );
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#9CA3AF')
      .text('Payment Status', x + leftW + 30, cardY + 116);
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor(settledColor)
      .text(`●  ${settled}`, x + leftW + 110, cardY + 115, {
        width: 64,
        align: 'right',
      });

    const isElectricity = String(tx.type || '').toUpperCase() === 'ELECTRICITY';
    const debtDisplay = resolveDebtDisplayFields(tx);
    const isDebtPayment = debtDisplay.isDebtPayment;
    const hasMeterAddress = Boolean(tx.serviceAddress || tx.meterCustomerName);
    const detailsH =
      168 +
      (isElectricity ? 36 : 0) +
      (hasMeterAddress ? 44 : 0) +
      (isDebtPayment ? 56 : 0);

    const detailsY = 300;
    doc
      .roundedRect(x, detailsY, w, detailsH, 16)
      .strokeColor('#E5E7EB')
      .lineWidth(1)
      .stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor(this.brand.navy)
      .text('TRANSACTION DETAILS', x + 18, detailsY + 16);
    doc
      .roundedRect(x + w - 128, detailsY + 12, 110, 18, 9)
      .strokeColor('#E5E7EB')
      .stroke();
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#6B7280')
      .text(
        isDebtPayment ? 'Debt Settlement' : 'Standard Recharge',
        x + w - 128,
        detailsY + 16,
        {
          width: 110,
          align: 'center',
        },
      );

    this.labelValue(
      doc,
      'Transaction Reference',
      '',
      x + 18,
      detailsY + 46,
      220,
    );
    doc.roundedRect(x + 18, detailsY + 60, 168, 18, 6).fill('#F3F4F6');
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor(this.brand.navy)
      .text(this.safeText(tx.reference), x + 24, detailsY + 65, { width: 118 });
    if (status.label === 'SUCCESSFUL') {
      this.pill(
        doc,
        'VERIFIED',
        x + 148,
        detailsY + 61,
        52,
        this.brand.success,
        '#EAF7EF',
      );
    }

    this.labelValue(doc, 'Service Type', tx.type, x + 230, detailsY + 46, 120);
    this.labelValue(
      doc,
      'Telco Provider',
      String(tx.provider || '—').toUpperCase(),
      x + 370,
      detailsY + 46,
      120,
    );

    this.labelValue(
      doc,
      isElectricity ? 'Meter Number' : 'Recipient Number',
      isElectricity ? tx.meterNumber || this.recipient(tx) : this.recipient(tx),
      x + 18,
      detailsY + 100,
      130,
    );
    this.labelValue(
      doc,
      'Payment Channel',
      'Wallet',
      x + 160,
      detailsY + 100,
      140,
    );
    this.labelValue(
      doc,
      'Processing Fee',
      this.money(0),
      x + 310,
      detailsY + 100,
      90,
    );
    this.labelValue(
      doc,
      'Net Amount Settled',
      this.money(tx.amount),
      x + 400,
      detailsY + 100,
      120,
    );

    let rowY = detailsY + 138;

    if (isElectricity && tx.phone) {
      this.labelValue(doc, 'Phone Number', tx.phone, x + 18, rowY, 160);
      rowY += 36;
    }

    if (hasMeterAddress) {
      if (tx.meterCustomerName) {
        this.labelValue(
          doc,
          'Meter Customer',
          tx.meterCustomerName,
          x + 18,
          rowY,
          220,
        );
      }
      if (tx.serviceAddress) {
        this.labelValue(
          doc,
          'Meter Address',
          tx.serviceAddress,
          x + 250,
          rowY,
          250,
        );
      }
      rowY += 40;
    }

    if (isDebtPayment) {
      const before = debtDisplay.debtBefore;
      const remaining = debtDisplay.debtRemaining;

      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#92400E')
        .text(
          'Payment applied to outstanding meter debt. No prepaid token/units issued.',
          x + 18,
          rowY,
          { width: w - 36 },
        );
      rowY += 18;
      this.labelValue(
        doc,
        'Debt Before',
        before !== null ? this.money(before) : '—',
        x + 18,
        rowY,
        160,
      );
      this.labelValue(
        doc,
        'Remaining Debt',
        remaining !== null ? this.money(remaining) : '—',
        x + 200,
        rowY,
        160,
      );
      rowY += 36;
    } else if (tx.token || tx.units) {
      const unitsText = tx.units ? String(tx.units).trim() : '';
      const legacyTokenInUnits =
        Boolean(unitsText) &&
        (/^TOKEN\b/i.test(unitsText) ||
          unitsText.replace(/\D/g, '').length >= 16);
      const tokenValue = tx.token
        ? String(tx.token).trim()
        : legacyTokenInUnits
          ? unitsText.replace(/^TOKEN\s+/i, '').trim()
          : '';
      const unitsValue =
        unitsText && !legacyTokenInUnits && !/^DEBT\|/i.test(unitsText)
          ? unitsText
          : '';

      if (tokenValue) {
        this.labelValue(doc, 'Token', tokenValue, x + 18, rowY, 240);
      }
      if (unitsValue) {
        this.labelValue(
          doc,
          'Units',
          unitsValue,
          tokenValue ? x + 280 : x + 18,
          rowY,
          200,
        );
      }
      if (tokenValue || unitsValue) {
        rowY += 36;
      }
    }

    if (
      tx.failureReason ||
      status.label === 'FAILED' ||
      status.label === 'REFUNDED'
    ) {
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(this.brand.failed)
        .text(
          this.safeText(tx.failureReason || 'Transaction processing failed'),
          x + 18,
          rowY,
          {
            width: w - 36,
          },
        );
      rowY += 20;
    }

    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#9CA3AF')
      .text(
        'Thank you for using CrediNet.',
        x,
        Math.max(rowY + 8, detailsY + detailsH + 12),
        {
          width: w,
          align: 'center',
          lineBreak: false,
        },
      );
  }

  generate(tx: any, user: any) {
    const doc = new PDFDocument({ margin: 30, size: 'A4' });
    this.renderReceipt(doc, tx, user);
    return doc;
  }

  generateMany(transactions: any[], user: any) {
    const doc = new PDFDocument({ margin: 30, size: 'A4' });
    transactions.forEach((tx, idx) => {
      if (idx > 0) {
        doc.addPage();
      }
      this.renderReceipt(doc, tx, user);
    });
    return doc;
  }

  private statementHeader(
    doc: PdfDoc,
    opts: {
      title: string;
      user: any;
      issuedAt: any;
      batchRef?: string;
    },
  ) {
    const pageW = doc.page.width;
    const x = 36;
    const w = pageW - 72;

    doc.rect(0, 0, pageW, doc.page.height).fill('#FFFFFF');

    this.renderWordmark(doc, x, 28, 72);
    doc
      .font('Helvetica-Bold')
      .fontSize(18)
      .fillColor(this.brand.navy)
      .text(opts.title, x, 78);
    if (opts.batchRef) {
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#6B7280')
        .text(`Reference: ${opts.batchRef}`, x, 100);
    }
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#6B7280')
      .text(`Issued on: ${this.formatDate(opts.issuedAt)}`, x + w - 210, 100, {
        width: 210,
        align: 'right',
      });

    doc.roundedRect(x, 118, w, 62, 10).fill('#F8FAFC');
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor('#9CA3AF')
      .text('CUSTOMER DETAILS', x + 16, 128);
    this.labelValue(doc, 'Name', this.fullName(opts.user), x + 16, 146, 160);
    this.labelValue(doc, 'Email', opts.user?.email, x + 190, 146, 180);
    this.labelValue(doc, 'Phone', opts.user?.phone, x + 380, 146, 130);
  }

  private drawStatCards(
    doc: PdfDoc,
    cards: {
      label: string;
      value: string;
      sub?: string;
      color: string;
      bg: string;
    }[],
    y: number,
  ) {
    const x = 36;
    const gap = 10;
    const w = (doc.page.width - 72 - gap * (cards.length - 1)) / cards.length;
    cards.forEach((card, i) => {
      const cx = x + i * (w + gap);
      doc.roundedRect(cx, y, w, 54, 10).fill(card.bg);
      doc
        .font('Helvetica-Bold')
        .fontSize(7)
        .fillColor(card.color)
        .text(card.label.toUpperCase(), cx + 10, y + 8, { width: w - 20 });
      doc
        .fontSize(11)
        .fillColor(this.brand.navy)
        .text(card.value, cx + 10, y + 22, {
          width: w - 20,
        });
      if (card.sub) {
        doc
          .font('Helvetica')
          .fontSize(7)
          .fillColor('#6B7280')
          .text(card.sub, cx + 10, y + 38, { width: w - 20 });
      }
    });
  }

  generateTransactionsList(transactions: any[], user: any) {
    const doc = new PDFDocument({ margin: 0, size: 'A4' });
    const pageW = doc.page.width;
    const x = 36;
    const w = pageW - 72;
    const rowsPerPage = 18;
    const rowH = 22;

    let successAmt = 0;
    let failedAmt = 0;
    let success = 0;
    let failed = 0;
    let pending = 0;
    let totalAmount = 0;
    transactions.forEach((tx) => {
      const amt = Number(tx.amount || 0);
      totalAmount += amt;
      const s = String(tx.status || '').toUpperCase();
      if (s.includes('SUCCESS')) {
        success += 1;
        successAmt += amt;
      } else if (
        s.includes('FAIL') ||
        s.includes('REFUND') ||
        s.includes('CANCEL')
      ) {
        failed += 1;
        failedAmt += amt;
      } else {
        pending += 1;
      }
    });

    const pages = Math.max(1, Math.ceil(transactions.length / rowsPerPage));

    const drawTableHead = (y: number) => {
      doc.rect(x, y, w, 22).fill('#111827');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7);
      doc.text('#', x + 6, y + 8, { width: 18 });
      doc.text('DATE', x + 28, y + 8, { width: 78 });
      doc.text('REFERENCE', x + 108, y + 8, { width: 108 });
      doc.text('TYPE', x + 218, y + 8, { width: 62 });
      doc.text('PROVIDER', x + 282, y + 8, { width: 70 });
      doc.text('STATUS', x + 354, y + 8, { width: 58 });
      doc.text('AMOUNT', x + w - 78, y + 8, { width: 70, align: 'right' });
    };

    for (let page = 0; page < pages; page += 1) {
      if (page > 0) {
        doc.addPage();
      }
      this.statementHeader(doc, {
        title: 'Transactions Statement',
        user,
        issuedAt: new Date(),
      });

      this.drawStatCards(
        doc,
        [
          {
            label: 'Total Requested',
            value: this.money(totalAmount),
            sub: `${transactions.length} operations`,
            color: this.brand.navy,
            bg: '#F3F4F6',
          },
          {
            label: 'Success',
            value: this.money(successAmt),
            sub: `${success} completed`,
            color: this.brand.success,
            bg: '#EAF7EF',
          },
          {
            label: 'Failed / Halted',
            value: this.money(failedAmt),
            sub: `${failed} blocked`,
            color: this.brand.failed,
            bg: '#FDECEC',
          },
          {
            label: 'Pending',
            value: String(pending),
            sub: 'Awaiting settlement',
            color: this.brand.pending,
            bg: '#FFF4DD',
          },
        ],
        182,
      );

      const start = page * rowsPerPage;
      const slice = transactions.slice(start, start + rowsPerPage);
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(this.brand.navy)
        .text(
          `TRANSACTION ITEMIZATION  (Showing Records ${start + 1} – ${start + slice.length} of ${transactions.length})`,
          x,
          250,
        );
      drawTableHead(266);

      let y = 288;
      slice.forEach((tx, i) => {
        const status = this.statusMeta(tx.status, tx.paymentStatus);
        if (i % 2 === 0) {
          doc.rect(x, y - 4, w, rowH).fill('#F9FAFB');
        }
        doc.fillColor(this.brand.navy).font('Helvetica').fontSize(7.5);
        const idx = String(start + i + 1).padStart(2, '0');
        doc.text(idx, x + 6, y, { width: 18 });
        doc.text(this.formatDate(tx.createdAt), x + 28, y, { width: 78 });
        doc.text(this.safeText(tx.reference), x + 108, y, { width: 108 });
        doc.text(this.safeText(tx.type), x + 218, y, { width: 62 });
        doc.text(this.safeText(tx.provider), x + 282, y, { width: 70 });
        this.pill(
          doc,
          status.label,
          x + 354,
          y - 2,
          58,
          status.color,
          status.bg,
        );
        doc
          .font('Helvetica-Bold')
          .fillColor(this.brand.navy)
          .text(this.money(tx.amount), x + w - 78, y, {
            width: 70,
            align: 'right',
          });
        y += rowH;
      });

      this.drawPageFooter(doc, y, page + 1, pages, page === 0);
    }

    return doc;
  }

  private drawPageFooter(
    doc: PdfDoc,
    y: number,
    page: number,
    pages: number,
    showThanks: boolean,
  ) {
    const x = 36;
    const w = doc.page.width - 72;
    const footerY = y + 16;
    doc.font('Helvetica').fontSize(8).fillColor('#9CA3AF');
    if (showThanks) {
      doc.text('Thank you for using CrediNet.', x, footerY, {
        width: w - 90,
        lineBreak: false,
      });
    }
    doc.text(`Page ${page} of ${pages}`, x + w - 80, footerY, {
      width: 80,
      align: 'right',
      lineBreak: false,
    });
  }

  /**
   * Single PDF for a bulk airtime batch: summary + one row per recipient.
   */
  generateBulkAirtimeReceipt(transactions: any[], user: any) {
    const doc = new PDFDocument({ margin: 0, size: 'A4' });
    const sorted = [...transactions].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    const pageW = doc.page.width;
    const x = 36;
    const w = pageW - 72;
    const rowsPerPage = 10;
    const rowH = 28;
    const batchRef =
      sorted[0]?.batchReference || sorted[0]?.reference || 'bulk';
    const provider = String(sorted[0]?.provider || '—').toUpperCase();
    const createdAt = sorted[0]?.createdAt;
    const amountEach = Number(sorted[0]?.amount || 0);

    let success = 0;
    let failed = 0;
    let refunded = 0;
    let successAmt = 0;
    let failedAmt = 0;
    let refundAmt = 0;
    let totalAmount = 0;
    let insufficient = false;

    sorted.forEach((tx) => {
      const status = String(tx.status || '').toUpperCase();
      const amt = Number(tx.amount || 0);
      totalAmount += amt;
      if (this.isInsufficient(tx.failureReason)) {
        insufficient = true;
      }
      if (status === 'SUCCESS') {
        success += 1;
        successAmt += amt;
      } else if (status === 'REFUNDED' || status === 'REFUND_PENDING') {
        refunded += 1;
        refundAmt += amt;
        failed += 1;
        failedAmt += amt;
      } else if (
        status === 'FAILED' ||
        status === 'CANCELLED' ||
        status === 'EXPIRED'
      ) {
        failed += 1;
        failedAmt += amt;
      }
    });

    const allFailed = success === 0 && failed > 0;
    const pages = Math.max(1, Math.ceil(sorted.length / rowsPerPage));

    const drawTableHead = (y: number) => {
      doc.rect(x, y, w, 22).fill('#111827');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(6.5);
      doc.text('#', x + 6, y + 8, { width: 16 });
      doc.text('RECIPIENT\nPHONE', x + 24, y + 4, { width: 78 });
      doc.text('CARRIER', x + 108, y + 8, { width: 58 });
      doc.text('AMOUNT', x + 168, y + 8, { width: 58 });
      doc.text('EXECUTION\nSTATUS', x + 230, y + 4, { width: 62 });
      doc.text('FAILURE REASON', x + 300, y + 8, { width: 140 });
      doc.text('NET DEBIT', x + w - 62, y + 8, { width: 56, align: 'right' });
    };

    for (let page = 0; page < pages; page += 1) {
      if (page > 0) {
        doc.addPage();
      }
      this.statementHeader(doc, {
        title: 'Bulk Airtime Receipt',
        user,
        issuedAt: createdAt || new Date(),
        batchRef,
      });

      this.drawStatCards(
        doc,
        [
          {
            label: 'Total Requested',
            value: this.money(totalAmount),
            sub: `${sorted.length} Operations @ ${this.moneyParts(amountEach)}`,
            color: this.brand.navy,
            bg: '#F3F4F6',
          },
          {
            label: 'Success',
            value: String(success),
            sub: `${this.money(successAmt)}  ·  ${((success / Math.max(sorted.length, 1)) * 100).toFixed(1)}% completion`,
            color: this.brand.success,
            bg: '#EAF7EF',
          },
          {
            label: 'Failed / Halted',
            value: String(failed),
            sub: `${this.money(failedAmt)}  ·  Blocked before telco route`,
            color: this.brand.failed,
            bg: '#FDECEC',
          },
          {
            label: 'Refunded / Retained',
            value: String(refunded),
            sub: `${this.money(refundAmt)}  ·  ${insufficient ? 'No debit executed' : 'Wallet reversed'}`,
            color: this.brand.purple,
            bg: '#F3EAFE',
          },
        ],
        182,
      );

      let tableY = 250;
      if (page === 0 && (insufficient || allFailed)) {
        doc.roundedRect(x, 246, w, 42, 8).fill('#FEF3C7');
        doc
          .font('Helvetica-Bold')
          .fontSize(8)
          .fillColor('#92400E')
          .text('Switch Exception Notice:', x + 12, 254);
        const notice = insufficient
          ? `Batch execution was intercepted by the pre-routing balance validator. Available balance was insufficient for total batch requirement (${this.money(totalAmount)}). In accordance with transactional atomicity rules, zero client funds were deducted and no airtime recharge was pulsed.`
          : 'Batch execution did not complete successfully. Review the itemized failure reasons below.';
        doc
          .font('Helvetica')
          .fontSize(7.5)
          .fillColor('#78350F')
          .text(notice, x + 12, 266, { width: w - 24 });
        tableY = 300;
      }

      const start = page * rowsPerPage;
      const slice = sorted.slice(start, start + rowsPerPage);
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(this.brand.navy)
        .text(
          `TRANSACTION ITEMIZATION  (Showing Records ${start + 1} – ${start + slice.length} of ${sorted.length})`,
          x,
          tableY,
        );
      drawTableHead(tableY + 16);

      let y = tableY + 42;
      let pageRequested = 0;
      let pageFailed = 0;
      slice.forEach((tx, i) => {
        const status = this.statusMeta(tx.status, tx.paymentStatus);
        const amt = Number(tx.amount || 0);
        pageRequested += amt;
        const failedRow = status.label !== 'SUCCESSFUL';
        if (failedRow) {
          pageFailed += 1;
        }
        if (i % 2 === 0) {
          doc.rect(x, y - 6, w, rowH).fill('#F9FAFB');
        }
        const idx = String(start + i + 1).padStart(2, '0');
        doc.fillColor(this.brand.navy).font('Helvetica').fontSize(8);
        doc.text(idx, x + 6, y, { width: 16 });
        doc
          .font('Helvetica-Bold')
          .text(this.safeText(tx.phone || '—'), x + 24, y, {
            width: 78,
          });
        doc.font('Helvetica').text(provider, x + 108, y, { width: 58 });
        doc.text(this.money(amt), x + 168, y, { width: 58 });
        this.pill(
          doc,
          failedRow ? 'FAILED' : 'SUCCESS',
          x + 230,
          y - 2,
          54,
          failedRow ? this.brand.failed : this.brand.success,
          failedRow ? '#FDECEC' : '#EAF7EF',
        );
        doc
          .font('Helvetica')
          .fontSize(7)
          .fillColor(failedRow ? this.brand.failed : this.brand.navy)
          .text(
            failedRow ? this.safeText(tx.failureReason || '—') : '—',
            x + 300,
            y,
            { width: 140 },
          );
        doc
          .font('Helvetica-Bold')
          .fontSize(8)
          .fillColor(this.brand.navy)
          .text(this.money(failedRow ? 0 : amt), x + w - 62, y, {
            width: 56,
            align: 'right',
          });
        y += rowH;
      });

      doc.rect(x, y, w, 22).fill('#F3F4F6');
      doc
        .font('Helvetica-Bold')
        .fontSize(7.5)
        .fillColor(this.brand.navy)
        .text(
          `PAGE ${page + 1} SUBTOTAL (${slice.length} ENTRIES):`,
          x + 8,
          y + 7,
        )
        .text(this.money(pageRequested), x + 168, y + 7, { width: 70 })
        .fillColor(this.brand.failed)
        .text(`${pageFailed} Failed`, x + 230, y + 7, { width: 80 })
        .fillColor(this.brand.navy)
        .text(this.money(0), x + w - 62, y + 7, { width: 56, align: 'right' });

      this.drawPageFooter(doc, y + 22, page + 1, pages, page === 0);
    }

    return doc;
  }
}
