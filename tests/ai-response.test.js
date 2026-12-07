const test = require('node:test');
const assert = require('node:assert/strict');
const { naturalResponse } = require('../lib/ai-response');

test('remove JSON técnico da resposta conversacional', () => {
  assert.doesNotMatch(naturalResponse('{"product":"Pão","margin":40}'), /[{}\"]/);
});

test('preserva texto natural', () => {
  assert.equal(naturalResponse('Seu produto mais lucrativo é o pão de queijo.'), 'Seu produto mais lucrativo é o pão de queijo.');
});

test('preserva a formatação Markdown das análises', () => {
  const markdown = '## Pão de queijo\n\n- **Custo unitário:** R$ 5,00\n- **Margem:** 40%';
  assert.equal(naturalResponse(markdown), markdown);
});

test('remove blocos técnicos de código', () => {
  const result = naturalResponse('```json\n{"ok":true}\n```');
  assert.doesNotMatch(result, /\bjson\b|[{}\"]/);
});
