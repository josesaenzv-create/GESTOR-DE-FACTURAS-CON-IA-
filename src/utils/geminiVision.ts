import {
  CREDIBAN_COMPANY,
  OFFICIAL_CATEGORIES,
  type AiScanResult,
  type ExpenseCriterion,
  type NaturalezaGasto,
  type TipoComprobante,
} from '../types/crediban';
import { calculateIgvBreakdown, round2 } from './accounting';
import { parseMontoEnLetrasPeru as parseMontoEnLetrasPeruCore } from './invoiceValidator';

export const GEMINI_MODEL_ID = 'gemini-4-hydrogen';
export const GEMINI_FALLBACK_MODEL_ID = 'gemini-3.1-flash-lite';
export const GEMINI_CANDIDATE_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
] as const;

export const SERVER_SCAN_ENDPOINT = '/api/scan-invoice';
export const SERVER_GEMINI_HEALTH_ENDPOINT = '/api/gemini/health';

export const GEMINI_MATH_ALERT_TEXT =
  '⚠️ Verifica el monto: Subtotal + IGV o el texto "SON..." no coincide exactamente con el Total';

export class GeminiApiError extends Error {
  status?: number;
  apiCode?: string;
  isNetworkError: boolean;

  constructor(
    message: string,
    opts?: { status?: number; apiCode?: string; isNetworkError?: boolean }
  ) {
    super(message);
    this.name = 'GeminiApiError';
    this.status = opts?.status;
    this.apiCode = opts?.apiCode;
    this.isNetworkError = Boolean(opts?.isNetworkError);
  }
}

export interface GeminiRawReceiptJson {
  transcripcionCabecera: string;
  transcripcionTotales: string;
  razonamientoAuditoria: string;
  tipoComprobante: string;
  serieCorrelativo: string;
  fechaEmision: string;
  rucEmisor: string;
  razonSocialEmisor: string;
  nombreComercialEmisor: string;
  montoEnLetras: string;
  subtotal: number;
  igv: number;
  total: number;
  descripcion: string;
  categoriaOficial: string;
  naturaleza: string;
  subtipo: string;
  confianzaLectura: number;
}

export interface AuditedGeminiOutput {
  result: AiScanResult;
  mathMismatch: boolean;
  wordsMismatch: boolean;
  parsedLetrasAmount: number | null;
  needsSecondPass: boolean;
  reasons: string[];
}

export interface GeminiApiHealthStatus {
  status: 'connected' | 'missing' | 'error';
  model?: string;
  message: string;
}

export const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    transcripcionCabecera: { type: 'STRING' },
    transcripcionTotales: { type: 'STRING' },
    razonamientoAuditoria: { type: 'STRING' },
    tipoComprobante: { type: 'STRING' },
    serieCorrelativo: { type: 'STRING' },
    fechaEmision: { type: 'STRING' },
    rucEmisor: { type: 'STRING' },
    razonSocialEmisor: { type: 'STRING' },
    nombreComercialEmisor: { type: 'STRING' },
    montoEnLetras: { type: 'STRING' },
    subtotal: { type: 'NUMBER' },
    igv: { type: 'NUMBER' },
    total: { type: 'NUMBER' },
    descripcion: { type: 'STRING' },
    categoriaOficial: { type: 'STRING' },
    naturaleza: { type: 'STRING' },
    subtipo: { type: 'STRING' },
    confianzaLectura: { type: 'INTEGER' },
  },
  propertyOrdering: [
    'transcripcionCabecera',
    'transcripcionTotales',
    'razonamientoAuditoria',
    'tipoComprobante',
    'serieCorrelativo',
    'fechaEmision',
    'rucEmisor',
    'razonSocialEmisor',
    'nombreComercialEmisor',
    'montoEnLetras',
    'subtotal',
    'igv',
    'total',
    'descripcion',
    'categoriaOficial',
    'naturaleza',
    'subtipo',
    'confianzaLectura',
  ],
} as const;

export function parseMontoEnLetrasPeru(raw: string | null | undefined): number | null {
  return parseMontoEnLetrasPeruCore(raw);
}

function normalizeGeminiDate(raw: string): string {
  const str = String(raw || '').trim();
  const iso = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }
  const dmy4 = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](20\d{2})$/);
  if (dmy4) {
    return `${dmy4[3]}-${dmy4[2].padStart(2, '0')}-${dmy4[1].padStart(2, '0')}`;
  }
  const dmy2 = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2})$/);
  if (dmy2) {
    return `20${dmy2[3]}-${dmy2[2].padStart(2, '0')}-${dmy2[1].padStart(2, '0')}`;
  }
  return str;
}

function sanitizeSerieCorrelativo(
  rawSerie: string,
  transcripcionCabecera: string
): string {
  const clean = String(rawSerie || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  const isResolucionFormat = /^\d{3}-\d{3}-\d{5,}$/.test(clean);
  if (!clean || isResolucionFormat) {
    const matchHeader = String(transcripcionCabecera || '')
      .toUpperCase()
      .match(/\b([FBETMR][A-Z0-9]{2,3})\s*[-–—]\s*(\d{1,12})\b/);
    if (matchHeader) {
      return `${matchHeader[1]}-${matchHeader[2]}`;
    }
    return isResolucionFormat ? '' : clean;
  }
  return clean;
}

function normalizeTipoComprobante(
  rawTipo: string,
  expectedTipo?: TipoComprobante
): TipoComprobante {
  const upper = String(rawTipo || '').trim().toUpperCase();
  if (upper.includes('FACTURA')) return 'FACTURA';
  if (upper.includes('BOLETA')) return 'BOLETA';
  if (upper.includes('YAPE') || upper.includes('PLIN') || upper.includes('TRANSFER')) {
    return 'YAPE / PLIN / TRANSFERENCIA';
  }
  if (upper.includes('MOVILIDAD')) return 'RECIBO DE MOVILIDAD';
  if (upper.includes('RECIBO')) return 'RECIBO DE CAJA';
  if (upper.includes('TICKET')) return 'TICKET DE VENTA';
  if (upper.includes('SOLO')) return 'SOLO CAPTURA';
  return expectedTipo || 'BOLETA';
}

function resolveCategoryAndSubtype(
  rawCat: string,
  rawNat: string,
  rawSub: string,
  criteria: ExpenseCriterion[]
): { categoria: string; naturaleza: NaturalezaGasto; subtipo: string } {
  const nat: NaturalezaGasto = String(rawNat || '').toLowerCase().includes('fijo')
    ? 'Costo Fijo'
    : 'Costo Variable';

  const catLower = String(rawCat || '').trim().toLowerCase();
  const matchedOfficial =
    OFFICIAL_CATEGORIES.find((c) => c.toLowerCase() === catLower) ||
    OFFICIAL_CATEGORIES.find(
      (c) => catLower && (c.toLowerCase().includes(catLower) || catLower.includes(c.toLowerCase()))
    ) ||
    'Otros gastos operativos';

  const activeCriteria = criteria.filter((c) => c.estado !== 'INACTIVO');
  const subLower = String(rawSub || '').trim().toLowerCase();
  const matchedCrit =
    activeCriteria.find((c) => c.subtipo.toLowerCase() === subLower) ||
    activeCriteria.find(
      (c) =>
        subLower &&
        (c.subtipo.toLowerCase().includes(subLower) || subLower.includes(c.subtipo.toLowerCase()))
    ) ||
    activeCriteria.find(
      (c) => c.categoriaForms.toLowerCase() === matchedOfficial.toLowerCase()
    );

  return {
    categoria: matchedOfficial,
    naturaleza: matchedCrit?.naturaleza || nat,
    subtipo: matchedCrit?.subtipo || String(rawSub || '').trim() || 'General',
  };
}

export function auditGeminiExtraction(
  raw: Partial<GeminiRawReceiptJson>,
  criteria: ExpenseCriterion[],
  expectedTipo?: TipoComprobante
): AuditedGeminiOutput {
  const tipoComprobante = normalizeTipoComprobante(
    raw.tipoComprobante || '',
    expectedTipo
  );
  const transcripcionCabecera = String(raw.transcripcionCabecera || '').trim();
  const transcripcionTotales = String(raw.transcripcionTotales || '').trim();
  const razonamientoAuditoria = String(raw.razonamientoAuditoria || '').trim();
  const montoEnLetras = String(raw.montoEnLetras || '').trim();

  let ruc = String(raw.rucEmisor || '').replace(/\D/g, '');
  if (ruc === CREDIBAN_COMPANY.ruc) {
    ruc = '';
  }

  const numeroComprobante = sanitizeSerieCorrelativo(
    raw.serieCorrelativo || '',
    transcripcionCabecera
  );

  const fechaEmision =
    normalizeGeminiDate(raw.fechaEmision || '') || new Date().toISOString().slice(0, 10);

  let total = round2(Math.max(0, Number(raw.total) || 0));
  let subtotal = round2(Math.max(0, Number(raw.subtotal) || 0));
  let igv = round2(Math.max(0, Number(raw.igv) || 0));

  if (tipoComprobante === 'FACTURA' && subtotal === 0 && igv === 0 && total > 0) {
    const calc = calculateIgvBreakdown(total, 'FACTURA');
    subtotal = calc.subtotal;
    igv = calc.igv;
  } else if (tipoComprobante !== 'FACTURA') {
    if (subtotal === 0 && igv === 0 && total > 0) {
      subtotal = total;
      igv = 0;
    }
  }

  const mathMismatch =
    total > 0 && Math.abs(round2(subtotal + igv) - total) > 0.02;

  const parsedLetrasAmount = parseMontoEnLetrasPeru(montoEnLetras);
  const wordsMismatch =
    parsedLetrasAmount !== null &&
    total > 0 &&
    Math.abs(parsedLetrasAmount - total) > 0.02;

  const rawConf = Number(raw.confianzaLectura);
  const confianzaLectura = Number.isFinite(rawConf)
    ? Math.max(0, Math.min(100, Math.round(rawConf)))
    : 75;

  const reasons: string[] = [];
  if (mathMismatch) {
    reasons.push(
      `Subtotal (${subtotal.toFixed(2)}) + IGV (${igv.toFixed(2)}) = ${(subtotal + igv).toFixed(2)} difiere de Total (${total.toFixed(2)})`
    );
  }
  if (wordsMismatch && parsedLetrasAmount !== null) {
    reasons.push(
      `Texto "${montoEnLetras}" (${parsedLetrasAmount.toFixed(2)}) difiere de Total (${total.toFixed(2)})`
    );
  }
  if (confianzaLectura < 85) {
    reasons.push(`Confianza inicial (${confianzaLectura}%) por debajo de 85%`);
  }
  if (total <= 0) {
    reasons.push('Total numérico faltante o cero');
  }

  const needsSecondPass =
    mathMismatch || wordsMismatch || confianzaLectura < 85 || total <= 0;

  const { categoria, naturaleza, subtipo } = resolveCategoryAndSubtype(
    raw.categoriaOficial || '',
    raw.naturaleza || '',
    raw.subtipo || '',
    criteria
  );

  let razonSocial = String(raw.razonSocialEmisor || '').trim().toUpperCase();
  const nombreComercial = String(raw.nombreComercialEmisor || '').trim();
  if (razonSocial.includes('CREDIBAN')) {
    razonSocial = '';
  }

  let descripcion = String(raw.descripcion || '').trim();
  if (nombreComercial && descripcion.toUpperCase().startsWith(nombreComercial.toUpperCase())) {
    descripcion = descripcion.slice(nombreComercial.length).replace(/^[\s\-–:]+/, '').trim();
  }

  const headerUpper = transcripcionCabecera.toUpperCase();
  const isTransfer = tipoComprobante === 'YAPE / PLIN / TRANSFERENCIA';
  let entidadPago = '';
  if (isTransfer) {
    if (headerUpper.includes('YAPE')) entidadPago = 'YAPE';
    else if (headerUpper.includes('PLIN')) entidadPago = 'PLIN';
    else if (headerUpper.includes('BCP')) entidadPago = 'BCP';
    else if (headerUpper.includes('BBVA')) entidadPago = 'BBVA';
    else if (headerUpper.includes('INTERBANK')) entidadPago = 'INTERBANK';
    else if (headerUpper.includes('SCOTIABANK')) entidadPago = 'SCOTIABANK';
  }

  const mathVerified = !mathMismatch && !wordsMismatch && total > 0;
  const mathAlert =
    mathMismatch || wordsMismatch ? GEMINI_MATH_ALERT_TEXT : undefined;

  const result: AiScanResult = {
    tipoComprobante,
    numeroComprobante,
    fechaEmision,
    ruc,
    razonSocial,
    nombreComercial,
    titularCuenta: isTransfer ? razonSocial : '',
    numeroOperacion: isTransfer ? numeroComprobante.replace(/^OP-/i, '') : '',
    entidadPago,
    subtotal,
    igv,
    total,
    naturaleza,
    categoria,
    subtipo,
    descripcion,
    scoreConfiabilidad: round2(confianzaLectura / 100),
    confianzaLectura,
    transcripcionCabecera,
    transcripcionTotales,
    razonamientoAuditoria,
    montoEnLetras,
    mathVerified,
    mathAlert,
  };

  return {
    result,
    mathMismatch,
    wordsMismatch,
    parsedLetrasAmount,
    needsSecondPass,
    reasons,
  };
}

export async function scanReceiptWithGemini(params: {
  imageBase64: string;
  mimeType: string;
  criteria: ExpenseCriterion[];
  expectedTipo?: TipoComprobante;
  onProgress?: (pct: number, step: string) => void;
}): Promise<AiScanResult> {
  params.onProgress?.(25, 'Enviando comprobante al servidor de Gemini IA...');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 75000);

  let response: Response;
  try {
    response = await fetch(SERVER_SCAN_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        imageBase64: params.imageBase64,
        mimeType: params.mimeType || 'image/jpeg',
        criteria: params.criteria,
        expectedTipo: params.expectedTipo,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    throw new GeminiApiError(
      isAbort
        ? 'Tiempo de espera agotado al conectar con el servidor de Gemini IA. Intenta nuevamente.'
        : `Error de red al conectar con el servidor IA: ${
            err instanceof Error ? err.message : 'Sin conexión a internet'
          }`,
      { isNetworkError: true }
    );
  } finally {
    clearTimeout(timer);
  }

  let payload: { result?: AiScanResult; error?: string; code?: string } | null = null;
  const rawText = await response.text();
  try {
    payload = JSON.parse(rawText) as { result?: AiScanResult; error?: string; code?: string };
  } catch {
    payload = null;
  }

  if (!response.ok || !payload?.result) {
    throw new GeminiApiError(
      payload?.error ||
        rawText.slice(0, 240) ||
        `Error HTTP ${response.status} al analizar el comprobante en el servidor.`,
      {
        status: response.status,
        apiCode: payload?.code,
        isNetworkError: false,
      }
    );
  }

  params.onProgress?.(100, 'Lectura matemática verificada por el servidor.');
  return payload.result;
}

export async function testGeminiApiConnection(): Promise<{
  ok: boolean;
  message: string;
  model?: string;
}> {
  try {
    const status = await checkGeminiApiHealth();
    return {
      ok: status.status === 'connected',
      model: status.model,
      message: status.message,
    };
  } catch (err) {
    return {
      ok: false,
      message: `Error al probar el servidor Gemini IA: ${
        err instanceof Error ? err.message : 'Sin conexión'
      }`,
    };
  }
}

export async function checkGeminiApiHealth(): Promise<GeminiApiHealthStatus> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    const res = await fetch(SERVER_GEMINI_HEALTH_ENDPOINT, {
      signal: controller.signal,
    });
    clearTimeout(timer);

    const data = (await res.json()) as {
      status?: 'connected' | 'missing' | 'error';
      model?: string;
      message?: string;
    };

    if (res.ok && data.status === 'connected') {
      return {
        status: 'connected',
        model: data.model,
        message: data.message || `Conectada con ${data.model || GEMINI_MODEL_ID}.`,
      };
    }

    if (res.ok && data.status === 'missing') {
      return {
        status: 'missing',
        message:
          data.message ||
          'Sin GEMINI_API_KEY en el servidor (Settings > Secrets). Se usa QR + OCR offline.',
      };
    }

    return {
      status: 'error',
      message: data.message || `Error HTTP ${res.status} al verificar Gemini en el servidor.`,
    };
  } catch (err) {
    return {
      status: 'error',
      message: `No se pudo consultar el estado de Gemini en el servidor: ${
        err instanceof Error ? err.message : 'Sin conexión'
      }`,
    };
  }
}
