import { test } from 'node:test';
import assert from 'node:assert/strict';
import { horarioSugerido, lembreteIcs } from '../videos-salvos.js';

const em = (h, m) => new Date(2026, 11, 1, h, m, 0, 0);
const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

test('sugere 13:30 de manhã e antes do almoço', () => {
  assert.equal(hm(horarioSugerido(em(8, 5))), '13:30');
  assert.equal(hm(horarioSugerido(em(13, 10))), '13:30');
});

test('depois das 13:15 sugere a próxima meia hora, com pelo menos 30 min', () => {
  assert.equal(hm(horarioSugerido(em(13, 20))), '14:00');
  assert.equal(hm(horarioSugerido(em(15, 0))), '15:30');
  assert.equal(hm(horarioSugerido(em(15, 1))), '16:00');
});

test('lembrete .ics tem horário local, alarme e link para a lista', () => {
  const ics = lembreteIcs(em(13, 30), 2);
  assert.match(ics, /DTSTART:20261201T133000\r\n/);
  assert.match(ics, /DTEND:20261201T134500\r\n/);
  assert.match(ics, /BEGIN:VALARM\r\nTRIGGER:PT0M/);
  assert.match(ics, /Você tem 2 vídeos da parcial/);
  assert.match(ics, /URL:https:\/\/contadorstrike\.app\/\?camera=1&videos=1/);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
});
