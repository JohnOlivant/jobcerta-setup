import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as n from '../src/normalise.js';

test('NI numbers are cleaned and checked', () => {
  assert.equal(n.niNumber('ab 12 34 56 c').value, 'AB123456C');
  assert.match(n.niNumber('AB123456E').problem, /National Insurance/);
  assert.match(n.niNumber('QQ123456C').problem, /prefix/);
  assert.match(n.niNumber('GB123456A').problem, /prefix/);
  assert.equal(n.niNumber('').value, null);
  assert.equal(n.niNumber('').problem, undefined);
});

test('dates are read day first, from text, serials and real dates', () => {
  assert.equal(n.date('01/04/2025').value, '2025-04-01');
  assert.equal(n.date('1.4.25').value, '2025-04-01');
  assert.equal(n.date('2025-04-01').value, '2025-04-01');
  assert.equal(n.date('1 Apr 2025').value, '2025-04-01');
  assert.equal(n.date(45748).value, '2025-04-01');
  assert.equal(n.date(new Date(Date.UTC(2025, 3, 1))).value, '2025-04-01');
  assert.match(n.date('31/02/2025').problem, /real date/);
  assert.match(n.date('next week').problem, /not a date/);
});

test('UTR, email, phone, postcode, amounts and choices', () => {
  assert.equal(n.utr('1234 56789 0').value, '1234567890');
  assert.equal(n.utr('1234567890K').value, '1234567890');
  assert.ok(n.utr('12345').problem);
  assert.equal(n.email(' Sam@Example.CO.UK ').value, 'sam@example.co.uk');
  assert.ok(n.email('sam at example').problem);
  assert.equal(n.phone(7700900123).value, '07700900123');
  assert.equal(n.phone('+44 7700 900123').value, '+447700900123');
  assert.equal(n.postcode('ls11aa').value, 'LS1 1AA');
  assert.ok(n.postcode('12345').problem);
  assert.equal(n.amount('£1,250.50').value, '1250.50');
  assert.ok(n.amount('-3').problem);
  assert.equal(n.yesNo('Y').value, true);
  assert.equal(n.oneOf('Day rate', {daily: ['Day rate', 'day rate']}).value, 'daily');
  assert.ok(n.oneOf('weekly', {daily: ['Day rate']}).problem);
  assert.deepEqual(n.list('Installer; Approved electrician,\nLabourer').value, ['Installer', 'Approved electrician', 'Labourer']);
});
