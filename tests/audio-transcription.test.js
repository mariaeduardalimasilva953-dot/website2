const test = require('node:test');
const assert = require('node:assert/strict');
const { audioExtension, hasAudioSignature, needsPortugueseTranslation } = require('../lib/audio-transcription');

test('aceita os formatos de áudio suportados e rejeita tipos não suportados', () => {
  assert.equal(audioExtension('audio/webm;codecs=opus'), 'webm');
  assert.equal(audioExtension('audio/mp4'), 'mp4');
  assert.equal(audioExtension('application/octet-stream'), null);
});

test('confere a assinatura do conteúdo antes de aceitar o formato declarado', () => {
  assert.equal(hasAudioSignature('audio/webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), true);
  assert.equal(hasAudioSignature('audio/ogg', Buffer.from('OggSdata')), true);
  assert.equal(hasAudioSignature('audio/wav', Buffer.from('RIFF0000WAVEdata')), true);
  assert.equal(hasAudioSignature('audio/webm', Buffer.from('OggSdata')), false);
  assert.equal(hasAudioSignature('audio/mp4', Buffer.from('not an audio file')), false);
});

test('solicita tradução somente quando a fala não está em português', () => {
  assert.equal(needsPortugueseTranslation('portuguese'), false);
  assert.equal(needsPortugueseTranslation('pt-BR'), false);
  assert.equal(needsPortugueseTranslation('english'), true);
});
