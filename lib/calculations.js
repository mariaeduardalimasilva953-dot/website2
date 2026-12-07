function round(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function calculateFinancials(totalCost, quantity, desiredMargin, manualPrice = 0) {
  const cost = Math.max(0, Number(totalCost) || 0);
  const produced = Number(quantity) > 0 ? Number(quantity) : 0;
  const margin = Number(desiredMargin) || 0;
  if (produced <= 0 || !Number.isFinite(produced)) {
    return { totalCost: round(cost), unitCost: 0, suggestedPrice: 0, salePrice: 0, unitProfit: 0, totalProfit: 0, realMargin: 0, markup: 0 };
  }
  if (margin < 0 || margin >= 100) {
    throw new Error('Margem deve estar entre 0% e menos de 100%.');
  }
  const unitCost = cost / produced;
  const suggestedPrice = unitCost ? unitCost / (1 - margin / 100) : 0;
  const salePrice = Number(manualPrice) > 0 ? Number(manualPrice) : suggestedPrice;
  const unitProfit = salePrice - unitCost;
  const totalProfit = unitProfit * produced;
  const realMargin = salePrice ? (unitProfit / salePrice) * 100 : 0;
  const markup = unitCost ? salePrice / unitCost : 0;
  return {
    totalCost: round(cost),
    unitCost: round(unitCost),
    suggestedPrice: round(suggestedPrice),
    salePrice: round(salePrice),
    unitProfit: round(unitProfit),
    totalProfit: round(totalProfit),
    realMargin: round(realMargin),
    markup: round(markup)
  };
}

module.exports = { round, calculateFinancials };
