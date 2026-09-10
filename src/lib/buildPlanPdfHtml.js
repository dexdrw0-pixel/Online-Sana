// buildPlanPdfHtml — professional treatment-plan document as a single
// self-contained HTML string (inline CSS, system fonts, no network).
// Rendered in an <iframe> for preview and sent to the main process for
// offline printToPDF. dir="rtl" when locale is Arabic.

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtMoney(n, currency, locale) {
  const num = Number(n) || 0;
  try {
    return `${num.toLocaleString(locale === 'ar' ? 'ar-DZ' : locale === 'fr' ? 'fr-DZ' : 'en-DZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${esc(currency || 'DZD')}`;
  } catch {
    return `${num.toFixed(2)} ${esc(currency || 'DZD')}`;
  }
}

function fmtDate(value, locale) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return esc(String(value).slice(0, 10));
  try {
    return d.toLocaleDateString(locale === 'ar' ? 'ar-DZ' : locale === 'fr' ? 'fr-FR' : 'en-GB');
  } catch {
    return esc(String(value).slice(0, 10));
  }
}

export function buildPlanPdfHtml({ plan, items, payments, history, clinic, currency, locale = 'en', t }) {
  const rtl = locale === 'ar';
  const dir = rtl ? 'rtl' : 'ltr';
  const tr = (key, fallback, vars) => {
    try {
      const v = t(key, vars);
      return typeof v === 'string' && v !== key ? v : fallback;
    } catch {
      return fallback;
    }
  };

  const total = items.reduce((s, it) => s + (Number(it.unit_price) || 0), 0);
  const paid = (payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const remaining = Math.round((total - paid) * 100) / 100;

  const itemRows = items.map((it, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td>${esc(it.description)}</td>
      <td class="r">${fmtMoney(it.unit_price, currency, locale)}</td>
    </tr>`).join('');

  const payRows = (payments || []).map((p) => `
    <tr>
      <td>${fmtDate(p.paid_at, locale)}</td>
      <td>${esc(p.method || '')}</td>
      <td>${esc(p.note || '')}</td>
      <td class="r">${fmtMoney(p.amount, currency, locale)}</td>
    </tr>`).join('');

  const approved = history.find((h) => h.to_status === 'Approved');

  return `<!doctype html>
<html lang="${esc(locale)}" dir="${dir}">
<head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Tahoma, Arial, sans-serif; color: #111827; margin: 0; padding: 32px; font-size: 12px; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #16a34a; padding-bottom: 12px; margin-bottom: 16px; }
  .clinic h1 { margin: 0; font-size: 20px; }
  .clinic p { margin: 2px 0 0; color: #4b5563; font-size: 11px; }
  .meta { text-align: ${rtl ? 'left' : 'right'}; font-size: 11px; color: #4b5563; }
  .title { text-align: center; font-size: 17px; font-weight: 700; margin: 8px 0 14px; }
  .grid { display: flex; gap: 16px; margin-bottom: 12px; }
  .box { flex: 1; border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; }
  .box h3 { margin: 0 0 6px; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; }
  .box p { margin: 2px 0; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; }
  th { background: #f3f4f6; text-align: ${rtl ? 'right' : 'left'}; padding: 7px 8px; font-size: 11px; border: 1px solid #e5e7eb; }
  td { padding: 7px 8px; border: 1px solid #e5e7eb; vertical-align: top; }
  .c { text-align: center; } .r { text-align: ${rtl ? 'left' : 'right'}; white-space: nowrap; }
  .totals { width: 260px; ${rtl ? 'margin-right: auto;' : 'margin-left: auto;'} border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; }
  .totals .row { display: flex; justify-content: space-between; padding: 3px 0; }
  .totals .grand { font-weight: 700; font-size: 13px; border-top: 1px solid #e5e7eb; margin-top: 4px; padding-top: 6px; }
  .notes { margin-top: 12px; border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; white-space: pre-wrap; }
  .approval { margin-top: 12px; font-size: 11px; color: #374151; }
  .footer { margin-top: 24px; padding-top: 8px; border-top: 1px solid #e5e7eb; font-size: 10px; color: #6b7280; display: flex; justify-content: space-between; }
</style></head>
<body>
  <div class="header">
    <div class="clinic">
      <h1>${esc(clinic?.name || '')}</h1>
      <p>${esc([clinic?.address, clinic?.phone].filter(Boolean).join(' · '))}</p>
    </div>
    <div class="meta">
      <div>${esc(tr('pdf.generatedOn', 'Generated on'))}: ${fmtDate(new Date().toISOString(), locale)}</div>
      <div>${esc(tr('pdf.planNo', 'Plan'))} #${esc(String(plan?.id || '').slice(0, 8))}</div>
    </div>
  </div>

  <div class="title">${esc(tr('pdf.treatmentPlan', 'Treatment Plan'))}</div>

  <div class="grid">
    <div class="box">
      <h3>${esc(tr('pdf.patient', 'Patient'))}</h3>
      <p><strong>${esc(plan?.patient_name || '')}</strong></p>
      <p>${esc(plan?.patient_phone || '')}</p>
    </div>
    <div class="box">
      <h3>${esc(tr('pdf.doctor', 'Doctor'))}</h3>
      <p><strong>${esc(plan?.doctor_name || '')}</strong></p>
      <p>${esc(tr('pdf.status', 'Status'))}: ${esc(plan?.status || '')}</p>
    </div>
  </div>

  <div class="box">
    <h3>${esc(tr('pdf.diagnosis', 'Diagnosis'))}</h3>
    <p>${esc(plan?.diagnosis || '')}</p>
  </div>

  <table>
    <thead><tr>
      <th style="width:32px">#</th>
      <th>${esc(tr('pdf.procedure', 'Procedure'))}</th>
      <th style="width:110px">${esc(tr('pdf.price', 'Price'))}</th>
    </tr></thead>
    <tbody>${itemRows || `<tr><td colspan="3" class="c">—</td></tr>`}</tbody>
  </table>

  <div class="totals">
    <div class="row"><span>${esc(tr('pdf.total', 'Total'))}</span><strong>${fmtMoney(total, currency, locale)}</strong></div>
    <div class="row"><span>${esc(tr('pdf.paid', 'Paid'))}</span><span>${fmtMoney(paid, currency, locale)}</span></div>
    <div class="row grand"><span>${esc(tr('pdf.remaining', 'Remaining'))}</span><span>${fmtMoney(remaining, currency, locale)}</span></div>
  </div>

  ${payRows ? `<h3 style="margin:16px 0 4px;font-size:12px">${esc(tr('pdf.paymentHistory', 'Payment history'))}</h3>
  <table><thead><tr><th>${esc(tr('pdf.date', 'Date'))}</th><th>${esc(tr('pdf.method', 'Method'))}</th><th>${esc(tr('pdf.note', 'Note'))}</th><th>${esc(tr('pdf.amount', 'Amount'))}</th></tr></thead><tbody>${payRows}</tbody></table>` : ''}

  ${plan?.notes ? `<div class="notes"><strong>${esc(tr('pdf.notes', 'Notes'))}</strong><br />${esc(plan.notes)}</div>` : ''}

  ${approved ? `<div class="approval">${esc(tr('pdf.approvedBy', 'Approved'))}: ${esc(approved.changed_by_name || '')} · ${fmtDate(approved.changed_at, locale)}</div>` : ''}

  <div class="footer">
    <span>${esc(clinic?.name || '')}${clinic?.phone ? ` · ${esc(clinic.phone)}` : ''}</span>
    <span>${esc(fmtDate(new Date().toISOString(), locale))}</span>
  </div>
</body></html>`;
}
