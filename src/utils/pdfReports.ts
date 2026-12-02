import { jsPDF } from 'jspdf';
import {
  CREDIBAN_COMPANY,
  type ExpenseRecord,
  type SedeRecord,
} from '../types/crediban';
import {
  aggregateByMonth,
  aggregateBySede,
  aggregateIgvProgress,
} from './analytics';
import { formatCurrencySoles, round2 } from './accounting';

export const CREDIBAN_LOGO_WING_PATH =
  'M143 55 C141 78 130 95 111 107 C96 117 81 122 72 134 C62 147 63 166 70 181 C76 195 87 208 97 216 C107 201 118 189 131 177 C144 166 157 156 164 141 C173 123 173 104 168 89 C164 74 156 62 143 55 Z';

export const CREDIBAN_LOGO_BARS: Array<[number, number, number, number, number]> = [
  [90, 8, 24, 13, 6.5],
  [71, 31, 61, 13, 6.5],
  [50, 55, 74, 13, 6.5],
  [31, 79, 75, 13, 6.5],
  [24, 103, 63, 13, 6.5],
  [37, 128, 24, 13, 6.5],
];

/**
 * Draws the exact CREDIBAN vector mark (6 rounded bars + curved wing) onto any Canvas 2D context.
 */
export function drawCredibanEmblemOnCanvas(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  targetSize: number,
  color = '#1B4332'
): void {
  const scale = targetSize / 240;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = color;

  for (const [rx, ry, rw, rh, rad] of CREDIBAN_LOGO_BARS) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(rx, ry, rw, rh, rad);
    } else {
      ctx.rect(rx, ry, rw, rh);
    }
    ctx.fill();
  }

  if (typeof Path2D !== 'undefined') {
    const wing = new Path2D(CREDIBAN_LOGO_WING_PATH);
    ctx.fill(wing);
  }
  ctx.restore();
}

export function getCredibanEmblemPngDataUrl(color = '#59B447', px = 180): string {
  if (typeof document === 'undefined') return '';
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.clearRect(0, 0, px, px);
  // Center 180x240 viewBox nicely inside square px canvas
  const offsetX = Math.round(px * 0.125);
  drawCredibanEmblemOnCanvas(ctx, offsetX, 0, px, color);
  return canvas.toDataURL('image/png');
}

/**
 * Exports an 80mm thermal PDF containing the crisp rendered receipt image
 * at full printable width without squishing.
 */
export function downloadVoucherPdf(
  voucherImageDataUrl: string,
  filenameBase: string,
  aspectRatio = 1.45
): void {
  if (!voucherImageDataUrl) return;
  const widthMm = 80;
  const marginMm = 1.5;
  const printableW = widthMm - marginMm * 2;
  const printableH = Math.max(95, Math.round(printableW * aspectRatio));
  const heightMm = printableH + marginMm * 2;
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [widthMm, heightMm],
  });

  doc.addImage(
    voucherImageDataUrl,
    voucherImageDataUrl.startsWith('data:image/png') ? 'PNG' : 'JPEG',
    marginMm,
    marginMm,
    printableW,
    printableH
  );
  doc.save(`${filenameBase.replace(/[^\w.-]+/g, '_')}.pdf`);
}

export interface ThermalVoucherPrintData {
  headerTitle: string;
  ruc: string;
  fechaTexto: string;
  direccion: string;
  ubicacion: string;
  telefono: string;
  codigoSbs: string;
  serieNumero: string;
  mes: string;
  beneficiario: string;
  legalText: string;
  concepto: string;
  showSignature: boolean;
  dni: string;
  totalLabel: string;
  monto: number;
  gestorCaja: string;
  mensajePie: string;
  correoContacto: string;
}

/**
 * Escapes text safely for HTML injection in the isolated print iframe.
 */
function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildThermalVoucherPrintDocument(
  data: ThermalVoucherPrintData,
  title: string
): string {
  const safeTitle = escapeHtml(title);
  const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 240" class="logo-svg" aria-hidden="true">
    <g fill="#000000">
      <rect x="90" y="8" width="24" height="13" rx="6.5" />
      <rect x="71" y="31" width="61" height="13" rx="6.5" />
      <rect x="50" y="55" width="74" height="13" rx="6.5" />
      <rect x="31" y="79" width="75" height="13" rx="6.5" />
      <rect x="24" y="103" width="63" height="13" rx="6.5" />
      <rect x="37" y="128" width="24" height="13" rx="6.5" />
      <path d="M143 55 C141 78 130 95 111 107 C96 117 81 122 72 134 C62 147 63 166 70 181 C76 195 87 208 97 216 C107 201 118 189 131 177 C144 166 157 156 164 141 C173 123 173 104 168 89 C164 74 156 62 143 55 Z" />
    </g>
  </svg>`;

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <title>${safeTitle}</title>
    <style>
      @page {
        size: 80mm auto;
        margin: 0;
      }
      * {
        box-sizing: border-box;
        color: #000000 !important;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      html, body {
        margin: 0 auto;
        padding: 0;
        background: #ffffff;
        width: 72mm;
        max-width: 100%;
        font-family: Arial, Helvetica, sans-serif;
      }
      .ticket {
        width: 72mm;
        max-width: 100%;
        margin: 0 auto;
        padding: 2mm 1mm 5mm;
        background: #ffffff;
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 1.5mm;
        padding-bottom: 2mm;
        border-bottom: 4px double #000000;
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 1.5mm;
      }
      .logo-svg {
        width: 8.5mm;
        height: 11mm;
        flex-shrink: 0;
      }
      .brand-name {
        font-family: Georgia, 'Times New Roman', serif;
        font-size: 18pt;
        font-weight: 800;
        letter-spacing: 0.3px;
        line-height: 1;
      }
      .doc-title {
        font-size: 11pt;
        font-weight: 800;
        text-align: right;
        line-height: 1.15;
      }
      .meta {
        padding: 2.2mm 0 1.8mm;
        text-align: center;
      }
      .row-between {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 2mm;
      }
      .ruc-date {
        font-size: 11pt;
        font-weight: 800;
        font-family: 'Courier New', Courier, monospace;
        margin-bottom: 1.4mm;
      }
      .addr-line {
        font-size: 9.5pt;
        font-weight: 700;
        text-transform: uppercase;
        line-height: 1.25;
        margin-bottom: 1.2mm;
      }
      .addr-left { text-align: left; flex: 1; }
      .addr-right { text-align: right; flex: 1; }
      .telf {
        font-size: 9.8pt;
        font-weight: 800;
        margin: 0.9mm 0;
      }
      .sbs {
        font-size: 8.8pt;
        font-weight: 700;
        line-height: 1.25;
        margin-top: 0.6mm;
      }
      .serie-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 2.2mm 0;
        border-bottom: 1.8px dashed #000000;
        font-size: 12.2pt;
        font-weight: 800;
      }
      .beneficiario {
        padding: 2.8mm 0;
        text-align: center;
        border-bottom: 4px double #000000;
        font-size: 13.5pt;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.2px;
        line-height: 1.2;
      }
      .body-box {
        padding: 3.5mm 0 2.5mm;
      }
      .legal {
        font-size: 9.8pt;
        font-weight: 700;
        line-height: 1.35;
        margin: 0 0 3mm;
        text-align: left;
      }
      .concepto {
        font-size: 12.2pt;
        font-weight: 800;
        text-align: center;
        text-transform: uppercase;
        line-height: 1.3;
        margin: 2mm 0 3mm;
      }
      .signature-block {
        margin-top: 24mm;
        margin-bottom: 3.5mm;
      }
      .sig-row {
        display: flex;
        align-items: flex-end;
        gap: 2mm;
        margin-bottom: 6mm;
        font-size: 11.2pt;
        font-weight: 800;
      }
      .sig-row:last-child {
        margin-bottom: 0;
      }
      .sig-line {
        flex: 1;
        border-bottom: 1.8px solid #000000;
        min-height: 3.5mm;
      }
      .dni-val {
        font-family: 'Courier New', Courier, monospace;
        font-size: 12pt;
        font-weight: 800;
        padding: 0 1mm;
      }
      .total-bar {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 2mm;
        padding: 3mm 0;
        border-top: 1.8px dashed #000000;
        border-bottom: 4px double #000000;
      }
      .total-label {
        font-size: 10pt;
        font-weight: 800;
        white-space: nowrap;
      }
      .total-amount {
        font-family: 'Courier New', Courier, monospace;
        font-size: 14.5pt;
        font-weight: 900;
        white-space: nowrap;
      }
      .footer {
        padding-top: 2.8mm;
        text-align: center;
      }
      .gestor {
        font-size: 10pt;
        font-weight: 800;
        margin: 0 0 2.2mm;
        text-transform: uppercase;
      }
      .footer-bottom {
        border-top: 1.8px dashed #000000;
        padding-top: 2.2mm;
      }
      .pie-msg {
        font-size: 10pt;
        font-weight: 800;
        font-style: italic;
        margin: 0 0 1.4mm;
      }
      .contact-note {
        font-size: 9pt;
        font-weight: 700;
        margin: 0 0 0.8mm;
      }
      .contact-email {
        font-size: 9.5pt;
        font-weight: 800;
        margin: 0;
        text-decoration: underline;
      }
    </style>
  </head>
  <body>
    <div class="ticket">
      <div class="header">
        <div class="brand">
          ${logoSvg}
          <span class="brand-name">CREDIBAN</span>
        </div>
        <div class="doc-title">${escapeHtml(data.headerTitle)}</div>
      </div>

      <div class="meta">
        <div class="row-between ruc-date">
          <span>${escapeHtml(data.ruc)}</span>
          <span>${escapeHtml(data.fechaTexto)}</span>
        </div>
        <div class="row-between addr-line">
          <span class="addr-left">${escapeHtml(data.direccion.toUpperCase())}</span>
          <span class="addr-right">${escapeHtml(data.ubicacion.toUpperCase())}</span>
        </div>
        ${data.telefono ? `<div class="telf">TELF: ${escapeHtml(data.telefono)}</div>` : ''}
        <div class="sbs">${escapeHtml(data.codigoSbs.toUpperCase())}</div>
      </div>

      <div class="serie-bar">
        <span>RECIBO ${escapeHtml(data.serieNumero)}</span>
        <span>${escapeHtml(data.mes.toUpperCase())}</span>
      </div>

      <div class="beneficiario">${escapeHtml(data.beneficiario.toUpperCase())}</div>

      <div class="body-box">
        ${data.legalText ? `<p class="legal">${escapeHtml(data.legalText)}</p>` : ''}
        ${data.concepto ? `<p class="concepto">${escapeHtml(data.concepto.toUpperCase())}</p>` : ''}
        ${
          data.showSignature
            ? `<div class="signature-block">
                <div class="sig-row">
                  <span>FIRMA :</span>
                  <div class="sig-line"></div>
                </div>
                <div class="sig-row">
                  <span>DNI:</span>
                  <span class="dni-val">${escapeHtml(data.dni || '____________')}</span>
                  <div class="sig-line"></div>
                </div>
              </div>`
            : `<div style="height: 10mm;"></div>`
        }
      </div>

      <div class="total-bar">
        <span class="total-label">${escapeHtml(data.totalLabel)}</span>
        <span class="total-amount">S/ ${data.monto.toFixed(2)}</span>
      </div>

      <div class="footer">
        <p class="gestor">GESTOR DE CAJA: ${escapeHtml(data.gestorCaja.toUpperCase())}</p>
        <div class="footer-bottom">
          <p class="pie-msg">${escapeHtml(data.mensajePie.toUpperCase())}</p>
          <p class="contact-note">SI TIENE ALGUNA DUDA PONGASE EN CONTACTO CON :</p>
          <p class="contact-email">${escapeHtml(data.correoContacto.toUpperCase())}</p>
        </div>
      </div>
    </div>
  </body>
</html>`;
}

/**
 * Generates a pure-vector 80mm thermal PDF calibrated to the exact 72mm thermal printhead
 * so Adobe/Chrome PDF printing stays sharp and full-sized with zero halftone dithering.
 */
export function downloadThermalVoucherVectorPdf(
  data: ThermalVoucherPrintData,
  filenameBase: string
): void {
  const pageWidthMm = 80;
  const marginX = 4; // 72mm exact thermal printable width
  const printableW = pageWidthMm - marginX * 2;
  const centerX = pageWidthMm / 2;
  const rightX = pageWidthMm - marginX;

  const measureDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [pageWidthMm, 200] });

  measureDoc.setFont('helvetica', 'bold');
  measureDoc.setFontSize(9);
  const dirLines = measureDoc.splitTextToSize(data.direccion.toUpperCase(), printableW * 0.52) as string[];
  const ubiLines = measureDoc.splitTextToSize(data.ubicacion.toUpperCase(), printableW * 0.45) as string[];
  const addrRows = Math.max(1, dirLines.length, ubiLines.length);

  measureDoc.setFontSize(8.2);
  const sbsLines = measureDoc.splitTextToSize(data.codigoSbs.toUpperCase(), printableW) as string[];

  measureDoc.setFontSize(12);
  const benefLines = measureDoc.splitTextToSize(data.beneficiario.toUpperCase(), printableW) as string[];

  measureDoc.setFontSize(9.2);
  const legalLines = data.legalText
    ? (measureDoc.splitTextToSize(data.legalText, printableW) as string[])
    : [];

  measureDoc.setFontSize(11);
  const conceptoLines = data.concepto
    ? (measureDoc.splitTextToSize(data.concepto.toUpperCase(), printableW) as string[])
    : [];

  measureDoc.setFontSize(9.5);
  const gestorLines = measureDoc.splitTextToSize(
    `GESTOR DE CAJA: ${data.gestorCaja.toUpperCase()}`,
    printableW
  ) as string[];

  let totalH = 16; // top + header + double line
  totalH += 6; // RUC + fecha
  totalH += addrRows * 4 + 2;
  if (data.telefono) totalH += 4.5;
  totalH += sbsLines.length * 3.8 + 4;
  totalH += 8; // serie + mes + dashed
  totalH += benefLines.length * 5.2 + 5; // beneficiario + double line
  totalH += legalLines.length * 4.2 + (legalLines.length ? 3 : 0);
  totalH += conceptoLines.length * 5 + (conceptoLines.length ? 4 : 0);
  totalH += data.showSignature ? 38 : 12; // 24mm signature clearance + FIRMA & DNI rows
  totalH += 12; // total bar
  totalH += gestorLines.length * 4.4 + 18; // gestor + footer

  const pageHeightMm = Math.max(115, Math.ceil(totalH + 6));
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [pageWidthMm, pageHeightMm],
  });

  doc.setTextColor(0, 0, 0);
  doc.setDrawColor(0, 0, 0);

  const drawDoubleRule = (yy: number) => {
    doc.setLineDashPattern([], 0);
    doc.setLineWidth(0.35);
    doc.line(marginX, yy, rightX, yy);
    doc.line(marginX, yy + 0.9, rightX, yy + 0.9);
  };

  const drawDashedRule = (yy: number) => {
    doc.setLineWidth(0.3);
    doc.setLineDashPattern([1.6, 1.2], 0);
    doc.line(marginX, yy, rightX, yy);
    doc.setLineDashPattern([], 0);
  };

  let y = 5;

  // Emblem + brand + doc title
  const logoPng = getCredibanEmblemPngDataUrl('#000000', 220);
  if (logoPng) {
    doc.addImage(logoPng, 'PNG', marginX - 0.5, y - 0.5, 9, 9);
  }
  doc.setFont('times', 'bold');
  doc.setFontSize(16.5);
  doc.text('CREDIBAN', marginX + 9.2, y + 6.3);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.8);
  const titleLines = doc.splitTextToSize(data.headerTitle.toUpperCase(), 29) as string[];
  const titleStartY = titleLines.length > 1 ? y + 3.4 : y + 6;
  titleLines.forEach((line, idx) => {
    doc.text(line, rightX, titleStartY + idx * 3.8, { align: 'right' });
  });

  y += 10.5;
  drawDoubleRule(y);
  y += 5.5;

  // RUC + Date
  doc.setFont('courier', 'bold');
  doc.setFontSize(10.5);
  doc.text(data.ruc, marginX, y);
  doc.text(data.fechaTexto, rightX, y, { align: 'right' });
  y += 4.5;

  // Address + Location
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  for (let i = 0; i < addrRows; i++) {
    if (dirLines[i]) doc.text(dirLines[i], marginX, y);
    if (ubiLines[i]) doc.text(ubiLines[i], rightX, y, { align: 'right' });
    y += 3.9;
  }

  if (data.telefono) {
    y += 0.6;
    doc.setFontSize(9.2);
    doc.text(`TELF: ${data.telefono}`, centerX, y, { align: 'center' });
    y += 4.1;
  }

  doc.setFontSize(8.2);
  for (const line of sbsLines) {
    doc.text(line, centerX, y, { align: 'center' });
    y += 3.6;
  }

  y += 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text(`RECIBO ${data.serieNumero}`, marginX, y);
  doc.text(data.mes.toUpperCase(), rightX, y, { align: 'right' });
  y += 2.6;
  drawDashedRule(y);
  y += 5.8;

  // Beneficiario
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  for (const line of benefLines) {
    doc.text(line, centerX, y, { align: 'center' });
    y += 5;
  }
  y += 0.6;
  drawDoubleRule(y);
  y += 5.8;

  // Legal + Concepto
  if (legalLines.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.2);
    for (const line of legalLines) {
      doc.text(line, marginX, y);
      y += 4.1;
    }
    y += 2.4;
  }

  if (conceptoLines.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    for (const line of conceptoLines) {
      doc.text(line, centerX, y, { align: 'center' });
      y += 4.8;
    }
    y += 2;
  }

  // Signature block with 24mm real pen/thumbprint space
  if (data.showSignature) {
    y += 23;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text('FIRMA :', marginX, y);
    doc.setLineWidth(0.35);
    doc.line(marginX + 16, y + 0.5, rightX, y + 0.5);

    y += 9;
    doc.text('DNI:', marginX, y);
    doc.setFont('courier', 'bold');
    doc.setFontSize(11);
    const dniText = data.dni || '____________';
    doc.text(dniText, marginX + 10.5, y);
    const dniWidth = doc.getTextWidth(dniText);
    doc.line(marginX + 12 + dniWidth, y + 0.5, rightX, y + 0.5);
    y += 4.5;
  } else {
    y += 9;
  }

  // Total bar
  drawDashedRule(y);
  y += 6.2;
  doc.setFont('courier', 'bold');
  doc.setFontSize(14);
  const amountText = `S/ ${data.monto.toFixed(2)}`;
  const amountW = doc.getTextWidth(amountText);
  doc.text(amountText, rightX, y, { align: 'right' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(data.totalLabel, rightX - amountW - 2.5, y, { align: 'right' });

  y += 3;
  drawDoubleRule(y);
  y += 5.5;

  // Footer
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.4);
  for (const line of gestorLines) {
    doc.text(line, centerX, y, { align: 'center' });
    y += 4.2;
  }

  y += 0.5;
  drawDashedRule(y);
  y += 4.8;

  doc.setFont('helvetica', 'bolditalic');
  doc.setFontSize(9.5);
  doc.text(data.mensajePie.toUpperCase(), centerX, y, { align: 'center' });
  y += 4.2;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.6);
  const contactLines = doc.splitTextToSize(
    'SI TIENE ALGUNA DUDA PONGASE EN CONTACTO CON :',
    printableW
  ) as string[];
  for (const line of contactLines) {
    doc.text(line, centerX, y, { align: 'center' });
    y += 3.5;
  }

  doc.setFontSize(8.8);
  doc.text(data.correoContacto.toUpperCase(), centerX, y, { align: 'center' });

  doc.save(`${filenameBase.replace(/[^\w.-]+/g, '_')}.pdf`);
}

/**
 * Prints a crisp vector HTML thermal receipt via a dedicated offscreen 80mm iframe
 * (no window.open / popup blocked), falling back to pure-vector 80mm thermal PDF download.
 */
export function printThermalVoucherHtml(
  data: ThermalVoucherPrintData,
  fallbackImageDataUrl: string,
  title: string,
  filenameBase: string,
  aspectRatio = 1.45
): { mode: 'iframe-print' | 'pdf-fallback'; message: string } {
  if (typeof document === 'undefined') {
    return { mode: 'pdf-fallback', message: 'No hay entorno de impresión disponible.' };
  }

  try {
    const existing = document.getElementById('crediban-print-iframe');
    if (existing) existing.remove();

    const iframe = document.createElement('iframe');
    iframe.id = 'crediban-print-iframe';
    iframe.title = title;
    iframe.style.position = 'fixed';
    iframe.style.left = '-10000px';
    iframe.style.top = '0';
    iframe.style.width = '80mm';
    iframe.style.height = '220mm';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    iframe.style.border = '0';

    const html = buildThermalVoucherPrintDocument(data, title);

    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      if (fallbackImageDataUrl) {
        downloadThermalVoucherVectorPdf(data, filenameBase);
      } else {
        downloadVoucherPdf(fallbackImageDataUrl, filenameBase, aspectRatio);
      }
      return {
        mode: 'pdf-fallback',
        message: 'Se descargó el PDF térmico vectorial 80mm listo para imprimir.',
      };
    }

    doc.open();
    doc.write(html);
    doc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        downloadThermalVoucherVectorPdf(data, filenameBase);
      }
      setTimeout(() => {
        iframe.remove();
      }, 4500);
    }, 200);

    return {
      mode: 'iframe-print',
      message:
        'Impresión térmica HD enviada (formato vectorial 72/80mm a escala real). En el diálogo de impresión elige Escala 100% / Sin márgenes.',
    };
  } catch {
    downloadThermalVoucherVectorPdf(data, filenameBase);
    return {
      mode: 'pdf-fallback',
      message: 'Se generó y descargó el PDF térmico vectorial 80mm listo para impresión.',
    };
  }
}

export function printThermalVoucher(
  voucherImageDataUrl: string,
  title: string,
  filenameBase: string,
  aspectRatio = 1.45
): { mode: 'iframe-print' | 'pdf-fallback'; message: string } {
  if (
    !voucherImageDataUrl ||
    !voucherImageDataUrl.startsWith('data:image/') ||
    typeof document === 'undefined'
  ) {
    return { mode: 'pdf-fallback', message: 'No hay vista previa válida para imprimir.' };
  }

  try {
    const existing = document.getElementById('crediban-print-iframe');
    if (existing) existing.remove();

    const iframe = document.createElement('iframe');
    iframe.id = 'crediban-print-iframe';
    iframe.title = title;
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.opacity = '0.01';
    iframe.style.pointerEvents = 'none';
    iframe.style.border = '0';

    const safeTitle = escapeHtml(title);
    const safeSrc = escapeHtml(voucherImageDataUrl);
    const html = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <title>${safeTitle}</title>
    <style>
      @page { size: 80mm auto; margin: 1.5mm; }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; background: #fff; text-align: center; width: 77mm; }
      img { width: 100%; max-width: 77mm; height: auto; display: block; margin: 0 auto; }
    </style>
  </head>
  <body>
    <img src="${safeSrc}" alt="${safeTitle}" />
  </body>
</html>`;

    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      downloadVoucherPdf(voucherImageDataUrl, filenameBase, aspectRatio);
      return {
        mode: 'pdf-fallback',
        message: 'Se descargó el PDF térmico del recibo listo para imprimir.',
      };
    }

    doc.open();
    doc.write(html);
    doc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        downloadVoucherPdf(voucherImageDataUrl, filenameBase, aspectRatio);
      }
      setTimeout(() => {
        iframe.remove();
      }, 4500);
    }, 180);

    return {
      mode: 'iframe-print',
      message:
        'Diálogo de impresión enviado. Si tu navegador está en modo embebido, también puedes usar "Descargar PDF".',
    };
  } catch {
    downloadVoucherPdf(voucherImageDataUrl, filenameBase, aspectRatio);
    return {
      mode: 'pdf-fallback',
      message: 'Se generó y descargó el archivo PDF del recibo para impresión.',
    };
  }
}

export interface CustomPdfOptions {
  title: string;
  subtitle: string;
  orientation: 'portrait' | 'landscape';
  includeKpis: boolean;
  includeSedeChart: boolean;
  includeMonthlyIgvChart: boolean;
  includeTable: boolean;
  columns: {
    fecha: boolean;
    sede: boolean;
    numero: boolean;
    proveedor: boolean;
    clasificacion: boolean;
    subtotal: boolean;
    igv: boolean;
    total: boolean;
  };
}

export interface ReportFilterContext {
  anio: string;
  mes: string;
  rangoFechas?: string;
  sede: string;
  impacto: string;
  naturaleza?: string;
  categoria?: string;
  subtipo?: string;
  busqueda?: string;
  generadoPor: string;
  fiscalComparison?: {
    totalVentas: number;
    igvVentas: number;
    igvCompras: number;
    igvNeto: number;
  };
}

export function downloadCustomFilteredPdf(
  options: CustomPdfOptions,
  filteredExpenses: ExpenseRecord[],
  sedes: SedeRecord[],
  filters: ReportFilterContext
): void {
  const doc = new jsPDF({
    orientation: options.orientation,
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 12;
  const contentWidth = pageWidth - margin * 2;
  let y = 12;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - 14) {
      doc.addPage();
      y = 14;
    }
  };

  // Header band
  doc.setFillColor(27, 67, 50); // #1B4332
  doc.roundedRect(margin, y, contentWidth, 24, 2.5, 2.5, 'F');

  const logoPng = getCredibanEmblemPngDataUrl('#59B447', 160);
  if (logoPng) {
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(margin + 3, y + 3, 18, 18, 2, 2, 'F');
    doc.addImage(logoPng, 'PNG', margin + 4, y + 4, 16, 16);
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(options.title || 'REPORTE FINANCIERO DE GASTOS - CREDIBAN PERÚ', margin + 25, y + 9);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(209, 250, 229);
  doc.text(
    `${CREDIBAN_COMPANY.nombre} · RUC ${CREDIBAN_COMPANY.ruc} | ${
      options.subtitle || 'Control Operativo y Crédito Fiscal'
    }`,
    margin + 25,
    y + 15
  );
  doc.text(
    `Filtros: Año ${filters.anio} · Mes ${filters.mes}${
      filters.rangoFechas ? ` · ${filters.rangoFechas}` : ''
    } · Sede ${filters.sede} · Impacto ${filters.impacto}${
      filters.naturaleza && filters.naturaleza !== 'TODAS' ? ` · ${filters.naturaleza}` : ''
    }${filters.categoria && filters.categoria !== 'TODAS' ? ` · ${filters.categoria}` : ''}${
      filters.subtipo && filters.subtipo !== 'TODOS' ? ` · ${filters.subtipo}` : ''
    }${filters.busqueda ? ` · Búsqueda "${filters.busqueda}"` : ''}`,
    margin + 25,
    y + 20.5,
    { maxWidth: contentWidth - 28 }
  );

  y += 29;

  // Aggregates
  let total = 0;
  let fijo = 0;
  let variable = 0;
  let igvTotal = 0;
  for (const r of filteredExpenses) {
    const t = Number(r.total) || 0;
    total += t;
    igvTotal += Number(r.igv) || 0;
    if (r.naturaleza === 'Costo Fijo') fijo += t;
    else variable += t;
  }
  total = round2(total);
  fijo = round2(fijo);
  variable = round2(variable);
  igvTotal = round2(igvTotal);

  const igvProgress = aggregateIgvProgress(filteredExpenses);
  const sedeRows = aggregateBySede(filteredExpenses, sedes);
  const monthRows = aggregateByMonth(filteredExpenses).filter((m) => m.count > 0 || m.total > 0);

  // Section 1: KPIs
  if (options.includeKpis) {
    ensureSpace(22);
    const kpis = [
      { label: 'TOTAL EJECUTADO', value: formatCurrencySoles(total), sub: `${filteredExpenses.length} docs` },
      { label: 'COSTOS FIJOS', value: formatCurrencySoles(fijo), sub: total > 0 ? `${Math.round((fijo / total) * 100)}%` : '0%' },
      { label: 'COSTOS VARIABLES', value: formatCurrencySoles(variable), sub: total > 0 ? `${Math.round((variable / total) * 100)}%` : '0%' },
      { label: 'IGV CRÉDITO FISCAL', value: formatCurrencySoles(igvTotal), sub: `${igvProgress.facturaCount} facturas` },
    ];
    const gap = 3;
    const cardW = (contentWidth - gap * 3) / 4;

    kpis.forEach((k, idx) => {
      const cx = margin + idx * (cardW + gap);
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(cx, y, cardW, 18, 1.5, 1.5, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text(k.label, cx + 3, y + 5.5);

      doc.setFontSize(10.5);
      doc.setTextColor(15, 23, 42);
      doc.text(k.value, cx + 3, y + 11.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(k.sub, cx + 3, y + 15.8);
    });

    y += 23;
  }

  // Section 2: Sede Comparison Chart
  if (options.includeSedeChart && sedeRows.length > 0) {
    const needed = 14 + sedeRows.length * 9;
    ensureSpace(Math.min(needed, 75));

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(27, 67, 50);
    doc.text('Comparativa de Gastos por Sede (Fijo vs Variable)', margin, y);
    y += 4;

    const maxSedeTotal = Math.max(...sedeRows.map((s) => s.total), 1);
    const barAreaW = contentWidth * 0.45;
    const labelW = 36;

    for (const s of sedeRows) {
      ensureSpace(9);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      doc.text(s.sede.slice(0, 18), margin, y + 4.5);

      // Bar background
      const bx = margin + labelW;
      doc.setFillColor(241, 245, 249);
      doc.rect(bx, y + 1, barAreaW, 4.5, 'F');

      // Fijo bar
      const fijoW = (s.fijo / maxSedeTotal) * barAreaW;
      const varW = (s.variable / maxSedeTotal) * barAreaW;
      if (fijoW > 0) {
        doc.setFillColor(27, 67, 50);
        doc.rect(bx, y + 1, fijoW, 4.5, 'F');
      }
      if (varW > 0) {
        doc.setFillColor(89, 180, 71);
        doc.rect(bx + fijoW, y + 1, varW, 4.5, 'F');
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(51, 65, 85);
      const metricsText = `${formatCurrencySoles(s.total)} (${s.count} docs · IGV ${formatCurrencySoles(s.igv)}${
        s.budgetTotal > 0 ? ` · ${s.executionPct}% ppto` : ''
      })`;
      doc.text(metricsText, bx + barAreaW + 3, y + 4.5);

      y += 7.5;
    }

    // Legend
    doc.setFillColor(27, 67, 50);
    doc.rect(margin, y, 3, 2.5, 'F');
    doc.setFontSize(7);
    doc.setTextColor(71, 85, 105);
    doc.text('Costo Fijo', margin + 4.5, y + 2.2);

    doc.setFillColor(89, 180, 71);
    doc.rect(margin + 24, y, 3, 2.5, 'F');
    doc.text('Costo Variable', margin + 28.5, y + 2.2);

    y += 7;
  }

  // Section 3: Monthly Evolution & IGV Progress
  if (options.includeMonthlyIgvChart) {
    ensureSpace(24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(27, 67, 50);
    doc.text('Evolución Mensual y Avance de IGV (Crédito Fiscal 18%)', margin, y);
    y += 4.5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    const fiscalLine = filters.fiscalComparison && filters.fiscalComparison.totalVentas > 0
      ? ` | Ventas Boleteadas: ${formatCurrencySoles(
          filters.fiscalComparison.totalVentas
        )} (IGV Ventas: ${formatCurrencySoles(
          filters.fiscalComparison.igvVentas
        )} vs IGV Compras: ${formatCurrencySoles(
          filters.fiscalComparison.igvCompras
        )} → Neto: ${formatCurrencySoles(filters.fiscalComparison.igvNeto)})`
      : '';
    doc.text(
      `Base Gravada Facturas: ${formatCurrencySoles(igvProgress.subtotalGravado)} | IGV Compras: ${formatCurrencySoles(
        igvProgress.igvCreditoFiscal
      )} (${igvProgress.igvOverTotalPct}% del gasto)${fiscalLine}`,
      margin,
      y + 2,
      { maxWidth: contentWidth }
    );
    y += fiscalLine ? 7 : 5;

    if (monthRows.length > 0) {
      const maxMonthTotal = Math.max(...monthRows.map((m) => m.total), 1);
      const mBarW = contentWidth * 0.42;

      for (const m of monthRows) {
        ensureSpace(7.5);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.setTextColor(15, 23, 42);
        doc.text(m.mes, margin, y + 3.5);

        const bx = margin + 30;
        doc.setFillColor(241, 245, 249);
        doc.rect(bx, y + 0.5, mBarW, 4, 'F');

        const totW = (m.total / maxMonthTotal) * mBarW;
        const igvW = (m.igv / maxMonthTotal) * mBarW;
        if (totW > 0) {
          doc.setFillColor(148, 163, 184);
          doc.rect(bx, y + 0.5, totW, 4, 'F');
        }
        if (igvW > 0) {
          doc.setFillColor(16, 185, 129);
          doc.rect(bx, y + 0.5, igvW, 4, 'F');
        }

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(51, 65, 85);
        doc.text(
          `Total ${formatCurrencySoles(m.total)} | IGV ${formatCurrencySoles(m.igv)} (${m.count} docs)`,
          bx + mBarW + 3,
          y + 3.5
        );
        y += 6.5;
      }
    } else {
      doc.setFontSize(8);
      doc.text('Sin movimientos mensuales en el rango filtrado.', margin, y + 3);
      y += 6;
    }

    y += 4;
  }

  // Section 4: Detailed Table
  if (options.includeTable && filteredExpenses.length > 0) {
    ensureSpace(18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(27, 67, 50);
    doc.text(`Detalle de Comprobantes (${filteredExpenses.length} registros)`, margin, y);
    y += 4.5;

    const colDefs: Array<{
      key: keyof CustomPdfOptions['columns'];
      label: string;
      weight: number;
      align: 'left' | 'right';
    }> = [
      { key: 'fecha', label: 'Fecha', weight: 15, align: 'left' },
      { key: 'sede', label: 'Sede', weight: 15, align: 'left' },
      { key: 'numero', label: 'N° Comprob.', weight: 22, align: 'left' },
      { key: 'proveedor', label: 'Proveedor / RUC', weight: 38, align: 'left' },
      { key: 'clasificacion', label: 'Clasificación', weight: 30, align: 'left' },
      { key: 'subtotal', label: 'Subtot.', weight: 14, align: 'right' },
      { key: 'igv', label: 'IGV', weight: 12, align: 'right' },
      { key: 'total', label: 'Total S/', weight: 15, align: 'right' },
    ];

    const activeCols = colDefs.filter((c) => options.columns[c.key]);
    const totalWeight = activeCols.reduce((acc, c) => acc + c.weight, 0) || 1;
    const computedCols = activeCols.map((c) => ({
      ...c,
      widthMm: (c.weight / totalWeight) * contentWidth,
    }));

    const drawTableHeader = () => {
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.rect(margin, y, contentWidth, 6.5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(30, 41, 59);

      let cx = margin;
      for (const col of computedCols) {
        if (col.align === 'right') {
          doc.text(col.label, cx + col.widthMm - 1.5, y + 4.4, { align: 'right' });
        } else {
          doc.text(col.label, cx + 1.5, y + 4.4);
        }
        cx += col.widthMm;
      }
      y += 6.5;
    };

    drawTableHeader();

    filteredExpenses.forEach((rec, index) => {
      if (y + 6.5 > pageHeight - 14) {
        doc.addPage();
        y = 14;
        drawTableHeader();
      }

      if (index % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, contentWidth, 6, 'F');
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(30, 41, 59);

      let cx = margin;
      for (const col of computedCols) {
        let val = '';
        switch (col.key) {
          case 'fecha':
            val = rec.fecha || '-';
            break;
          case 'sede':
            val = (rec.sede || '-').slice(0, 12);
            break;
          case 'numero':
            val = (rec.numeroComprobante || 'S/N').slice(0, 18);
            break;
          case 'proveedor':
            val = `${rec.nombreComercial || rec.razonSocial || '-'}${
              rec.ruc ? ` (${rec.ruc})` : ''
            }`.slice(0, options.orientation === 'landscape' ? 38 : 26);
            break;
          case 'clasificacion':
            val = `${rec.naturaleza === 'Costo Fijo' ? 'Fijo' : 'Var.'} · ${rec.subtipo || rec.categoriaPrincipal}`.slice(
              0,
              options.orientation === 'landscape' ? 32 : 22
            );
            break;
          case 'subtotal':
            val = (Number(rec.subtotal) || 0).toFixed(2);
            break;
          case 'igv':
            val = (Number(rec.igv) || 0).toFixed(2);
            break;
          case 'total':
            val = (Number(rec.total) || 0).toFixed(2);
            break;
        }

        if (col.align === 'right') {
          doc.text(val, cx + col.widthMm - 1.5, y + 4.2, { align: 'right' });
        } else {
          doc.text(val, cx + 1.5, y + 4.2);
        }
        cx += col.widthMm;
      }

      doc.setDrawColor(226, 232, 240);
      doc.line(margin, y + 6, margin + contentWidth, y + 6);
      y += 6;
    });
  }

  // Page Footer across all pages
  const totalPages = doc.getNumberOfPages();
  const stamp = new Date().toLocaleString('es-PE');
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `CREDIBAN PERU S.A.C. · Generado por ${filters.generadoPor} el ${stamp}`,
      margin,
      pageHeight - 6
    );
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - margin, pageHeight - 6, {
      align: 'right',
    });
  }

  const safeTitle = (options.title || 'Reporte_CREDIBAN')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '_');
  doc.save(`${safeTitle}_${new Date().toISOString().slice(0, 10)}.pdf`);
}
