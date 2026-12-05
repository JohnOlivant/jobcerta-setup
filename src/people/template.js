// The Jobcerta people template: one row per person, for everything Xero does not hold.
import ExcelJS from 'exceljs';
import {FIELDS, ENGAGEMENT, PAY_BASIS, PATTERN, RTW_METHOD, CIS_RATE} from './fields.js';
import {REQUIRED} from './stage.js';

const LISTS = {
  engagement_type: ENGAGEMENT, pay_basis: PAY_BASIS, working_pattern: PATTERN, rtw_method: RTW_METHOD, cis_rate: CIS_RATE,
};

const NAVY = 'FF1F2A44', YELLOW = 'FFFFF6D5', BLUE = 'FF1F4E99';

export async function peopleTemplate() {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Jobcerta Setup';

  const readme = wb.addWorksheet('Read me');
  readme.getColumn(1).width = 110;
  [
    ['Jobcerta people template', {bold: true, size: 14}],
    ['For loading your people into Jobcerta HR through Jobcerta Setup. One row per person on the People sheet.'],
    [''],
    ['What to fill in', {bold: true}],
    ['Columns marked * are required. Everything else can be left blank and added later in HR.'],
    ['If you connect Xero or upload Xero Payroll\'s employee export, names, dates of birth, NI numbers, addresses, start dates and pay rates come from Xero.'],
    ['You then only need the columns Xero does not hold: job title, line manager, engagement type, working pattern, emergency contact, right to work and cards.'],
    ['People are matched across files on NI number, then work email, then name and date of birth, so the same person in Xero and here becomes one record.'],
    ['Line manager: their work email (best) or their full name. They must be on this sheet or already in Jobcerta HR.'],
    ['Dates: DD/MM/YYYY. Holiday left: days remaining in the current leave year, including any booked but not yet taken.'],
    [''],
    ['What is not imported', {bold: true}],
    ['Bank details. Xero Payroll already holds them; any bank columns in an upload are ignored and never stored.'],
    ['Health information. Record it in HR if needed.'],
    [''],
    ['Existing staff are not new starters', {bold: true}],
    ['Everyone imported goes straight to Active. Anything a new starter would be asked for (right to work evidence, cards, signed contract, policies)'],
    ['becomes a catch-up task in HR, so you can go live now and close the gaps over the following weeks.'],
    [''],
    ['Your data', {bold: true}],
    ['Setup keeps its working copy of this file for 30 days after you go live, then deletes it. Your records stay in the Jobcerta apps.'],
  ].forEach(([t, font], i) => { const c = readme.getCell(i + 1, 1); c.value = t; if (font) c.font = font; });

  const ws = wb.addWorksheet('People', {views: [{state: 'frozen', ySplit: 3}]});
  const cols = FIELDS.filter((f) => !f.hidden);
  ws.getCell(1, 1).value = 'People';
  ws.getCell(1, 1).font = {bold: true, size: 14};
  ws.getCell(2, 1).value = 'One row per person. * = required. Pick from the drop-downs where there is one. Delete the example row before uploading, or leave it: rows starting EXAMPLE are skipped.';
  cols.forEach((f, i) => {
    const c = ws.getCell(3, i + 1);
    c.value = f.label + (REQUIRED.includes(f.key) ? ' *' : '');
    c.font = {bold: true, color: {argb: 'FFFFFFFF'}};
    c.fill = {type: 'pattern', pattern: 'solid', fgColor: {argb: NAVY}};
    c.alignment = {wrapText: true, vertical: 'top'};
    ws.getColumn(i + 1).width = Math.max(14, Math.min(28, f.label.length + 4));
  });
  ws.getRow(3).height = 32;

  const example = {
    first_name: 'EXAMPLE Sam', last_name: 'Taylor', email: 'sam.taylor@example.co.uk', engagement_type: 'PAYE employee',
    job_title: 'Approved electrician', manager: 'alex.morgan@example.co.uk', start_date: '01/03/2021', contracted_hours: 39,
    working_pattern: 'Five-day, 39 hours', pay_basis: 'Hourly', pay_rate: 19.5, pay_grade: 'JIB Approved', emergency_name: 'Jo Taylor',
    emergency_relationship: 'Partner', emergency_phone: '07700 900123', rtw_method: 'Manual document check', rtw_checked_on: '01/03/2021',
    holiday_balance: 12.5, card_ECS_number: '1234567', card_ECS_expires: '31/12/2027',
  };
  cols.forEach((f, i) => { if (example[f.key] !== undefined) ws.getCell(4, i + 1).value = example[f.key]; });

  const lists = wb.addWorksheet('Lists', {state: 'hidden'});
  let col = 1;
  for (const [key, options] of Object.entries(LISTS)) {
    const labels = Object.values(options).map((w) => w[0]);
    labels.forEach((l, r) => { lists.getCell(r + 1, col).value = l; });
    const letter = lists.getColumn(col).letter;
    const fieldCol = cols.findIndex((f) => f.key === key) + 1;
    if (fieldCol > 0) {
      for (let r = 4; r <= 1003; r++) {
        ws.getCell(r, fieldCol).dataValidation = {type: 'list', allowBlank: true, formulae: [`Lists!$${letter}$1:$${letter}$${labels.length}`]};
      }
    }
    col++;
  }
  for (let r = 4; r <= 1003; r++) for (let c = 1; c <= cols.length; c++) {
    const cell = ws.getCell(r, c);
    cell.fill = {type: 'pattern', pattern: 'solid', fgColor: {argb: YELLOW}};
    cell.font = {color: {argb: BLUE}};
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
