import React, { useMemo, useRef, useState } from 'react';
import {
  Printer,
  Download,
  Save,
  CheckCircle2,
  UserCheck,
  Receipt,
  RefreshCw,
  FileText,
  Camera,
  Upload,
  Trash2,
  FileCheck2,
  Lock,
  AlertTriangle,
} from 'lucide-react';
import {
  CREDIBAN_COMPANY,
  MONTH_NAMES,
  type ExpenseRecord,
  type SedeRecord,
  type UserSession,
  type VoucherType,
} from '../types/crediban';
import {
  VOUCHER_TEMPLATES,
  canRegisterVoucher,
  filterMatchingCollaborators,
  formatVoucherDateTime,
  getNextVoucherCorrelative,
  voucherRequiresSignature,
} from '../utils/vouchers';
import {
  getImpactLevel,
  getMonthNameFromIsoDate,
  getYearFromIsoDate,
  isManagerUser,
} from '../utils/accounting';
import {
  saveExpenseToBackend,
  updateExpenseInBackend,
} from '../services/credibanApi';
import {
  processInvoiceImageFile,
  readFileAsDataUrl,
} from '../utils/imageProcessor';
import {
  downloadThermalVoucherVectorPdf,
  drawCredibanEmblemOnCanvas,
  printThermalVoucherHtml,
  type ThermalVoucherPrintData,
} from '../utils/pdfReports';

interface VoucherEmitterTabProps {
  user: UserSession;
  usersDirectory: UserSession[];
  sedes: SedeRecord[];
  existingExpenses: ExpenseRecord[];
  isMobileMode?: boolean;
  onExpenseCreated: (record: ExpenseRecord) => void;
  onExpenseUpdated?: (record: ExpenseRecord) => void;
}

interface SignedVoucherAttachment {
  dataUrl: string;
  base64: string;
  fileName: string;
  isPdf: boolean;
  width?: number;
  height?: number;
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function renderVoucherToImage(params: {
  headerTitle: string;
  fechaTexto: string;
  sede: string;
  direccion: string;
  ubicacion: string;
  telefono: string;
  codigoSbs: string;
  mensajePie: string;
  correoContacto: string;
  serieNumero: string;
  mes: string;
  beneficiario: string;
  concepto: string;
  legalText: string;
  dni: string;
  showSignature: boolean;
  totalLabel: string;
  monto: number;
  gestorCaja: string;
}): { dataUrl: string; aspectRatio: number } {
  const width = 760;
  const marginX = 24;
  const rightX = width - marginX;
  const centerX = width / 2;
  const maxTextW = width - marginX * 2;

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = width;
  measureCanvas.height = 100;
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) return { dataUrl: '', aspectRatio: 1.45 };

  mctx.font = 'bold 20px Arial, sans-serif';
  const dirLines = wrapCanvasLines(mctx, params.direccion.toUpperCase(), 355);
  const ubiLines = wrapCanvasLines(mctx, params.ubicacion.toUpperCase(), 335);
  const addrRows = Math.max(1, dirLines.length, ubiLines.length);

  mctx.font = 'bold 18px Arial, sans-serif';
  const sbsLines = wrapCanvasLines(mctx, params.codigoSbs.toUpperCase(), maxTextW);

  mctx.font = 'bold 21px Arial, sans-serif';
  const legalLines = params.legalText ? wrapCanvasLines(mctx, params.legalText, maxTextW) : [];

  mctx.font = 'bold 25px Arial, sans-serif';
  const conceptoLines = params.concepto
    ? wrapCanvasLines(mctx, params.concepto.toUpperCase(), maxTextW)
    : [];

  mctx.font = 'bold 27px Arial, sans-serif';
  const benefLines = wrapCanvasLines(mctx, params.beneficiario.toUpperCase(), maxTextW);

  // Calculate exact content height dynamically so nothing clips or shrinks
  let estimatedH = 102; // Header + double line
  estimatedH += 36; // RUC & date
  estimatedH += addrRows * 26 + 10; // Address & location
  if (params.telefono) estimatedH += 28;
  estimatedH += sbsLines.length * 24 + 14;
  estimatedH += 44; // Serie & mes + dashed line
  estimatedH += benefLines.length * 32 + 26; // Beneficiario + double line
  estimatedH += legalLines.length * 29 + (legalLines.length ? 18 : 0);
  estimatedH += conceptoLines.length * 32 + (conceptoLines.length ? 22 : 0);
  estimatedH += params.showSignature ? 220 : 80; // Generous signature + fingerprint space
  estimatedH += 72; // Dashed + Total + double line
  estimatedH += 145; // Gestor + dashed + footer

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.max(estimatedH, params.showSignature ? 980 : 760);
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl: '', aspectRatio: 1.45 };

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Pure black vector CREDIBAN mark for sharp thermal printing
  drawCredibanEmblemOnCanvas(ctx, marginX, 16, 66, '#000000');

  ctx.fillStyle = '#000000';
  ctx.textAlign = 'left';
  ctx.font = 'bold 38px Georgia, serif';
  ctx.fillText('CREDIBAN', marginX + 60, 62);

  ctx.font = 'bold 23px Arial, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(params.headerTitle, rightX, 58, 355);

  const drawDoubleLine = (yy: number) => {
    ctx.save();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2.4;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(marginX, yy);
    ctx.lineTo(rightX, yy);
    ctx.moveTo(marginX, yy + 5);
    ctx.lineTo(rightX, yy + 5);
    ctx.stroke();
    ctx.restore();
  };

  const drawDashedLine = (yy: number) => {
    ctx.save();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    ctx.moveTo(marginX, yy);
    ctx.lineTo(rightX, yy);
    ctx.stroke();
    ctx.restore();
  };

  let y = 92;
  drawDoubleLine(y);
  y += 34;

  ctx.fillStyle = '#000000';
  ctx.font = 'bold 25px "Courier New", monospace';
  ctx.textAlign = 'left';
  ctx.fillText(CREDIBAN_COMPANY.ruc, marginX, y);
  ctx.textAlign = 'right';
  ctx.fillText(params.fechaTexto, rightX, y);

  y += 28;
  ctx.font = 'bold 20px Arial, sans-serif';
  for (let i = 0; i < addrRows; i++) {
    if (dirLines[i]) {
      ctx.textAlign = 'left';
      ctx.fillText(dirLines[i], marginX, y);
    }
    if (ubiLines[i]) {
      ctx.textAlign = 'right';
      ctx.fillText(ubiLines[i], rightX, y);
    }
    y += 26;
  }

  if (params.telefono) {
    y += 4;
    ctx.font = 'bold 20px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`TELF: ${params.telefono}`, centerX, y, maxTextW);
    y += 26;
  } else {
    y += 4;
  }

  ctx.font = 'bold 18px Arial, sans-serif';
  ctx.textAlign = 'center';
  for (const line of sbsLines) {
    ctx.fillText(line, centerX, y);
    y += 24;
  }

  y += 14;
  ctx.font = 'bold 26px Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`RECIBO ${params.serieNumero}`, marginX, y);
  ctx.textAlign = 'right';
  ctx.fillText(params.mes.toUpperCase(), rightX, y);

  y += 16;
  drawDashedLine(y);
  y += 34;

  ctx.font = 'bold 27px Arial, sans-serif';
  ctx.textAlign = 'center';
  for (const line of benefLines) {
    ctx.fillText(line, centerX, y);
    y += 32;
  }

  y -= 10;
  drawDoubleLine(y);
  y += 38;

  if (legalLines.length > 0) {
    ctx.font = 'bold 20px Arial, sans-serif';
    ctx.textAlign = 'left';
    for (const line of legalLines) {
      ctx.fillText(line, marginX, y);
      y += 28;
    }
    y += 12;
  }

  if (conceptoLines.length > 0) {
    ctx.font = 'bold 25px Arial, sans-serif';
    ctx.textAlign = 'center';
    for (const line of conceptoLines) {
      ctx.fillText(line, centerX, y);
      y += 32;
    }
    y += 12;
  }

  if (params.showSignature) {
    y += 120; // Generous space for real signature & thumbprint
    ctx.font = 'bold 23px Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('FIRMA :', marginX, y);
    ctx.beginPath();
    ctx.moveTo(marginX + 115, y + 3);
    ctx.lineTo(rightX, y + 3);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2;
    ctx.stroke();

    y += 58;
    ctx.fillText('DNI:', marginX, y);
    ctx.font = 'bold 25px "Courier New", monospace';
    ctx.fillText(params.dni || '____________', marginX + 74, y);
    ctx.beginPath();
    ctx.moveTo(marginX + 250, y + 4);
    ctx.lineTo(rightX, y + 4);
    ctx.stroke();
    y += 34;
  } else {
    y += 56;
  }

  drawDashedLine(y);
  y += 38;

  ctx.font = 'bold 28px Arial, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#000000';
  ctx.fillText(
    `${params.totalLabel}   S/ ${params.monto.toFixed(2)}`,
    rightX,
    y,
    maxTextW
  );

  y += 20;
  drawDoubleLine(y);
  y += 34;

  ctx.font = 'bold 21px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`GESTOR DE CAJA: ${params.gestorCaja.toUpperCase()}`, centerX, y, maxTextW);

  y += 18;
  drawDashedLine(y);
  y += 30;

  ctx.font = 'italic bold 20px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(params.mensajePie.toUpperCase(), centerX, y, maxTextW);
  y += 26;
  ctx.font = 'bold 17px Arial, sans-serif';
  ctx.fillText(
    'SI TIENE ALGUNA DUDA PONGASE EN CONTACTO CON :',
    centerX,
    y,
    maxTextW
  );
  y += 24;
  ctx.font = 'bold 18px Arial, sans-serif';
  ctx.fillText(params.correoContacto.toUpperCase(), centerX, y, maxTextW);

  const finalH = Math.min(canvas.height, y + 26);
  if (finalH < canvas.height) {
    const trimmed = document.createElement('canvas');
    trimmed.width = canvas.width;
    trimmed.height = finalH;
    const tctx = trimmed.getContext('2d');
    if (tctx) {
      tctx.fillStyle = '#ffffff';
      tctx.fillRect(0, 0, trimmed.width, trimmed.height);
      tctx.drawImage(canvas, 0, 0);
      return {
        dataUrl: trimmed.toDataURL('image/png'),
        aspectRatio: trimmed.height / trimmed.width,
      };
    }
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    aspectRatio: canvas.height / canvas.width,
  };
}

export const VoucherEmitterTab: React.FC<VoucherEmitterTabProps> = ({
  user,
  usersDirectory,
  sedes,
  existingExpenses,
  isMobileMode = false,
  onExpenseCreated,
  onExpenseUpdated,
}) => {
  const isManager = isManagerUser(user);
  const ticketRef = useRef<HTMLDivElement>(null);
  const signedCameraInputRef = useRef<HTMLInputElement>(null);
  const signedGalleryInputRef = useRef<HTMLInputElement>(null);
  const todayIso = new Date().toISOString().slice(0, 10);

  const [voucherType, setVoucherType] = useState<VoucherType>('MOVILIDAD');
  const template = VOUCHER_TEMPLATES[voucherType];

  const [sede, setSede] = useState<string>(
    isManager ? sedes[0]?.nombreSede || 'HUACHO' : user.sede || 'HUACHO'
  );
  const [fecha, setFecha] = useState<string>(todayIso);
  const [mes, setMes] = useState<string>(getMonthNameFromIsoDate(todayIso));
  const [beneficiario, setBeneficiario] = useState<string>('');
  const [dni, setDni] = useState<string>('');
  const [concepto, setConcepto] = useState<string>(template.defaultConcept);
  const [montoStr, setMontoStr] = useState<string>('');
  const [showSuggestions, setShowSuggestions] = useState<boolean>(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Signed physical voucher attachment (photo OR PDF file)
  const [signedAttachment, setSignedAttachment] = useState<SignedVoucherAttachment | null>(null);
  const [lastEmittedRecord, setLastEmittedRecord] = useState<ExpenseRecord | null>(null);
  const [uploadingSignedPhoto, setUploadingSignedPhoto] = useState(false);

  const activeSede = (isManager ? sede : user.sede || 'HUACHO').trim().toUpperCase();
  const activeSedeConfig = useMemo(
    () => sedes.find((s) => s.nombreSede.trim().toUpperCase() === activeSede),
    [sedes, activeSede]
  );

  const sedeDireccion = activeSedeConfig?.direccion || 'PROLG. GRAU #108';
  const sedeUbicacion = activeSedeConfig?.ubicacion || `${activeSede} - PERÚ`;
  const sedeTelefono = activeSedeConfig?.telefono || '';
  const sedeCodigoSbs =
    activeSedeConfig?.codigoSbs || 'INSCRITO EN LA SBS BAJO CODIGO REGISTRAL 00038222-2025';
  const sedeMensajePie = activeSedeConfig?.mensajePie || '*** TE DESEO MUCHO EXITO ***';
  const sedeCorreo = activeSedeConfig?.correoContacto || 'CREDIBANPERU@GMAIL.COM';

  const autoCorrelativo = useMemo(
    () => getNextVoucherCorrelative(existingExpenses, template.serie, activeSede),
    [existingExpenses, template.serie, activeSede]
  );

  const activeCorrelativo = autoCorrelativo;
  const fullSerieNumero = `${template.serie} - ${activeCorrelativo}`;
  const cleanSerieNumero = `${template.serie}-${activeCorrelativo}`;

  const requiresSignature = voucherRequiresSignature(template, dni);
  const isMissingRequiredSignature = requiresSignature && !signedAttachment;

  const matchingUsers = useMemo(() => {
    if (!beneficiario.trim()) return [];
    const activeUsers = usersDirectory.filter((u) => {
      const est = String(u.estado || 'HABILITADO').toUpperCase();
      return est !== 'DESHABILITADO' && est !== 'INACTIVO' && est !== 'BLOQUEADO';
    });
    return filterMatchingCollaborators(activeUsers, beneficiario, 6);
  }, [usersDirectory, beneficiario]);

  const handleSelectVoucherType = (nextType: VoucherType) => {
    setVoucherType(nextType);
    const nextTpl = VOUCHER_TEMPLATES[nextType];
    setConcepto(nextTpl.defaultConcept);
    setSignedAttachment(null);
    setLastEmittedRecord(null);
    setFeedback(null);
  };

  const handlePickUser = (u: UserSession) => {
    setBeneficiario((u.nombreCompleto || u.usuario.replace(/\./g, ' ')).toUpperCase());
    setDni(u.dni || '');
    setShowSuggestions(false);
  };

  const numericMonto = parseFloat(montoStr) || 0;
  const gestorCaja = (user.nombreCompleto || user.usuario.replace(/\./g, ' ')).toUpperCase();

  const buildPrintData = (): ThermalVoucherPrintData => ({
    headerTitle: template.headerTitle,
    ruc: CREDIBAN_COMPANY.ruc,
    fechaTexto: formatVoucherDateTime(fecha),
    direccion: sedeDireccion,
    ubicacion: sedeUbicacion,
    telefono: sedeTelefono,
    codigoSbs: sedeCodigoSbs,
    serieNumero: fullSerieNumero,
    mes,
    beneficiario: beneficiario || 'COLABORADOR CREDIBAN',
    legalText: template.legalText,
    concepto,
    showSignature: requiresSignature,
    dni,
    totalLabel: template.totalLabel,
    monto: numericMonto,
    gestorCaja,
    mensajePie: sedeMensajePie,
    correoContacto: sedeCorreo,
  });

  const buildImage = () =>
    renderVoucherToImage({
      headerTitle: template.headerTitle,
      fechaTexto: formatVoucherDateTime(fecha),
      sede: activeSede,
      direccion: sedeDireccion,
      ubicacion: sedeUbicacion,
      telefono: sedeTelefono,
      codigoSbs: sedeCodigoSbs,
      mensajePie: sedeMensajePie,
      correoContacto: sedeCorreo,
      serieNumero: fullSerieNumero,
      mes,
      beneficiario: beneficiario || 'COLABORADOR CREDIBAN',
      concepto,
      legalText: template.legalText,
      dni,
      showSignature: requiresSignature,
      totalLabel: template.totalLabel,
      monto: numericMonto,
      gestorCaja,
    });

  const handleDownloadTicketPng = () => {
    const rendered = buildImage();
    if (!rendered.dataUrl) return;
    const link = document.createElement('a');
    link.href = rendered.dataUrl;
    link.download = `${cleanSerieNumero}_${activeSede}_${(beneficiario || 'RECIBO')
      .replace(/\s+/g, '_')
      .toUpperCase()}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleDownloadTicketPdf = () => {
    downloadThermalVoucherVectorPdf(
      buildPrintData(),
      `${cleanSerieNumero}_${activeSede}_${(beneficiario || 'RECIBO').toUpperCase()}`
    );
    setFeedback({
      type: 'ok',
      text: `PDF térmico vectorial 80mm ${cleanSerieNumero} (${activeSede}) descargado en alta nitidez.`,
    });
  };

  const handlePrintTicket = () => {
    const rendered = buildImage();
    const result = printThermalVoucherHtml(
      buildPrintData(),
      rendered.dataUrl,
      `Recibo ${cleanSerieNumero} (${activeSede}) - CREDIBAN`,
      `${cleanSerieNumero}_${activeSede}_${(beneficiario || 'RECIBO').toUpperCase()}`,
      rendered.aspectRatio
    );
    setFeedback({ type: 'ok', text: result.message });
  };

  const handleSignedPhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingSignedPhoto(true);
    setFeedback(null);
    try {
      const isPdf =
        file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      let attachment: SignedVoucherAttachment;

      if (isPdf) {
        const dataUrl = await readFileAsDataUrl(file);
        attachment = {
          dataUrl,
          base64: dataUrl.replace(/^data:[^;]+;base64,/, ''),
          fileName: file.name,
          isPdf: true,
        };
      } else {
        const processed = await processInvoiceImageFile(file);
        attachment = {
          dataUrl: processed.hdDataUrl,
          base64: processed.hdBase64,
          fileName: file.name || 'voucher_firmado.jpg',
          isPdf: false,
          width: processed.width,
          height: processed.height,
        };
      }

      setSignedAttachment(attachment);

      if (lastEmittedRecord) {
        const ext = attachment.isPdf ? 'pdf' : 'jpg';
        const updatedLocal: ExpenseRecord = {
          ...lastEmittedRecord,
          linkFotoHd: attachment.dataUrl,
          estado: 'APROBADO · FIRMADO',
        };
        const res = await updateExpenseInBackend(
          updatedLocal,
          user,
          attachment.base64,
          `${lastEmittedRecord.id}_${lastEmittedRecord.numeroComprobante}_FIRMADO.${ext}`
        );
        setLastEmittedRecord(res.savedRecord);
        onExpenseUpdated?.(res.savedRecord);
        setFeedback({
          type: 'ok',
          text: `Archivo firmado adjuntado al recibo ${lastEmittedRecord.numeroComprobante} (${res.message}).`,
        });
      } else {
        setFeedback({
          type: 'ok',
          text: `Voucher firmado (${attachment.isPdf ? 'PDF' : 'Foto HD'}) cargado. Ahora ya puedes registrar el recibo ${cleanSerieNumero} en el Servidor.`,
        });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo procesar el archivo o foto firmada.',
      });
    } finally {
      setUploadingSignedPhoto(false);
      e.target.value = '';
    }
  };

  const handleEmitAndSave = async () => {
    setFeedback(null);
    const check = canRegisterVoucher({
      beneficiario,
      monto: numericMonto,
      requiresSignature,
      hasSignedAttachment: Boolean(signedAttachment),
    });
    if (!check.ok) {
      setFeedback({
        type: 'err',
        text: check.reason || 'Completa los datos requeridos antes de registrar.',
      });
      return;
    }

    setSaving(true);
    try {
      const rendered = buildImage();
      const uploadDataUrl = signedAttachment?.dataUrl || rendered.dataUrl;
      const uploadBase64 =
        signedAttachment?.base64 || rendered.dataUrl.replace(/^data:[^;]+;base64,/, '');
      const fileExt = signedAttachment ? (signedAttachment.isPdf ? 'pdf' : 'jpg') : 'png';
      const newId = `CB-${getYearFromIsoDate(fecha)}-${String(
        Math.floor(1000 + Math.random() * 9000)
      )}`;

      const record: ExpenseRecord = {
        id: newId,
        fecha,
        anio: getYearFromIsoDate(fecha),
        mes,
        sede: activeSede,
        categoriaForms: template.categoriaForms,
        naturaleza: template.naturaleza,
        categoriaPrincipal: template.categoriaPrincipal,
        subtipo: template.subtipo,
        tipoComprobante: template.tipoComprobante,
        numeroComprobante: cleanSerieNumero,
        ruc: dni || CREDIBAN_COMPANY.ruc,
        razonSocial: beneficiario.trim().toUpperCase(),
        nombreComercial: `${template.label} - ${beneficiario.trim().toUpperCase()}`,
        subtotal: numericMonto,
        igv: 0,
        total: numericMonto,
        descripcion: `${template.headerTitle} (${cleanSerieNumero}) - ${concepto}`,
        nivelImpacto: getImpactLevel(numericMonto),
        responsable: user.usuario,
        cargoUsuario: user.cargo,
        direccionGps: `${sedeDireccion}, ${sedeUbicacion}`,
        coordenadasGps: '',
        linkMapa: '',
        linkFotoHd: uploadDataUrl,
        estado: signedAttachment ? 'APROBADO · FIRMADO' : 'APROBADO',
      };

      const res = await saveExpenseToBackend(
        record,
        uploadBase64,
        `${newId}_${cleanSerieNumero}${signedAttachment ? '_FIRMADO' : ''}.${fileExt}`
      );
      onExpenseCreated(res.savedRecord);
      setLastEmittedRecord(res.savedRecord);
      setSignedAttachment(null);
      setBeneficiario('');
      setDni('');
      setMontoStr('');
      setFeedback({
        type: 'ok',
        text: signedAttachment
          ? `Recibo ${cleanSerieNumero} (${activeSede}) registrado CON voucher firmado. Correlativo actualizado automáticamente.`
          : `Recibo ${cleanSerieNumero} (${activeSede}) emitido y registrado en el Servidor.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error al emitir el recibo.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Voucher Type Collapsible Dropdown */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 no-print">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Emisor Oficial de Recibos CREDIBAN
            </h2>
            <p className="text-xs text-slate-500">
              Genera, imprime en PDF y registra recibos de movilidad, caja, comisiones, incentivos, vacaciones y liquidaciones.
            </p>
          </div>
          <div className="sm:w-72 shrink-0">
            <label htmlFor="voucher-type-select" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Tipo de recibo a emitir
            </label>
            <select
              id="voucher-type-select"
              value={voucherType}
              onChange={(e) => handleSelectVoucherType(e.target.value as VoucherType)}
              className="w-full px-3 py-2 text-xs font-semibold text-slate-900 bg-slate-50 border border-slate-300 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1B4332]/25"
            >
              {(Object.keys(VOUCHER_TEMPLATES) as VoucherType[]).map((typeKey) => {
                const tpl = VOUCHER_TEMPLATES[typeKey];
                return (
                  <option key={typeKey} value={typeKey}>
                    {tpl.label} ({tpl.serie})
                  </option>
                );
              })}
            </select>
          </div>
        </div>
      </div>

      <div
        className={
          isMobileMode
            ? 'space-y-4'
            : 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start'
        }
      >
        {/* Left: Voucher Form */}
        <div
          className={`${
            isMobileMode ? '' : 'lg:col-span-6'
          } bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4 no-print`}
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="voucher-sede" className="block text-xs font-medium text-slate-700 mb-1">
                Sede Emisora
              </label>
              <select
                id="voucher-sede"
                value={activeSede}
                disabled={!isManager}
                onChange={(e) => {
                  setSede(e.target.value);
                  setSignedAttachment(null);
                  setLastEmittedRecord(null);
                }}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
              >
                {sedes.map((s) => (
                  <option key={s.nombreSede} value={s.nombreSede}>
                    {s.nombreSede}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="voucher-fecha" className="block text-xs font-medium text-slate-700 mb-1">
                Fecha
              </label>
              <input
                id="voucher-fecha"
                type="date"
                value={fecha}
                onChange={(e) => {
                  setFecha(e.target.value);
                  setMes(getMonthNameFromIsoDate(e.target.value));
                }}
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="voucher-mes" className="block text-xs font-medium text-slate-700 mb-1">
                Mes Contable
              </label>
              <select
                id="voucher-mes"
                value={mes}
                onChange={(e) => setMes(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                {MONTH_NAMES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="voucher-numero"
                className="flex items-center gap-1.5 text-xs font-medium text-slate-700 mb-1"
              >
                <Lock className="w-3.5 h-3.5 text-slate-500" />
                <span>
                  Correlativo automático ({template.serie} · {activeSede})
                </span>
              </label>
              <div className="flex items-center">
                <span className="px-2.5 py-2 text-sm font-mono font-bold bg-slate-200 text-slate-700 border border-r-0 border-slate-300 rounded-l-lg select-none">
                  {template.serie}-
                </span>
                <input
                  id="voucher-numero"
                  type="text"
                  value={activeCorrelativo}
                  readOnly
                  disabled
                  tabIndex={-1}
                  aria-readonly="true"
                  className="w-full px-3 py-2 text-sm font-mono font-bold bg-slate-100 text-slate-800 border border-slate-300 rounded-r-lg cursor-not-allowed select-none"
                />
              </div>
              <p className="text-[10px] text-slate-500 mt-1">
                No editable · Siguiente correlativo de {template.label} en {activeSede}
              </p>
            </div>
            <div>
              <label htmlFor="voucher-monto" className="block text-xs font-medium text-slate-700 mb-1">
                Monto a Desembolsar (S/)
              </label>
              <input
                id="voucher-monto"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={montoStr}
                onChange={(e) => setMontoStr(e.target.value)}
                placeholder="200.00"
                className="w-full px-3 py-2 text-sm font-mono font-bold bg-white border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          {/* Beneficiary Input with Live Users Autocomplete */}
          <div className="relative">
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="voucher-beneficiario" className="text-xs font-medium text-slate-700">
                Nombre Completo del Colaborador / Receptor
              </label>
              <span className="text-[11px] text-slate-500">
                {template.suggestUsersByDefault
                  ? 'Sugerencias activas desde Base de Usuarios'
                  : 'Escritura libre (escribe para buscar en base si deseas)'}
              </span>
            </div>
            <input
              id="voucher-beneficiario"
              type="text"
              value={beneficiario}
              onFocus={() => setShowSuggestions(true)}
              onChange={(e) => {
                setBeneficiario(e.target.value);
                setShowSuggestions(true);
              }}
              placeholder={
                template.suggestUsersByDefault
                  ? 'Escribe nombre o DNI para autocompletar...'
                  : 'Escribe nombre del receptor...'
              }
              className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-lg"
            />

            {showSuggestions && matchingUsers.length > 0 && (
              <div
                role="listbox"
                aria-label="Colaboradores coincidentes"
                className="absolute z-20 left-0 right-0 mt-1 bg-white border border-slate-300 rounded-lg shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100"
              >
                {matchingUsers.map((u) => (
                  <button
                    key={u.usuario}
                    type="button"
                    onClick={() => handlePickUser(u)}
                    className="w-full px-3 py-2.5 text-left hover:bg-emerald-50 flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <p className="text-xs font-bold text-slate-900">
                      {(u.nombreCompleto || u.usuario.replace(/\./g, ' ')).toUpperCase()}
                    </p>
                    {u.dni ? (
                      <span className="text-xs font-mono text-emerald-700 flex items-center gap-1 shrink-0">
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>DNI {u.dni}</span>
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="voucher-dni" className="block text-xs font-medium text-slate-700 mb-1">
                DNI del Receptor
              </label>
              <input
                id="voucher-dni"
                type="text"
                inputMode="numeric"
                maxLength={11}
                value={dni}
                onChange={(e) => setDni(e.target.value.replace(/\D/g, ''))}
                placeholder="75258722"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label
                htmlFor="voucher-concepto"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Concepto / Motivo
              </label>
              <input
                id="voucher-concepto"
                type="text"
                value={concepto}
                onChange={(e) => setConcepto(e.target.value)}
                placeholder="INCENTIVO / MOVILIDAD..."
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          {feedback && (
            <div
              role="status"
              className={`p-3 rounded-lg border text-xs font-medium flex items-center gap-2 ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{feedback.text}</span>
            </div>
          )}

          {isMissingRequiredSignature && (
            <div className="p-3 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-xs font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                <strong>Firma obligatoria:</strong> Primero imprime el recibo, hazlo firmar por el
                beneficiario y sube la foto o archivo firmado abajo para habilitar el registro en el
                Servidor.
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              disabled={saving || isMissingRequiredSignature}
              onClick={handleEmitAndSave}
              title={
                isMissingRequiredSignature
                  ? 'Sube la foto o archivo firmado para habilitar el registro en el Servidor'
                  : 'Registrar recibo en el Servidor'
              }
              className="flex-1 sm:flex-none px-4 py-2.5 bg-[#1B4332] hover:bg-[#0f291e] disabled:bg-slate-400 disabled:cursor-not-allowed text-white text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              {saving ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : isMissingRequiredSignature ? (
                <Lock className="w-4 h-4" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              <span>
                {saving
                  ? 'Registrando...'
                  : isMissingRequiredSignature
                  ? 'Sube Firma para Registrar'
                  : 'Emitir y Guardar en Servidor'}
              </span>
            </button>
            <button
              type="button"
              onClick={handlePrintTicket}
              className="px-3.5 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>Imprimir</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadTicketPdf}
              className="px-3.5 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-4 h-4 text-red-600" />
              <span>Descargar PDF</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadTicketPng}
              className="px-3.5 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Imagen PNG</span>
            </button>
          </div>

          {/* Signed Physical Voucher Photo / File Upload */}
          <div
            className={`p-3.5 rounded-xl border border-dashed space-y-2.5 ${
              isMissingRequiredSignature
                ? 'border-amber-400 bg-amber-50/70'
                : 'border-emerald-300 bg-emerald-50/50'
            }`}
          >
            <input
              id="voucher-signed-camera-input"
              ref={signedCameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleSignedPhotoSelected}
              className="sr-only"
            />
            <input
              id="voucher-signed-gallery-input"
              ref={signedGalleryInputRef}
              type="file"
              accept="image/*,.pdf,application/pdf"
              onChange={handleSignedPhotoSelected}
              className="sr-only"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileCheck2
                  className={`w-4 h-4 shrink-0 ${
                    isMissingRequiredSignature ? 'text-amber-700' : 'text-[#1B4332]'
                  }`}
                />
                <div>
                  <p className="text-xs font-bold text-slate-900">
                    {isMissingRequiredSignature
                      ? `Paso obligatorio: Sube el recibo ${cleanSerieNumero} firmado (foto o PDF)`
                      : signedAttachment
                      ? `Recibo ${cleanSerieNumero} firmado adjunto · Listo para registrar`
                      : lastEmittedRecord
                      ? `Último recibo registrado: ${lastEmittedRecord.numeroComprobante}`
                      : 'Foto o Archivo del Voucher Firmado (Opcional)'}
                  </p>
                  <p className="text-[11px] text-slate-600">
                    {isMissingRequiredSignature
                      ? 'No se registrará en el Servidor hasta adjuntar la foto o archivo escaneado con la firma.'
                      : 'Puedes fotografiar el ticket firmado o subir una imagen/PDF desde tu PC.'}
                  </p>
                </div>
              </div>
              {lastEmittedRecord && (
                <button
                  type="button"
                  onClick={() => {
                    setLastEmittedRecord(null);
                    setSignedAttachment(null);
                    setBeneficiario('');
                    setDni('');
                    setMontoStr('');
                    setFeedback(null);
                  }}
                  className="text-[11px] font-semibold text-[#1B4332] hover:underline cursor-pointer"
                >
                  + Nuevo recibo
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor={uploadingSignedPhoto ? undefined : 'voucher-signed-camera-input'}
                className={`px-3 py-2 bg-[#1B4332] hover:bg-[#0f291e] text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 select-none ${
                  uploadingSignedPhoto ? 'opacity-60 pointer-events-none' : 'cursor-pointer'
                }`}
              >
                <Camera className="w-3.5 h-3.5" />
                <span>
                  {uploadingSignedPhoto ? 'Procesando...' : 'Fotografiar Voucher Firmado'}
                </span>
              </label>
              <label
                htmlFor={uploadingSignedPhoto ? undefined : 'voucher-signed-gallery-input'}
                className={`px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 select-none ${
                  uploadingSignedPhoto ? 'opacity-60 pointer-events-none' : 'cursor-pointer'
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Subir Archivo / Foto Firmada</span>
              </label>
              {signedAttachment && (
                <button
                  type="button"
                  onClick={() => setSignedAttachment(null)}
                  className="px-2.5 py-2 text-xs text-red-700 hover:bg-red-50 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Quitar</span>
                </button>
              )}
            </div>

            {signedAttachment && (
              <div className="flex items-center gap-3 pt-1">
                {signedAttachment.isPdf ? (
                  <div className="w-14 h-14 rounded-lg border border-emerald-300 bg-white flex flex-col items-center justify-center text-red-600 shrink-0">
                    <FileText className="w-6 h-6" />
                    <span className="text-[9px] font-bold">PDF</span>
                  </div>
                ) : (
                  <img
                    src={signedAttachment.dataUrl}
                    alt="Voucher firmado adjunto"
                    className="w-16 h-16 object-cover rounded-lg border border-emerald-300 bg-white"
                  />
                )}
                <div className="text-[11px] text-emerald-900 min-w-0">
                  <p className="font-bold truncate">
                    {signedAttachment.isPdf
                      ? `PDF firmado: ${signedAttachment.fileName}`
                      : 'Foto HD del voucher firmado lista'}
                  </p>
                  <p className="font-mono text-emerald-700">
                    {signedAttachment.width && signedAttachment.height
                      ? `${signedAttachment.width}×${signedAttachment.height}px`
                      : 'Archivo listo para registrar'}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Exact Thermal Receipt Preview matching CREDIBAN Models */}
        <div className={isMobileMode ? '' : 'lg:col-span-6'}>
          <div className="bg-slate-200/70 rounded-xl p-4 flex justify-center">
            <div
              ref={ticketRef}
              className="w-full max-w-[390px] bg-white text-black border border-slate-300 shadow-sm p-5 font-sans text-xs"
            >
              {/* Header */}
              <div className="flex items-center justify-between gap-2 pb-2 border-b-4 border-double border-black">
                <div className="flex items-center gap-2">
                  <svg viewBox="0 0 180 240" className="w-8 h-8 shrink-0" aria-hidden="true">
                    <g fill="#000000">
                      <rect x="90" y="8" width="24" height="13" rx="6.5" />
                      <rect x="71" y="31" width="61" height="13" rx="6.5" />
                      <rect x="50" y="55" width="74" height="13" rx="6.5" />
                      <rect x="31" y="79" width="75" height="13" rx="6.5" />
                      <rect x="24" y="103" width="63" height="13" rx="6.5" />
                      <rect x="37" y="128" width="24" height="13" rx="6.5" />
                      <path d="M143 55 C141 78 130 95 111 107 C96 117 81 122 72 134 C62 147 63 166 70 181 C76 195 87 208 97 216 C107 201 118 189 131 177 C144 166 157 156 164 141 C173 123 173 104 168 89 C164 74 156 62 143 55 Z" />
                    </g>
                  </svg>
                  <span style={{ fontFamily: 'Georgia, serif' }} className="text-xl font-bold tracking-wide">
                    CREDIBAN
                  </span>
                </div>
                <span className="text-xs font-extrabold text-right leading-tight">
                  {template.headerTitle}
                </span>
              </div>

              {/* Company Meta */}
              <div className="py-2 text-center space-y-1">
                <div className="flex justify-between font-extrabold text-sm font-mono tabular-nums">
                  <span>{CREDIBAN_COMPANY.ruc}</span>
                  <span>{formatVoucherDateTime(fecha)}</span>
                </div>
                <div className="flex justify-between gap-3 text-[11px] font-bold uppercase leading-snug">
                  <span className="text-left">{sedeDireccion}</span>
                  <span className="text-right">{sedeUbicacion}</span>
                </div>
                {sedeTelefono && (
                  <p className="text-[11px] font-bold font-mono">TELF: {sedeTelefono}</p>
                )}
                <p className="text-[10.5px] font-bold tracking-tight pt-0.5">{sedeCodigoSbs}</p>
              </div>

              {/* Serie + Month */}
              <div className="flex items-center justify-between py-2 border-b border-dashed border-black font-extrabold">
                <span className="text-sm font-mono">RECIBO {fullSerieNumero}</span>
                <span className="text-sm">{mes}</span>
              </div>

              {/* Recipient */}
              <div className="py-2.5 text-center border-b-4 border-double border-black">
                <p className="text-base font-extrabold tracking-wide">
                  {(beneficiario || 'NOMBRE DEL RECEPTOR').toUpperCase()}
                </p>
              </div>

              {/* Legal Text + Concept + Signature */}
              <div className="py-4 min-h-[210px] flex flex-col justify-between space-y-4">
                {template.legalText && (
                  <p className="text-xs leading-relaxed font-semibold">
                    {template.legalText}
                  </p>
                )}

                {concepto && (
                  <p className="text-sm font-extrabold text-center uppercase tracking-wide py-2">
                    {concepto}
                  </p>
                )}

                {requiresSignature && (
                  <div className="pt-12 space-y-5">
                    <div className="flex items-end gap-2">
                      <span className="font-extrabold text-xs">FIRMA :</span>
                      <div className="flex-1 border-b-2 border-black" />
                    </div>
                    <div className="flex items-end gap-3">
                      <span className="font-extrabold text-xs">DNI:</span>
                      <span className="font-mono font-extrabold text-sm">{dni || '________'}</span>
                      <div className="flex-1 border-b-2 border-black" />
                    </div>
                  </div>
                )}
              </div>

              {/* Total */}
              <div className="py-2.5 border-t border-dashed border-black border-b-4 border-double border-b-black flex items-center justify-end gap-4">
                <span className="font-extrabold text-xs">{template.totalLabel}</span>
                <span className="text-lg font-extrabold font-mono tabular-nums">
                  S/ {numericMonto.toFixed(2)}
                </span>
              </div>

              {/* Footer */}
              <div className="pt-2.5 text-center space-y-1.5">
                <p className="text-xs font-extrabold">
                  GESTOR DE CAJA: {gestorCaja}
                </p>
                <div className="border-t border-dashed border-black pt-2">
                  <p className="italic font-extrabold text-xs">{sedeMensajePie}</p>
                  <p className="text-[10.5px] font-bold">
                    SI TIENE ALGUNA DUDA PONGASE EN CONTACTO CON :
                  </p>
                  <p className="text-[11px] font-extrabold underline">{sedeCorreo}</p>
                </div>
              </div>
            </div>
          </div>
          <p className="text-[11px] text-slate-500 text-center mt-2 flex items-center justify-center gap-1 no-print">
            <Receipt className="w-3.5 h-3.5" />
            <span>Vista previa vectorial HD 80mm · Impresión térmica nítida y legible</span>
          </p>
        </div>
      </div>
    </div>
  );
};
