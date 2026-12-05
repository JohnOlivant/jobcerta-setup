// Test files built in code, so the fixtures read as what a customer would upload.
import ExcelJS from 'exceljs';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {peopleTemplate} from '../src/people/template.js';

export const bomTemplate = () => readFileSync(fileURLToPath(new URL('./fixtures/bom-template-davlav.xlsx', import.meta.url)));

/** Xero Payroll's employee export, as a CSV, with a bank column that must never be kept. */
export const xeroPayrollCsv = () => Buffer.from([
  'First Name,Last Name,Email,Date of Birth,NI Number,Start Date,Address Line 1,City,Postcode,Employee ID,Ordinary Earnings Rate,Bank Account Number,Sort Code',
  'Alex,Morgan,alex.morgan@example.co.uk,14/02/1980,AB123456C,01/04/2015,1 High Street,Leeds,ls11aa,XE-001,24.00,55501234,99-88-77',
  'Sam,Taylor,SAM.TAYLOR@example.co.uk,03/09/1992,ab 65 43 21 d,01/03/2021,2 Mill Lane,Leeds,LS2 2BB,XE-002,19.50,55502345,99-88-66',
  'Priya,Shah,priya.shah@example.co.uk,22/11/2001,CE112233A,05/09/2022,,Bradford,BD1 1AA,XE-003,14.00,55503456,99-88-55',
  'Chris,Doyle,,1988-06-30,ZZ999999A,2019-01-07,,,,XE-004,21,,',
].join('\r\n'));

/** The Jobcerta people template filled in for the same people, plus a CIS subcontractor not in Xero Payroll. */
export async function peopleTemplateFilled(rows = defaultTemplateRows()) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await peopleTemplate());
  const ws = wb.getWorksheet('People');
  const headers = ws.getRow(3).values.slice(1).map((h) => String(h).replace(' *', ''));
  ws.spliceRows(4, 1);
  rows.forEach((r, i) => {
    headers.forEach((h, c) => { if (r[h] !== undefined) ws.getCell(4 + i, c + 1).value = r[h]; });
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function defaultTemplateRows() {
  return [
    {'First name': 'Alex', 'Last name': 'Morgan', 'Work email': 'alex.morgan@example.co.uk', 'Engagement type': 'PAYE employee', 'Job title': 'Contracts manager',
      'Start date': '01/04/2015', 'Contracted hours a week': 39, 'Pay basis': 'Annual salary', 'Holiday left this leave year (days)': 15,
      'Right to work: method': 'Manual document check', 'Right to work: checked on': '01/04/2015', 'SMSTS number': 'SM-1', 'SMSTS expiry': '01/01/2027'},
    {'First name': 'Sam', 'Last name': 'Taylor', 'Work email': 'sam.taylor@example.co.uk', 'Engagement type': 'PAYE employee', 'Job title': 'Installer',
      'Line manager': 'alex.morgan@example.co.uk', 'Start date': '01/03/2021', 'Pay basis': 'Hourly', 'Holiday left this leave year (days)': 12.5,
      'ECS card number': '1234567', 'ECS card expiry': '31/12/2027', 'Emergency contact name': 'Jo Taylor', 'Emergency contact phone': '7700900123'},
    {'First name': 'Priya', 'Last name': 'Shah', 'Work email': 'priya.shah@example.co.uk', 'Engagement type': 'Apprentice', 'Job title': 'Apprentice electrician',
      'Line manager': 'Sam Taylor', 'Start date': '05/09/2022', 'Pay basis': 'Hourly', 'CSCS card number': 'C-77', 'CSCS card expiry': '01/01/2020'},
    {'First name': 'Dan', 'Last name': 'Reid', 'Work email': 'dan@reid-electrical.co.uk', 'Engagement type': 'CIS subcontractor', 'Job title': 'Installer',
      'Line manager': 'Alex Morgan', 'Start date': '01/06/2023', 'UTR': '1234 56789 0', 'CIS deduction rate': '20%', 'Trading name': 'Reid Electrical'},
  ];
}
