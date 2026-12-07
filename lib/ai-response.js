function naturalResponse(content) {
  if (typeof content !== 'string') return 'Não consegui interpretar a resposta agora.';
  let text = content.trim();
  if (!text) return 'Não encontrei uma resposta segura para essa solicitação.';

  text = text
    .replace(/```(?:json|javascript|text)?/gi, '')
    .replace(/```/g, '')
    .replace(/\b(?:tool_call|function_call|arguments|response_format)\b/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!text || /^[\[{]/.test(text) || text.includes('"tool_calls"') || text.includes('"function"')) {
    return 'Consigo ajudar com essa análise. Poderia reformular a pergunta com o nome do produto ou o dado que deseja consultar?';
  }

  return text;
}

module.exports = { naturalResponse };
