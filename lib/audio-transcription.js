const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

const audioFormats = new Map([
  ['audio/flac', 'flac'],
  ['audio/m4a', 'm4a'],
  ['audio/mp3', 'mp3'],
  ['audio/mp4', 'mp4'],
  ['audio/mpeg', 'mp3'],
  ['audio/ogg', 'ogg'],
  ['audio/wav', 'wav'],
  ['audio/webm', 'webm'],
  ['audio/x-wav', 'wav']
]);

function audioExtension(mimeType) {
  return audioFormats.get(String(mimeType).split(';')[0].trim().toLowerCase()) || null;
}

function hasAudioSignature(mimeType, bytes) {
  if (!Buffer.isBuffer(bytes)) return false;
  const type = String(mimeType).split(';')[0].trim().toLowerCase();
  if (type === 'audio/webm') return bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (type === 'audio/ogg') return bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS';
  if (type === 'audio/flac') return bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'fLaC';
  if (type === 'audio/wav' || type === 'audio/x-wav') {
    return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE';
  }
  if (type === 'audio/mp4' || type === 'audio/m4a') return bytes.length >= 8 && bytes.toString('ascii', 4, 8) === 'ftyp';
  if (type === 'audio/mp3' || type === 'audio/mpeg') {
    return bytes.length >= 3 && (bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0));
  }
  return false;
}

function needsPortugueseTranslation(language) {
  const detectedLanguage = String(language || '').trim().toLowerCase();
  return !(/^pt(?:[-_]|$)/.test(detectedLanguage) || /portugu[eê]s/.test(detectedLanguage));
}

module.exports = { MAX_AUDIO_BYTES, audioExtension, hasAudioSignature, needsPortugueseTranslation };
