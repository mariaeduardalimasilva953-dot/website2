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

test('does not expose tool names or arguments returned as ordinary assistant text', () => {
  for (const name of ['delete_product', 'duplicate_product', 'list_costs', 'list_underperforming_products',
    'get_business_report', 'list_conversations', 'delete_conversation', 'clear_conversation_history']) {
    const result = naturalResponse(`Tool call: ${name}({"product_id":45})`);
    assert.doesNotMatch(result, new RegExp(`${name}|product_id|arguments|[{}]`, 'i'));
    assert.match(result, /Nenhuma alteração foi confirmada ou executada/);
  }
});
