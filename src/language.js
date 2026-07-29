const BANGLA_SCRIPT = /[\u0980-\u09FF]/u;
const EXPLICIT_BANGLISH = /\bbanglish\b/iu;
const EXPLICIT_BANGLA = /\b(?:answer|reply|respond|write|explain|translate)(?:\s+[a-z]+){0,3}\s+(?:in|using)\s+(?:bangla|bengali)\b/iu;
const BANGLISH_STRONG = /\b(?:kivabe|kibhabe|kemne|keno|kothay|kokhon|bujhiye|bujhaiya|dekhaw|dekhao|dekhau|bolen|bolun|janan|lagbe|hobe|hocche|ache|ase|nai|nei|chai|chobi|chhobi|proshno|uttor|somporke|somparke)\b/iu;
const BANGLISH_COMMON = new Set([
  'ami', 'amake', 'amar', 'amader', 'apni', 'apnake', 'apnar', 'tumi', 'tomake',
  'tomar', 'eta', 'eita', 'oita', 'seta', 'ei', 'oi', 'ki', 'er', 'ar', 'ebong',
  'jonno', 'theke', 'diye', 'kore', 'korte', 'korbo', 'korun', 'paren', 'pari',
  'parbo', 'shob', 'sob', 'kisu', 'kichu', 'ekta', 'ekhane', 'sekhane', 'bolo',
  'bolun', 'acha', 'accha', 'thik', 'ji', 'ha', 'hya', 'aro',
]);
const INHERIT_LANGUAGE_FOLLOWUP = /^(?:yes|yeah|yep|sure|okay|ok|please|continue|more|go ahead|do it|acha|accha|ji|ha|hya|thik ache|aro|হ্যাঁ|হ্যা|জি|আচ্ছা|ঠিক আছে|আরও|চালিয়ে যান|চালিয়ে যান)\s*[?.!।]*$/iu;

function asciiWords(value) {
  return String(value || '').toLowerCase().match(/[a-z]+/g) || [];
}

function detectCurrentLanguage(value) {
  const text = String(value || '').trim();
  if (BANGLA_SCRIPT.test(text)) return 'bangla';
  if (EXPLICIT_BANGLISH.test(text)) return 'banglish';
  if (EXPLICIT_BANGLA.test(text)) return 'bangla';
  if (BANGLISH_STRONG.test(text)) return 'banglish';

  const words = asciiWords(text);
  if (words.length === 0) return 'auto';
  const matches = words.filter((word) => BANGLISH_COMMON.has(word)).length;
  return matches >= 2 && matches / words.length >= 0.2 ? 'banglish' : 'auto';
}

function detectChatLanguage(question, history = []) {
  const current = detectCurrentLanguage(question);
  if (current !== 'auto' || !INHERIT_LANGUAGE_FOLLOWUP.test(String(question || '').trim())) {
    return current;
  }

  const previousUser = [...history].reverse().find((message) => message.role === 'user');
  return previousUser ? detectCurrentLanguage(previousUser.content) : 'auto';
}

function responseLanguageInstruction(question, history = []) {
  const language = detectChatLanguage(question, history);
  if (language === 'bangla') {
    return [
      'Write the explanatory answer in natural Bangla using Bengali script.',
      'Keep source citations such as [1], exact product names, commands, codes, and visible document labels unchanged when translating them would reduce accuracy.',
      'Do not switch to English unless the user explicitly asks for English.',
    ].join(' ');
  }
  if (language === 'banglish') {
    return [
      'Write the explanatory answer in natural Banglish: Bengali language written with Latin characters.',
      'Keep source citations such as [1], exact product names, commands, codes, and visible document labels unchanged.',
      'Do not switch to Bengali script or fully English prose unless the user explicitly asks.',
    ].join(' ');
  }
  return [
    'Answer in the same language and writing system as the current question.',
    'If the question is in English, answer in English.',
    'Keep source citations and exact document labels unchanged.',
  ].join(' ');
}

module.exports = {
  detectChatLanguage,
  detectCurrentLanguage,
  responseLanguageInstruction,
};
