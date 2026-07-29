const test = require('node:test');
const assert = require('node:assert/strict');
const {
  detectChatLanguage,
  detectCurrentLanguage,
  responseLanguageInstruction,
} = require('../src/language');

test('detects Bangla script and requests a Bangla-script answer', () => {
  assert.equal(detectCurrentLanguage('এই ডিভাইসটি কীভাবে কাজ করে?'), 'bangla');
  const instruction = responseLanguageInstruction('ইনস্টলেশন প্রক্রিয়াটি বুঝিয়ে বলুন');
  assert.match(instruction, /natural Bangla/);
  assert.match(instruction, /Bengali script/);
});

test('detects natural Banglish and requests Latin-script Bengali', () => {
  assert.equal(detectCurrentLanguage('eta kivabe kaj kore bujhiye bolen'), 'banglish');
  assert.equal(detectCurrentLanguage('GPS device er installation process ki?'), 'banglish');
  const instruction = responseLanguageInstruction('amar jonno eta bujhiye bolen');
  assert.match(instruction, /natural Banglish/);
  assert.match(instruction, /Latin characters/);
});

test('honors an explicit request for Bangla or Banglish', () => {
  assert.equal(detectCurrentLanguage('Please answer in Bangla'), 'bangla');
  assert.equal(detectCurrentLanguage('Can you respond in Banglish?'), 'banglish');
});

test('does not misclassify ordinary English as Banglish', () => {
  assert.equal(detectCurrentLanguage('How does the GPS installation process work?'), 'auto');
  assert.match(
    responseLanguageInstruction('How does this work?'),
    /same language and writing system/,
  );
});

test('short follow-ups inherit the previous user language', () => {
  const history = [
    { role: 'user', content: 'এই নিয়মটি ব্যাখ্যা করুন' },
    { role: 'assistant', content: 'আগের উত্তর' },
  ];
  assert.equal(detectChatLanguage('okay', history), 'bangla');
  assert.match(responseLanguageInstruction('okay', history), /natural Bangla/);
});
