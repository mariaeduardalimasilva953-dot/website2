const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateFinancials } = require('../lib/calculations');

test('calcula custo unitário, margem sugerida e lucro', () => {
  const result = calculateFinancials(47, 20, 40);
  assert.equal(result.unitCost, 2.35);
  assert.equal(result.suggestedPrice, 3.92);
  assert.equal(result.salePrice, 3.92);
  assert.equal(result.realMargin, 40);
  assert.equal(result.totalProfit, 31.33);
});

test('usa preço manual e calcula margem real', () => {
  const result = calculateFinancials(100, 10, 30, 20);
  assert.equal(result.unitCost, 10);
  assert.equal(result.salePrice, 20);
  assert.equal(result.realMargin, 50);
  assert.equal(result.markup, 2);
});

test('protege contra quantidade zero', () => {
  const result = calculateFinancials(100, 0, 30);
  assert.equal(result.unitCost, 0);
  assert.equal(result.salePrice, 0);
  assert.equal(result.realMargin, 0);
});

test('rejeita margem inválida', () => {
  assert.throws(() => calculateFinancials(100, 10, 100), /Margem/);
  assert.throws(() => calculateFinancials(100, 10, -1), /Margem/);
});
