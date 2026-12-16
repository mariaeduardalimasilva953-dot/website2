function naturalResponse(content) {
  if (typeof content !== 'string') return 'Não consegui interpretar a resposta agora.';
  let text = content.trim();
  if (!text) return 'Não encontrei uma resposta segura para essa solicitação.';
  const exposesToolProtocol = /<\|?(?:tool|function)[^>]*>|"(?:tool_calls|function_call|arguments|parameters)"\s*:|\b(?:delete_product|update_product|create_product|duplicate_product|list_products|get_product_details|calculate_profit|compare_products|get_dashboard_data|list_costs|list_underperforming_products|get_business_report|list_conversations|delete_conversation|clear_conversation_history)\b/i.test(text);

  text = text
    .replace(/```(?:json|javascript|text)?/gi, '')
    .replace(/```/g, '')
    .replace(/\b(?:tool_call|function_call|arguments|response_format)\b/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!text || /^[\[{]/.test(text) || exposesToolProtocol || text.includes('"tool_calls"') || text.includes('"function"')) {
    return 'Não consegui concluir a solicitação com segurança. Nenhuma alteração foi confirmada ou executada. Tente novamente explicando o nome do produto e o que deseja fazer.';
  }

  return text;
}

module.exports = { naturalResponse };
