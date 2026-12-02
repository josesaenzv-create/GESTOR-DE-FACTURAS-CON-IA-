import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const PORT = Number(process.env.PORT || 3000);
const CREDIBAN_RUC = '20613997360';
const CREDIBAN_NOMBRE = 'CREDIBAN PERU S.A.C.';
const GEMINI_MODELS_TO_TRY = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

const OFFICIAL_CATEGORIES = [
  'Materiales y suministros',
  'Mantenimiento y reparación',
  'Servicios básicos',
  'Movilidad y transporte',
  'Gastos administrativos',
  'Marketing y promoción',
  'Atención al cliente y bienestar laboral',
  'Seguridad y prevención',
  'Eventos y reuniones corporativas',
  'Tecnología y equipos',
  'Capacitación y desarrollo',
  'Articulos de limpieza',
  'Alquiler del local',
  'Gastos legales',
  'Otros gastos operativos',
  'comisiones asesores',
  'comisiones cobranza',
  'viaticos',
  'incentivos',
] as const;

interface CriterionInput {
  naturaleza: string;
  categoriaForms: string;
  categoriaPrincipal: string;
  subtipo: string;
  palabrasClaveIA?: string;
  estado?: string;
}

interface RawGeminiReceipt {
  transcripcionCabecera?: string;
  transcripcionTotales?: string;
  razonamientoAuditoria?: string;
  tipoComprobante?: string;
  serieCorrelativo?: string;
  fechaEmision?: string;
  rucEmisor?: string;
  razonSocialEmisor?: string;
  nombreComercialEmisor?: string;
  montoEnLetras?: string;
  subtotal?: number;
  igv?: number;
  total?: number;
  descripcion?: string;
  categoriaOficial?: string;
  naturaleza?: string;
  subtipo?: string;
  confianzaLectura?: number;
}

const GEMINI_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    transcripcionCabecera: {
      type: Type.STRING,
      description:
        'Transcripción literal de las líneas superiores del documento (nombre comercial, razón social, RUC emisor, tipo de comprobante y serie-correlativo).',
    },
    transcripcionTotales: {
      type: Type.STRING,
      description:
        'Transcripción literal exacta de la zona de totales (Op. Gravada / Total Gravado / Subtotal, IGV, Total Venta y la línea "SON: ... SOLES").',
    },
    razonamientoAuditoria: {
      type: Type.STRING,
      description:
        'Verificación paso a paso confirmando que Subtotal + IGV = Total y que coincide exactamente con el monto en letras (ej. 1.53 + 0.27 = 1.80, UN CON 80/100 SOLES).',
    },
    tipoComprobante: {
      type: Type.STRING,
      enum: [
        'FACTURA',
        'BOLETA',
        'TICKET DE VENTA',
        'RECIBO DE CAJA',
        'RECIBO DE MOVILIDAD',
        'YAPE / PLIN / TRANSFERENCIA',
        'SOLO CAPTURA',
      ],
    },
    serieCorrelativo: {
      type: Type.STRING,
      description:
        'Exclusivamente la serie y número del comprobante (ej. F001-00034719, B001-001234, E001-45). NUNCA extraer Resolución de Intendencia, Autorización SUNAT, Proforma ni Ticket interno.',
    },
    fechaEmision: {
      type: Type.STRING,
      description:
        'Fecha impresa en formato YYYY-MM-DD. Convierte años de 2 dígitos como 13/11/26 a 2026-11-13. Nunca uses la fecha de hoy si hay fecha impresa.',
    },
    rucEmisor: {
      type: Type.STRING,
      description:
        'RUC de 11 dígitos o DNI de 8 del EMISOR (quien vende). PROHIBIDO devolver 20613997360 (CREDIBAN PERU S.A.C.) o datos bajo Datos del cliente.',
    },
    razonSocialEmisor: {
      type: Type.STRING,
      description: 'Razón social legal completa del emisor (ej. FARMACIA HIROMI S.A.C.).',
    },
    nombreComercialEmisor: {
      type: Type.STRING,
      description: 'Nombre comercial o marca si aparece (ej. BOTICA CENTRAL), o "" si no tiene.',
    },
    montoEnLetras: {
      type: Type.STRING,
      description: 'Texto literal después de "SON:" (ej. "UN CON 80/100 SOLES").',
    },
    subtotal: {
      type: Type.NUMBER,
      description: 'Número decimal exacto de Op. Gravada / Total Gravado / Subtotal impreso.',
    },
    igv: {
      type: Type.NUMBER,
      description: 'Número decimal exacto de I.G.V. impreso (0.00 si es Boleta o Recibo).',
    },
    total: {
      type: Type.NUMBER,
      description: 'Número decimal exacto de Total Venta / Importe Total impreso.',
    },
    descripcion: {
      type: Type.STRING,
      description:
        'Lista limpia y concreta de los productos o servicios comprados con cantidad (ej. "BICARBONATO SODIO 100G-ALKOFA (1u)"). PROHIBIDO incluir el nombre de la tienda.',
    },
    categoriaOficial: {
      type: Type.STRING,
      description: 'Una de las 19 categorías oficiales exactas de CREDIBAN.',
    },
    naturaleza: {
      type: Type.STRING,
      enum: ['Costo Fijo', 'Costo Variable'],
    },
    subtipo: {
      type: Type.STRING,
      description: 'Subtipo específico del catálogo de CREDIBAN.',
    },
    confianzaLectura: {
      type: Type.INTEGER,
      description: 'Entero de 0 a 100 según nitidez y consistencia matemática.',
    },
  },
  required: [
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
};

function getConfiguredApiKey(): string {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return '';
  return apiKey;
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = getConfiguredApiKey();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeTextTokens(raw: string): string {
  return raw
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9/\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SPANISH_ONES: Record<string, number> = {
  CERO: 0,
  UN: 1,
  UNO: 1,
  UNA: 1,
  DOS: 2,
  TRES: 3,
  CUATRO: 4,
  CINCO: 5,
  SEIS: 6,
  SIETE: 7,
  OCHO: 8,
  NUEVE: 9,
  DIEZ: 10,
  ONCE: 11,
  DOCE: 12,
  TRECE: 13,
  CATORCE: 14,
  QUINCE: 15,
  DIECISEIS: 16,
  DIECISIETE: 17,
  DIECIOCHO: 18,
  DIECINUEVE: 19,
  VEINTE: 20,
  VEINTIUN: 21,
  VEINTIUNO: 21,
  VEINTIUNA: 21,
  VEINTIDOS: 22,
  VEINTITRES: 23,
  VEINTICUATRO: 24,
  VEINTICINCO: 25,
  VEINTISEIS: 26,
  VEINTISIETE: 27,
  VEINTIOCHO: 28,
  VEINTINUEVE: 29,
};

const SPANISH_TENS: Record<string, number> = {
  TREINTA: 30,
  CUARENTA: 40,
  CINCUENTA: 50,
  SESENTA: 60,
  SETENTA: 70,
  OCHENTA: 80,
  NOVENTA: 90,
};

const SPANISH_HUNDREDS: Record<string, number> = {
  CIEN: 100,
  CIENTO: 100,
  DOSCIENTOS: 200,
  DOSCIENTAS: 200,
  TRESCIENTOS: 300,
  TRESCIENTAS: 300,
  CUATROCIENTOS: 400,
  CUATROCIENTAS: 400,
  QUINIENTOS: 500,
  QUINIENTAS: 500,
  SEISCIENTOS: 600,
  SEISCIENTAS: 600,
  SETECIENTOS: 700,
  SETECIENTAS: 700,
  OCHOCIENTOS: 800,
  OCHOCIENTAS: 800,
  NOVECIENTOS: 900,
  NOVECIENTAS: 900,
};

function parseSpanishIntegerWords(phrase: string): number | null {
  const words = normalizeTextTokens(phrase)
    .split(' ')
    .filter((w) => w && w !== 'Y');
  if (words.length === 0) return null;

  let total = 0;
  let current = 0;
  let matchedAny = false;

  for (const w of words) {
    if (w in SPANISH_ONES) {
      current += SPANISH_ONES[w];
      matchedAny = true;
    } else if (w in SPANISH_TENS) {
      current += SPANISH_TENS[w];
      matchedAny = true;
    } else if (w in SPANISH_HUNDREDS) {
      current += SPANISH_HUNDREDS[w];
      matchedAny = true;
    } else if (w === 'MIL') {
      total += (current === 0 ? 1 : current) * 1000;
      current = 0;
      matchedAny = true;
    }
  }
  return matchedAny ? total + current : null;
}

function parseMontoEnLetrasPeru(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const normalized = normalizeTextTokens(raw).replace(/^SON\s*:?\s*/, '');
  const centMatch = normalized.match(/(\d{1,2})\s*\/\s*100\b/);
  if (!centMatch) return null;

  const cents = Number(centMatch[1]);
  if (!Number.isFinite(cents) || cents < 0 || cents > 99) return null;

  const beforeCents = normalized
    .slice(0, centMatch.index)
    .replace(/\b(CON|Y)\s*$/g, '')
    .trim();

  if (!beforeCents) return round2(cents / 100);
  const integerPart = parseSpanishIntegerWords(beforeCents);
  if (integerPart === null) return null;
  return round2(integerPart + cents / 100);
}

function normalizeGeminiDate(raw: string): string {
  const str = String(raw || '').trim();
  const iso = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const dmy4 = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](20\d{2})$/);
  if (dmy4) return `${dmy4[3]}-${dmy4[2].padStart(2, '0')}-${dmy4[1].padStart(2, '0')}`;
  const dmy2 = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2})$/);
  if (dmy2) return `20${dmy2[3]}-${dmy2[2].padStart(2, '0')}-${dmy2[1].padStart(2, '0')}`;
  return str;
}

function sanitizeSerieCorrelativo(rawSerie: string, transcripcionCabecera: string): string {
  const clean = String(rawSerie || '').trim().toUpperCase().replace(/\s+/g, '');
  const isResolucionFormat = /^\d{3}-\d{3}-\d{5,}$/.test(clean);
  if (!clean || isResolucionFormat) {
    const matchHeader = String(transcripcionCabecera || '')
      .toUpperCase()
      .match(/\b([FBETMR][A-Z0-9]{2,3})\s*[-–—]\s*(\d{1,12})\b/);
    if (matchHeader) return `${matchHeader[1]}-${matchHeader[2]}`;
    return isResolucionFormat ? '' : clean;
  }
  return clean;
}

function normalizeTipoComprobante(rawTipo: string, expectedTipo?: string): string {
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
  criteria: CriterionInput[]
): { categoria: string; naturaleza: 'Costo Fijo' | 'Costo Variable'; subtipo: string } {
  const nat: 'Costo Fijo' | 'Costo Variable' = String(rawNat || '').toLowerCase().includes('fijo')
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
    activeCriteria.find((c) => c.categoriaForms.toLowerCase() === matchedOfficial.toLowerCase());

  return {
    categoria: matchedOfficial,
    naturaleza: matchedCrit?.naturaleza?.toLowerCase().includes('fijo')
      ? 'Costo Fijo'
      : matchedCrit
      ? 'Costo Variable'
      : nat,
    subtipo: matchedCrit?.subtipo || String(rawSub || '').trim() || 'General',
  };
}

function auditServerExtraction(
  raw: RawGeminiReceipt,
  criteria: CriterionInput[],
  expectedTipo?: string
) {
  const tipoComprobante = normalizeTipoComprobante(raw.tipoComprobante || '', expectedTipo);
  const transcripcionCabecera = String(raw.transcripcionCabecera || '').trim();
  const transcripcionTotales = String(raw.transcripcionTotales || '').trim();
  const razonamientoAuditoria = String(raw.razonamientoAuditoria || '').trim();
  const montoEnLetras = String(raw.montoEnLetras || '').trim();

  let ruc = String(raw.rucEmisor || '').replace(/\D/g, '');
  if (ruc === CREDIBAN_RUC) ruc = '';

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
    subtotal = round2(total / 1.18);
    igv = round2(total - subtotal);
  } else if (tipoComprobante !== 'FACTURA' && subtotal === 0 && igv === 0 && total > 0) {
    subtotal = total;
    igv = 0;
  }

  const mathMismatch = total > 0 && Math.abs(round2(subtotal + igv) - total) > 0.02;
  const parsedLetrasAmount = parseMontoEnLetrasPeru(montoEnLetras);
  const wordsMismatch =
    parsedLetrasAmount !== null && total > 0 && Math.abs(parsedLetrasAmount - total) > 0.02;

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

  const needsSecondPass = mathMismatch || wordsMismatch || confianzaLectura < 85 || total <= 0;
  const { categoria, naturaleza, subtipo } = resolveCategoryAndSubtype(
    raw.categoriaOficial || '',
    raw.naturaleza || '',
    raw.subtipo || '',
    criteria
  );

  let razonSocial = String(raw.razonSocialEmisor || '').trim().toUpperCase();
  const nombreComercial = String(raw.nombreComercialEmisor || '').trim();
  if (razonSocial.includes('CREDIBAN')) razonSocial = '';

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
    mathMismatch || wordsMismatch
      ? '⚠️ Verifica el monto: Subtotal + IGV o el texto "SON..." no coincide exactamente con el Total'
      : undefined;

  return {
    result: {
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
    },
    mathMismatch,
    wordsMismatch,
    needsSecondPass,
    reasons,
  };
}

function buildServerReceiptPrompt(params: {
  criteria: CriterionInput[];
  expectedTipo?: string;
  secondPassContext?: {
    previousResult: {
      subtotal: number;
      igv: number;
      total: number;
      montoEnLetras?: string;
      numeroComprobante: string;
      fechaEmision: string;
    };
    reasons: string[];
  };
}): string {
  const activeCatalog = params.criteria
    .filter((c) => c.estado !== 'INACTIVO')
    .slice(0, 35)
    .map(
      (c) =>
        `- [${c.naturaleza}] Categoría: "${c.categoriaForms}" | Subtipo: "${c.subtipo}" (Claves: ${
          c.palabrasClaveIA || c.subtipo
        })`
    )
    .join('\n');

  let prompt = `Eres un auditor contable peruano experto en comprobantes electrónicos SUNAT (Facturas, Boletas, Tickets POS, Recibos de Caja y constancias Yape/Plin).
Analiza la imagen adjunta con MÁXIMA PRECISIÓN VISUAL Y MATEMÁTICA.

REGLAS CRÍTICAS OBLIGATORIAS:
1. Primero transcribe literalmente la cabecera en "transcripcionCabecera" y la zona de totales + texto "SON:" en "transcripcionTotales".
2. Revisa con lupa cada punto o coma decimal en papel térmico: NUNCA confundas 1.80 con 180.00 ni 3.00 con 300.00. Usa la línea "SON: ... SOLES" para validar el monto exacto.
3. En "razonamientoAuditoria" comprueba explícitamente: Subtotal + IGV = Total, y que coincide con "montoEnLetras".
4. "rucEmisor": Extrae ÚNICAMENTE el RUC/DNI del EMISOR (quien vende, arriba). PROHIBIDO extraer el RUC ${CREDIBAN_RUC} (que es del cliente ${CREDIBAN_NOMBRE}) ni ningún dato bajo "Datos del cliente" o "Señor(es)".
5. "serieCorrelativo": Extrae EXCLUSIVAMENTE la serie-correlativo del comprobante (ej. F001-00034719). PROHIBIDO extraer números de "Resolución de Intendencia" (ej. 034-005-0005315), "Autorización SUNAT", "Proforma" o "Ticket interno". Si es captura Yape/Plin sin serie, extrae el N° de Operación.
6. "fechaEmision": Formato exacto "YYYY-MM-DD". Lee cada dígito con cuidado (ej. 3 vs 8). Si dice 13/11/26, devuelve "2026-11-13".
7. "descripcion": Lista limpia de ítems/servicios comprados con cantidad (ej. "BICARBONATO SODIO 100G-ALKOFA (1u)"). PROHIBIDO incluir el nombre de la tienda o razón social aquí.
8. Tipo esperado seleccionado por el usuario: "${params.expectedTipo || 'FACTURA'}" (respeta el documento real si la imagen muestra claramente otro tipo).
9. Clasifica "categoriaOficial" usando EXACTAMENTE una de estas 19 categorías:
${OFFICIAL_CATEGORIES.join(' | ')}
Y elige "naturaleza" y "subtipo" del catálogo CREDIBAN:
${activeCatalog}`;

  if (params.secondPassContext) {
    const prev = params.secondPassContext.previousResult;
    prompt += `\n\n⚠️ SEGUNDA PASADA DE CORRECCIÓN OBLIGATORIA:
En la lectura anterior hubo una inconsistencia entre Subtotal, IGV, Total y el texto 'SON...' (o baja confianza):
- Motivos detectados: ${params.secondPassContext.reasons.join(' | ')}
- Lectura previa reportada: Subtotal=${prev.subtotal}, IGV=${prev.igv}, Total=${prev.total}, SON="${prev.montoEnLetras || ''}", Serie="${prev.numeroComprobante}", Fecha="${prev.fechaEmision}".
Revisa los decimales y dígitos con lupa en la imagen original y devuelve el JSON 100% corregido y consistente.`;
  }

  return prompt;
}

function parseUpstreamError(err: unknown): { status: number; message: string; code?: string } {
  const rec = err as { status?: number; code?: string; message?: string } | null;
  const rawMsg =
    err instanceof Error ? err.message : String(rec?.message || 'Error consultando Gemini API.');
  let status = typeof rec?.status === 'number' ? rec.status : 502;
  let code = rec?.code ? String(rec.code) : undefined;
  let cleanMsg = rawMsg;

  if (rawMsg.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawMsg) as {
        error?: { code?: number; message?: string; status?: string };
      };
      if (parsed?.error) {
        if (typeof parsed.error.code === 'number') status = parsed.error.code;
        if (parsed.error.status) code = parsed.error.status;
        if (parsed.error.message) cleanMsg = parsed.error.message;
      }
    } catch {
      // keep rawMsg
    }
  } else {
    const statusMatch = rawMsg.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
    if (statusMatch) status = Number(statusMatch[1]);
  }

  return { status, message: cleanMsg, code };
}

async function withTimeoutSignal<T>(
  timeoutMs: number,
  fn: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function callServerGeminiJson(params: {
  ai: GoogleGenAI;
  cleanBase64: string;
  mimeType: string;
  prompt: string;
  isSecondPass?: boolean;
}): Promise<{ raw: RawGeminiReceipt; model: string }> {
  let lastParsedErr: { status: number; message: string; code?: string } | null = null;

  for (let i = 0; i < GEMINI_MODELS_TO_TRY.length; i++) {
    const model = GEMINI_MODELS_TO_TRY[i];
    const attemptTimeoutMs = i === 0 ? 15000 : 28000;
    try {
      const response = await withTimeoutSignal(attemptTimeoutMs, (abortSignal) =>
        params.ai.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: params.mimeType,
                  data: params.cleanBase64,
                },
              },
              { text: params.prompt },
            ],
          },
          config: {
            abortSignal,
            responseMimeType: 'application/json',
            responseSchema: GEMINI_RESPONSE_SCHEMA,
            ...(model === 'gemini-4-hydrogen'
              ? {
                  thinkingConfig: {
                    thinkingLevel: params.isSecondPass
                      ? ThinkingLevel.MEDIUM
                      : ThinkingLevel.LOW,
                  },
                }
              : {}),
          },
        })
      );

      const jsonText = (response.text ?? '').trim();
      if (!jsonText) {
        lastParsedErr = { status: 502, message: `El modelo ${model} no devolvió contenido legible.` };
        continue;
      }

      try {
        return { raw: JSON.parse(jsonText) as RawGeminiReceipt, model };
      } catch {
        const cleaned = jsonText
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        return { raw: JSON.parse(cleaned) as RawGeminiReceipt, model };
      }
    } catch (err) {
      const parsed = parseUpstreamError(err);
      lastParsedErr = parsed;
      const hasNextCandidate = i < GEMINI_MODELS_TO_TRY.length - 1;
      const isRetryable = RETRYABLE_HTTP_STATUSES.has(parsed.status) || /abort/i.test(parsed.message);
      if (!isRetryable || !hasNextCandidate) {
        console.error(`[server gemini] scan failed on ${model}:`, parsed.status, parsed.message);
      }
      if (!isRetryable) {
        throw parsed;
      }
      if (hasNextCandidate) {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  }

  throw lastParsedErr || { status: 503, message: 'Servicio Gemini temporalmente no disponible.' };
}

const HEALTH_PROBE_MODELS = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'] as const;

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '20mb' }));

  app.get('/favicon.ico', (_req: Request, res: Response) => {
    const candidates = [
      path.resolve(process.cwd(), 'public', 'favicon.ico'),
      path.resolve(process.cwd(), 'dist', 'favicon.ico'),
    ];
    const icoPath = candidates.find((p) => fs.existsSync(p));
    if (icoPath) {
      res.setHeader('Content-Type', 'image/x-icon');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.sendFile(icoPath);
      return;
    }
    res.status(404).end();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      geminiConfigured: Boolean(getConfiguredApiKey()),
    });
  });

  app.get('/api/gemini/health', async (_req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.json({
        status: 'missing',
        message: 'Sin GEMINI_API_KEY en el servidor (Settings > Secrets). Se usa QR + OCR offline.',
      });
      return;
    }

    let lastErr: { status: number; message: string; code?: string } | null = null;
    for (let i = 0; i < HEALTH_PROBE_MODELS.length; i++) {
      const model = HEALTH_PROBE_MODELS[i];
      const probeTimeoutMs = i === 0 ? 12000 : 18000;
      try {
        await withTimeoutSignal(probeTimeoutMs, (abortSignal) =>
          ai.models.generateContent({
            model,
            contents: 'Responde únicamente: OK',
            config: {
              abortSignal,
              ...(model === 'gemini-4-hydrogen'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          })
        );
        res.json({
          status: 'connected',
          model,
          message: `Conexión exitosa con ${model} en el servidor. El escáner IA de alta precisión está listo.`,
        });
        return;
      } catch (err) {
        lastErr = parseUpstreamError(err);
        const hasNextCandidate = i < HEALTH_PROBE_MODELS.length - 1;
        const isRetryable =
          RETRYABLE_HTTP_STATUSES.has(lastErr.status) || /abort/i.test(lastErr.message);
        if (!isRetryable || !hasNextCandidate) {
          console.error(`[server gemini] health probe failed on ${model}:`, lastErr.status, lastErr.message);
        }
        if (!isRetryable) {
          break;
        }
      }
    }

    res.status(lastErr?.status && lastErr.status >= 400 ? lastErr.status : 502).json({
      status: 'error',
      code: lastErr?.code,
      message: `Error API Gemini (${lastErr?.status || 502}${lastErr?.code ? ` ${lastErr.code}` : ''}): ${
        lastErr?.message || 'No se pudo conectar con Gemini.'
      }`,
    });
  });

  app.post('/api/scan-invoice', async (req: Request, res: Response) => {
    try {
      const { imageBase64, mimeType, criteria, expectedTipo } = req.body as {
        imageBase64?: string;
        mimeType?: string;
        expectedTipo?: string;
        criteria?: CriterionInput[];
      };

      if (!imageBase64) {
        res.status(400).json({ error: 'No se recibió imagen del comprobante.' });
        return;
      }

      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          code: 'GEMINI_KEY_MISSING',
          error:
            'Falta configurar GEMINI_API_KEY en el servidor (Settings > Secrets). Verifica la clave para habilitar el escáner IA.',
        });
        return;
      }

      const cleanBase64 = imageBase64.replace(/^data:[^;]+;base64,/, '');
      const safeMime = mimeType || 'image/jpeg';
      const safeCriteria = Array.isArray(criteria) ? criteria : [];

      const pass1Prompt = buildServerReceiptPrompt({
        criteria: safeCriteria,
        expectedTipo,
      });

      const pass1Response = await callServerGeminiJson({
        ai,
        cleanBase64,
        mimeType: safeMime,
        prompt: pass1Prompt,
      });
      const pass1Audit = auditServerExtraction(pass1Response.raw, safeCriteria, expectedTipo);

      if (!pass1Audit.needsSecondPass) {
        res.json({
          result: {
            ...pass1Audit.result,
            secondPassTriggered: false,
          },
          model: pass1Response.model,
        });
        return;
      }

      // Automatic second precision pass when math/SON discrepancy or low confidence
      try {
        const pass2Prompt = buildServerReceiptPrompt({
          criteria: safeCriteria,
          expectedTipo,
          secondPassContext: {
            previousResult: pass1Audit.result,
            reasons: pass1Audit.reasons,
          },
        });
        const pass2Response = await callServerGeminiJson({
          ai,
          cleanBase64,
          mimeType: safeMime,
          prompt: pass2Prompt,
          isSecondPass: true,
        });
        const pass2Audit = auditServerExtraction(pass2Response.raw, safeCriteria, expectedTipo);

        const pass1Errors =
          (pass1Audit.mathMismatch ? 1 : 0) + (pass1Audit.wordsMismatch ? 1 : 0);
        const pass2Errors =
          (pass2Audit.mathMismatch ? 1 : 0) + (pass2Audit.wordsMismatch ? 1 : 0);

        const best =
          pass2Errors < pass1Errors ||
          (pass2Errors === pass1Errors &&
            (pass2Audit.result.confianzaLectura || 0) >=
              (pass1Audit.result.confianzaLectura || 0))
            ? pass2Audit.result
            : pass1Audit.result;

        res.json({
          result: {
            ...best,
            secondPassTriggered: true,
          },
          model: pass2Response.model,
        });
      } catch {
        res.json({
          result: {
            ...pass1Audit.result,
            secondPassTriggered: true,
          },
          model: pass1Response.model,
        });
      }
    } catch (err) {
      const parsed = parseUpstreamError(err);
      const httpStatus = parsed.status >= 400 && parsed.status < 600 ? parsed.status : 502;
      res.status(httpStatus).json({
        code: parsed.code,
        error: `Error API Gemini (${parsed.status}${parsed.code ? ` ${parsed.code}` : ''}): ${parsed.message}`,
      });
    }
  });

  const isDev = process.env.NODE_ENV === 'development';
  if (isDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('/{*splat}', (_req: Request, res: Response) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CREDIBAN server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
